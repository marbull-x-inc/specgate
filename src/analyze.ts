import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type ts from "typescript";
import { applyAccepted, readAccepted } from "./accepted.ts";
import type { Config } from "./config/schema.ts";
import { extractContract } from "./extract/contract.ts";
import { extractExceptions } from "./extract/exceptions.ts";
import { createProgramHost, type ProgramHost } from "./extract/program.ts";
import { extractPurity } from "./extract/purity.ts";
import { extractSideEffects, type SideEffectUnit } from "./extract/side-effects.ts";
import { extractStructure, fileClassifier } from "./extract/structure.ts";
import { type ExtractedUnit, extractSurface } from "./extract/surface.ts";
import { extractTests, type TestBody } from "./extract/tests/index.ts";
import { createTsdocParser } from "./extract/tsdoc-parser.ts";
import { type FileEntry, isReport, type Report, type TestCase, type Unit } from "./ir/schema.ts";
import { countMutants, mapMutants, readMutationReports, reportPaths } from "./mutation/report.ts";
import { attachProvenance } from "./provenance/git.ts";
import { readRevision } from "./provenance/revision.ts";
import { evaluateRules } from "./rules/index.ts";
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
  /** Skip git calls (faster; used by tests). */
  provenance?: boolean;
  /** Previous report for change detection; defaults to `<outDir>/report.json` when present. */
  baseline?: Report | null;
  /**
   * Where this run's report goes (`check --out`), relative to `config.root`; defaults to
   * `output.dir`. The default baseline is the report a previous run left there.
   */
  outDir?: string;
  /** Apply the accepted-findings file (default true). */
  accepted?: boolean;
}

/**
 * The previous report for change detection. `chosen` is true when someone picked it (`--baseline`,
 * `output.baseline`), false for the default `<outDir>/report.json` a previous local run left.
 */
function loadBaseline(
  config: Config,
  explicit: Report | null | undefined,
  defaultPath: string,
): { report: Report; chosen: boolean } | undefined {
  if (explicit === null) return undefined;
  if (explicit) return { report: explicit, chosen: true };
  const path = resolve(config.root, config.output.baseline ?? defaultPath);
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
 * Runs extraction, test linking, provenance and rules, producing the IR.
 *
 * @remarks
 * A test is linked to the units its body calls, resolved by the checker; nothing is read from
 * titles or file names, so a test file may be split or moved freely.
 */
export async function analyze(config: Config, options: AnalyzeOptions = {}): Promise<Analysis> {
  const surfaceFiles = await expandGlobs(config.root, config.surface.include, config.surface.exclude);
  const testFiles = await expandGlobs(config.root, config.tests.include);
  const host = createProgramHost(config.root, config.tsconfig, [...surfaceFiles, ...testFiles]);
  const { parser, configMessages } = createTsdocParser(config.root);
  const surface = extractSurface(host, config, parser, surfaceFiles, testFiles, fileClassifier(config));
  const structure = extractStructure(host, config, surfaceFiles);
  const contract = extractContract(host, config, parser, surface.units, surfaceFiles);
  const pureFiles = structure.files.filter((f) => f.class === "pure").map((f) => f.path);
  const exceptions = extractExceptions(host, config, parser, surface.units);
  const sideEffects = extractSideEffects(host, config, parser, surface.units, exceptions);
  const purity = {
    violations: extractPurity(
      host,
      config,
      pureFiles,
      surface.units.map((u) => u.unit),
      new Set(surface.ports.map((p) => p.name)),
    ),
    pureFiles: new Set(pureFiles),
  };
  // A call resolves to the declaration the checker returns: the function, method or variable
  // declaration around the unit's name.
  const unitOf = new Map<ts.Node, string>();
  for (const u of surface.units) {
    unitOf.set(u.declaration, u.unit.id);
    unitOf.set(u.nameNode.parent, u.unit.id);
  }
  const testExtraction = extractTests(config, testFiles, config.tests.adapter, { host, unitOf });

  const units: Unit[] = surface.units.map((u) => u.unit);
  const testsByUnit = new Map<string, string[]>();
  for (const t of testExtraction.cases)
    for (const id of t.calls) testsByUnit.set(id, [...(testsByUnit.get(id) ?? []), `${t.file}:${t.line}`]);
  for (const unit of units) {
    const linked = testsByUnit.get(unit.id);
    if (linked !== undefined && unit.kind !== "port") unit.tests = linked;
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
  // A gap in the mapping is shown, not silent (#53).
  const mutantsUnmapped =
    mutationRead && "mutants" in mutationRead && mutation && "mapped" in mutation.result
      ? mutationRead.mutants.length - mutation.result.mapped.length
      : undefined;

  const testResults = readTestResults(config);
  annotateCompleteness(units, testExtraction.cases, testResults, sideEffects);
  for (const e of exceptions) {
    // `e.line` is the doc comment's line when there is one, so id and file identify the unit.
    const unit = units.find((u) => u.id === e.id && u.file === e.file);
    if (unit) unit.throws = [...e.computed];
  }
  annotateCodeHash(units, config.root);

  const docMessages = [
    ...surface.docMessages,
    ...configMessages.map((text) => ({ file: "tsdoc.json", line: 1, text })),
  ];
  const defaultBaseline = `${options.outDir ?? config.output.dir}/report.json`;
  const baseline = loadBaseline(config, options.baseline, defaultBaseline);
  const revision = readRevision(config.root);
  const configHash = configHashOf(config);
  const stale = staleness(baseline, revision, configHash);
  const findings = applyAccepted(
    evaluateRules({
      config,
      units,
      tests: testExtraction.cases,
      docMessages,
      baseline: baseline?.report,
      ...(stale ? { baselineStale: { ...stale, file: defaultBaseline } } : {}),
      surfaceFileCount: surfaceFiles.length,
      truncatedCollections: surface.truncatedCollections,
      ...(mutation ? { mutation } : {}),
      structure: { ...structure, allow: config.pure.allow },
      testBodies: {
        mocks: testExtraction.mocks,
        pureFile: pureFileOf(structure.files),
        ...(config.pbt.require.length > 0 ? { pbtRequired: matchesAny(config.pbt.require) } : {}),
        ...(testResults ? { results: testResults } : {}),
      },
      contract,
      purity,
      exceptions,
      sideEffects,
    }),
    options.accepted === false ? new Set() : readAccepted(config),
  );

  const tests: TestCase[] = testExtraction.cases.map(
    ({ hasBody: _hasBody, nondeterministic: _nondeterministic, expected: _expected, ...t }) => t,
  );
  const report: Report = {
    $schema: "https://raw.githubusercontent.com/marbull-x-inc/specgate/main/schema/ir.schema.json",
    version: "2",
    tool: { ...TOOL },
    generatedAt: new Date().toISOString(),
    root: config.root,
    ...(revision !== undefined ? { revision } : {}),
    configHash,
    mode: config.mode,
    units: units.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    ports: surface.ports,
    tests,
    findings,
    summary: {
      units: units.length,
      unitsWithoutTest: units.filter((u) => u.kind !== "port" && u.tests === undefined).length,
      tests: tests.length,
      testsWithoutUnit: tests.filter((t) => t.calls.length === 0).length,
      findings: {
        fail: findings.filter((f) => f.severity === "fail").length,
        warn: findings.filter((f) => f.severity === "warn").length,
        info: findings.filter((f) => f.severity === "info").length,
      },
      ...(mutantsUnmapped !== undefined ? { mutantsUnmapped } : {}),
    },
    files: structure.files,
  };
  return { report, extracted: surface.units, host, surfaceFiles, testFiles };
}

/** Exit code policy: blocking mode fails on any `fail` finding; advisory always exits 0. */
export function exitCodeFor(report: Report, strict = false): number {
  if (report.mode === "advisory" && !strict) return 0;
  return report.summary.findings.fail > 0 ? 1 : 0;
}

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
    if (unit.kind === "port") continue;
    const parts = [
      unit.implHash,
      ...(unit.helperRanges ?? []).map((r) => text(unit.file, r.line, r.endLine)),
      ...(unit.constantRanges ?? []).map((r) => `${r.file}\n${text(r.file, r.line, r.endLine)}`),
    ];
    unit.codeHash = sha256(parts.join("\n\u0000"));
  }
}

/** Per-unit facts for the completeness table of the Step Summary. */
function annotateCompleteness(
  units: readonly Unit[],
  cases: readonly TestBody[],
  results: ReturnType<typeof readTestResults>,
  sideEffects: readonly SideEffectUnit[],
): void {
  const byUnit = new Map<string, TestBody[]>();
  for (const t of cases) for (const id of t.calls) byUnit.set(id, [...(byUnit.get(id) ?? []), t]);
  const computed = new Map(sideEffects.map((s) => [s.id, s.computed] as const));
  const declaredEffects = new Map(sideEffects.flatMap((s) => (s.declared ? [[s.id, s.declared] as const] : [])));
  for (const unit of units) {
    if (unit.kind === "port") continue;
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
    const declared = declaredEffects.get(unit.id);
    if (declared !== undefined) unit.declaredSideEffects = [...declared];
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
