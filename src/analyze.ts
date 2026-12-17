import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type ts from "typescript";
import { applyAccepted, readAccepted } from "./accepted.ts";
import type { Config } from "./config/schema.ts";
import { extractContract } from "./extract/contract.ts";
import { packageEntries } from "./extract/entries.ts";
import { extractExceptions } from "./extract/exceptions.ts";
import { createProgramHost, type ProgramHost } from "./extract/program.ts";
import { extractPurity } from "./extract/purity.ts";
import { extractSideEffects, type SideEffectUnit } from "./extract/side-effects.ts";
import { extractStructure } from "./extract/structure.ts";
import { type ExtractedUnit, extractSurface } from "./extract/surface.ts";
import { extractTests, type TestBody } from "./extract/tests/index.ts";
import { createTsdocParser } from "./extract/tsdoc-parser.ts";
import { type FileEntry, isReport, type Report, type Unit } from "./ir/schema.ts";
import { valueMeasurement, valueOriginals } from "./mutants/index.ts";
import {
  countMutants,
  type Mutant,
  mapMutants,
  outcomeOf,
  readMutationReports,
  reportPaths,
} from "./mutation/report.ts";
import { attachProvenance } from "./provenance/git.ts";
import { readRevision } from "./provenance/revision.ts";
import { resolveReferences } from "./resolve/identifiers.ts";
import { evaluateRules } from "./rules/index.ts";
import { VALUE_MUTATOR } from "./rules/mutation.ts";
import { readTestResults, outcomeOf as testOutcomeOf } from "./tests-report/index.ts";
import { sha256 } from "./util/hash.ts";
import { expandGlobs, fileExists, globToRegExp } from "./util/paths.ts";

export const TOOL = { name: "specgate", version: "0.7.0" } as const;

export interface Analysis {
  report: Report;
  extracted: ExtractedUnit[];
  host: ProgramHost;
  surfaceFiles: string[];
  testFiles: string[];
}

export interface AnalyzeOptions {
  /** Skip git calls (faster, used by scaffold / gen / tests). */
  provenance?: boolean;
  /** Previous report for change detection; defaults to `<output.dir>/report.json` when present. */
  baseline?: Report | null;
  /** Apply the accepted-findings file (default true). */
  accepted?: boolean;
}

/**
 * The previous report for change detection. `chosen` is true when someone picked it (`--baseline`,
 * `output.baseline`), false for the default `<output.dir>/report.json` a previous local run left.
 */
function loadBaseline(
  config: Config,
  explicit: Report | null | undefined,
): { report: Report; chosen: boolean } | undefined {
  if (explicit === null) return undefined;
  if (explicit) return { report: explicit, chosen: true };
  const path = resolve(config.root, config.output.baseline ?? `${config.output.dir}/report.json`);
  if (!fileExists(path)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  return isReport(parsed) ? { report: parsed, chosen: config.output.baseline !== undefined } : undefined;
}

/** Hash of the resolved config without `root`, which differs between checkouts of the same code. */
function configHashOf(config: Config): string {
  const { root: _root, ...rest } = config;
  return sha256(JSON.stringify(rest)).slice(0, 16);
}

/**
 * A default baseline written on another revision or under another config: the comparison may be
 * across branches, so the change-detection findings are lowered and `baseline-stale` says why.
 */
function staleness(
  baseline: { report: Report; chosen: boolean } | undefined,
  revision: string | undefined,
  configHash: string,
): { baseline: string; current: string } | undefined {
  if (!baseline || baseline.chosen) return undefined;
  const b = baseline.report;
  if (b.revision !== undefined && revision !== undefined && b.revision !== revision)
    return { baseline: `revision ${b.revision.slice(0, 12)}`, current: `revision ${revision.slice(0, 12)}` };
  if (b.configHash !== undefined && b.configHash !== configHash)
    return { baseline: `config ${b.configHash}`, current: `config ${configHash}` };
  return undefined;
}

/**
 * Runs extraction, linking, resolution, provenance and rules, producing the IR.
 *
 * @remarks
 * Linking is by key only: a test contributes to the guarantee whose `key` equals the test's
 * `key`. Nothing is inferred from file names or proximity, so a test file may be split or
 * moved freely as long as titles keep naming guarantees.
 */
export async function analyze(config: Config, options: AnalyzeOptions = {}): Promise<Analysis> {
  const surfaceFiles = await expandGlobs(config.root, config.surface.include, config.surface.exclude);
  const testFiles = await expandGlobs(config.root, config.tests.include);
  const entries = packageEntries(config);
  const entrySources = entries.flatMap((e) => (e.source ? [e.source] : []));
  const host = createProgramHost(config.root, config.tsconfig, [...surfaceFiles, ...testFiles, ...entrySources]);
  const { parser, configMessages } = createTsdocParser(config.root);
  const surface = extractSurface(host, config, parser, surfaceFiles, testFiles, entries);
  const structure = config.pure ? extractStructure(host, config, surfaceFiles) : undefined;
  const contract = config.pure ? extractContract(host, config, parser, surface.units, surfaceFiles) : undefined;
  const pureFiles = structure ? structure.files.filter((f) => f.class === "pure").map((f) => f.path) : [];
  const exceptions = config.pure ? extractExceptions(host, config, parser, surface.units) : undefined;
  const sideEffects = exceptions ? extractSideEffects(host, config, parser, surface.units, exceptions) : undefined;
  const purity = structure
    ? {
        violations: extractPurity(
          host,
          config,
          pureFiles,
          surface.units.map((u) => u.unit),
          new Set(surface.ports.map((p) => p.name)),
        ),
        pureFiles: new Set(pureFiles),
      }
    : undefined;
  const knownTargets = new Set(
    surface.units.flatMap((e) => [
      ...(e.unit.target ? [e.unit.target] : []),
      ...(e.unit.kind === "port" ? [e.unit.id] : []),
    ]),
  );
  // A call resolves to the declaration the checker returns: the function, method or variable
  // declaration around the unit's name (design 0005, call linking).
  const unitOf = new Map<ts.Node, string>();
  for (const u of surface.units) {
    unitOf.set(u.declaration, u.unit.id);
    unitOf.set(u.nameNode.parent, u.unit.id);
  }
  const testExtraction = extractTests(config, testFiles, config.tests.adapter, knownTargets, { host, unitOf });

  const units: Unit[] = surface.units.map((u) => u.unit);
  const testsByUnit = new Map<string, string[]>();
  for (const t of testExtraction.cases)
    for (const id of t.calls) testsByUnit.set(id, [...(testsByUnit.get(id) ?? []), `${t.file}:${t.line}`]);
  for (const unit of units) {
    const linked = testsByUnit.get(unit.id);
    if (linked !== undefined && (unit.kind === "function" || unit.kind === "method")) unit.tests = linked;
  }
  const testsByKey = new Map<string, string[]>();
  for (const t of testExtraction.tests) {
    const list = testsByKey.get(t.key) ?? [];
    list.push(`${t.file}:${t.line}`);
    testsByKey.set(t.key, list);
  }
  const scope = {
    units,
    entities: surface.entities,
    ports: surface.ports,
    programTypeNames: host.programTypeNames(),
    externalOperation: (target: string, operation: string) => host.hasPublicMember(target, operation),
  };
  for (const unit of units) {
    for (const g of unit.guarantees) {
      g.tests = testsByKey.get(g.key) ?? [];
      g.references = g.id === config.ids.placeholder ? [] : resolveReferences(unit, g.text, scope, config);
    }
  }
  if (options.provenance !== false) attachProvenance(config, units);

  const mutationRead = readMutationReports(config);
  const mutation =
    mutationRead === undefined
      ? undefined
      : {
          path: reportPaths(config).join(", "),
          result:
            "errors" in mutationRead
              ? mutationRead
              : { mapped: mapMutants(units, mutationRead.mutants, config.mutation.detected) },
          findings: config.mutation.findings,
          listLimit: config.mutation.listLimit,
          excluded: unitMatcher(config.mutation.exclude),
        };
  if (mutation && "mapped" in mutation.result)
    for (const [unit, counts] of countMutants(mutation.result.mapped)) unit.mutation = counts;
  // A value mutant with an outcome measures the decision on its value (#61): killed, a test pins
  // it; survived or not run, `mutant-survived` reports it.
  const measuredValues =
    mutationRead && "mutants" in mutationRead
      ? mutationRead.mutants.filter(
          (m) => m.mutator === VALUE_MUTATOR && outcomeOf(m.status, config.mutation.detected) !== "ignored",
        )
      : [];
  const decisionMeasured = measuredValues.length > 0 ? valueMeasurement(measuredValues, host, config.root) : undefined;
  // The value each value mutant changed, so a survivor on a value the contract names is told apart (#62).
  const originals = measuredValues.length > 0 ? valueOriginals(measuredValues, host, config.root) : undefined;
  // A gap in the mapping is shown, not silent (#53).
  const mutantsUnmapped =
    mutationRead && "mutants" in mutationRead && mutation && "mapped" in mutation.result
      ? mutationRead.mutants.length - mutation.result.mapped.length
      : undefined;

  const testResults = readTestResults(config);
  annotateCompleteness(units, testExtraction.cases, testResults, sideEffects);
  annotateCodeHash(units, config.root);

  const docMessages = [
    ...surface.docMessages,
    ...configMessages.map((text) => ({ file: "tsdoc.json", line: 1, text })),
  ];
  const baseline = loadBaseline(config, options.baseline);
  const revision = readRevision(config.root);
  const configHash = configHashOf(config);
  const stale = staleness(baseline, revision, configHash);
  const findings = applyAccepted(
    evaluateRules({
      config,
      units,
      tests: testExtraction.tests,
      unlinked: testExtraction.unlinked,
      docMessages,
      baseline: baseline?.report,
      ...(stale ? { baselineStale: stale } : {}),
      strayGuarantees: surface.strayGuarantees,
      surfaceFileCount: surfaceFiles.length,
      unmappedEntries: entries.filter((e) => e.source === undefined).map((e) => e.subpath),
      truncatedCollections: surface.truncatedCollections,
      ...(mutation ? { mutation: originals ? { ...mutation, changedValue: valueOfMutant(originals) } : mutation } : {}),
      ...(decisionMeasured ? { decisionMeasured } : {}),
      ...(structure && config.pure ? { structure: { ...structure, allow: config.pure.allow } } : {}),
      testBodies: {
        cases: testExtraction.cases,
        mocks: testExtraction.mocks,
        ...(structure ? { pureFile: pureFileOf(structure.files) } : {}),
        ...(config.pbt.require.length > 0 ? { pbtRequired: matchesAny(config.pbt.require) } : {}),
        ...(testResults ? { results: testResults } : {}),
      },
      ...(contract ? { contract } : {}),
      ...(purity ? { purity } : {}),
      ...(exceptions ? { exceptions } : {}),
      ...(sideEffects ? { sideEffects } : {}),
    }),
    options.accepted === false ? new Set() : readAccepted(config),
  );

  const guarantees = units.flatMap((u) => u.guarantees);
  const guaranteeKeys = new Set(guarantees.map((g) => g.key));
  const report: Report = {
    $schema: "https://raw.githubusercontent.com/marbull-x-inc/specgate/main/schema/ir.schema.json",
    version: "1",
    tool: { ...TOOL },
    generatedAt: new Date().toISOString(),
    root: config.root,
    ...(revision !== undefined ? { revision } : {}),
    configHash,
    mode: config.mode,
    units: units.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    vocabulary: { entities: surface.entities, ports: surface.ports },
    tests: testExtraction.tests,
    findings,
    summary: {
      units: units.length,
      unitsWithoutGuarantee: units.filter((u) => u.guarantees.length === 0).length,
      guarantees: guarantees.length,
      guaranteesWithoutTest: guarantees.filter((g) => g.tests.length === 0).length,
      tests: testExtraction.tests.length,
      orphanTests: testExtraction.tests.filter((t) => !guaranteeKeys.has(t.key)).length,
      unlinkedTests: testExtraction.unlinked.length,
      findings: {
        fail: findings.filter((f) => f.severity === "fail").length,
        warn: findings.filter((f) => f.severity === "warn").length,
        info: findings.filter((f) => f.severity === "info").length,
      },
      ...(mutantsUnmapped !== undefined ? { mutantsUnmapped } : {}),
    },
    ...(structure ? { files: structure.files } : {}),
  };
  return { report, extracted: surface.units, host, surfaceFiles, testFiles };
}

/** Exit code policy: blocking mode fails on any `fail` finding; advisory always exits 0. */
export function exitCodeFor(report: Report, strict = false): number {
  if (report.mode === "advisory" && !strict) return 0;
  return report.summary.findings.fail > 0 ? 1 : 0;
}

/** Whether a path is a surface file of class `pure`; a file outside the surface is not. */
/** `Unit.codeHash`: the unit's own text hash plus the lines of its helpers and read constants. */
function annotateCodeHash(units: readonly Unit[], root: string): void {
  const lines = new Map<string, string[] | undefined>();
  const linesOf = (file: string): string[] | undefined => {
    if (!lines.has(file)) {
      try {
        lines.set(file, readFileSync(resolve(root, file), "utf8").split("\n"));
      } catch {
        lines.set(file, undefined);
      }
    }
    return lines.get(file);
  };
  const text = (file: string, line: number, endLine: number): string =>
    (linesOf(file) ?? []).slice(line - 1, endLine).join("\n");
  for (const unit of units) {
    if (unit.kind !== "function" && unit.kind !== "method") continue;
    const parts = [
      unit.implHash,
      ...(unit.helperRanges ?? []).map((r) => text(unit.file, r.line, r.endLine)),
      ...(unit.constantRanges ?? []).map((r) => `${r.file}\n${text(r.file, r.line, r.endLine)}`),
    ];
    unit.codeHash = sha256(parts.join("\n\u0000"));
  }
}

/** Per-unit facts for the completeness table of the Step Summary (design 0005, phase 7). */
function annotateCompleteness(
  units: readonly Unit[],
  cases: readonly TestBody[],
  results: ReturnType<typeof readTestResults>,
  sideEffects: readonly SideEffectUnit[] | undefined,
): void {
  const byUnit = new Map<string, TestBody[]>();
  for (const t of cases) for (const id of t.calls) byUnit.set(id, [...(byUnit.get(id) ?? []), t]);
  const computed = new Map((sideEffects ?? []).map((s) => [s.id, s.computed] as const));
  for (const unit of units) {
    if (unit.kind !== "function" && unit.kind !== "method") continue;
    const linked = byUnit.get(unit.id);
    if (linked !== undefined) {
      unit.property = linked.some((t) => t.properties);
      if (results !== undefined && results.errors.length === 0) {
        const outcomes = { passed: 0, failed: 0, skipped: 0, missing: 0 };
        for (const t of linked) outcomes[testOutcomeOf(results.results, t.file, t.titles) ?? "missing"] += 1;
        unit.testOutcomes = outcomes;
      }
    }
    const effects = computed.get(unit.id);
    if (effects !== undefined) unit.sideEffects = [...effects];
  }
}

function matchesAny(globs: readonly string[]): (path: string) => boolean {
  const patterns = globs.map(globToRegExp);
  return (path) => patterns.some((re) => re.test(path));
}

function pureFileOf(files: readonly FileEntry[]): (path: string) => boolean {
  const pure = new Set(files.filter((f) => f.class === "pure").map((f) => f.path));
  return (path) => pure.has(path);
}

/** `mutation.exclude`: an entry is a unit id, or a glob over the unit's file. */
function unitMatcher(entries: readonly string[]): (unit: Unit) => boolean {
  const ids = new Set(entries);
  const globs = entries.map(globToRegExp);
  return (unit) => ids.has(unit.id) || globs.some((g) => g.test(unit.file));
}

/** The value a value mutant changed, from the sites matched in today's sources (#62). */
function valueOfMutant(originals: ReadonlyMap<Mutant, string>): (mutant: Mutant) => string | undefined {
  return (mutant) => originals.get(mutant);
}
