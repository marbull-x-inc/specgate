import { type Config, RULE_IDS, type RuleId, severityOf } from "../config/schema.ts";
import type { ContractExtraction } from "../extract/contract.ts";
import { decisionMentioned } from "../extract/decisions.ts";
import type { ExceptionUnit } from "../extract/exceptions.ts";
import type { PurityViolation } from "../extract/purity.ts";
import type { SideEffectUnit } from "../extract/side-effects.ts";
import type { Decision, Finding, Report, Severity, TestCase, Unit } from "../ir/schema.ts";
import { applyAcceptTags } from "./accept-tags.ts";
import { evaluateContractRules } from "./contract.ts";
import { escapeRegExp, evaluateDecisionRules, linkedTestsIndex } from "./decisions.ts";
import { evaluateExceptionRules } from "./exceptions.ts";
import { evaluateMutationRules, type MutationRuleInput } from "./mutation.ts";
import { evaluatePurityRules } from "./purity.ts";
import { evaluateSideEffectRules } from "./side-effects.ts";
import { evaluateStructureRules, type StructureRuleInput } from "./structure.ts";
import { evaluateTestRules, type TestRuleInput } from "./tests.ts";

/**
 * Deterministic judgement rules.
 *
 * @remarks
 * Every rule is a pure function of the extracted data (plus the previous report for change
 * detection), so the same sources always yield the same findings. Severity is configuration:
 * the rule only says what it saw. `mode: "advisory"` keeps the exit code at 0 whatever the
 * severities, which is how a repo adopts the gate before making it blocking.
 */
export interface RuleContext {
  config: Config;
  units: readonly Unit[];
  tests: readonly TestCase[];
  unlinked: ReadonlyArray<{ file: string; line: number; title: string }>;
  docMessages: ReadonlyArray<{ file: string; line: number; text: string }>;
  baseline: Report | undefined;
  /** `@guarantee` docs on declarations that did not become units. */
  strayGuarantees?: ReadonlyArray<{ file: string; line: number; name: string; reason: string }>;
  /** How many files `surface.include` / `exclude` selected (for `surface-empty`). */
  surfaceFileCount?: number;
  /** `package.json#exports` subpaths with no source module to read guarantees from. */
  unmappedEntries?: readonly string[];
  /** Collections whose `member` decisions were cut at `decisions.collectionLimit`. */
  truncatedCollections?: ReadonlyArray<{ name: string; file: string; size: number }>;
  /** The default baseline came from another revision or config (see `baseline-stale`). */
  baselineStale?: { baseline: string; current: string };
  /** Whether a loaded value report measured a decision (#61); absent when none is loaded. */
  decisionMeasured?: (unit: Unit, decision: Decision) => boolean;
  /** The mutation report (`mutation.report`), mapped to units; absent when none is configured. */
  mutation?: Omit<MutationRuleInput, "linkedTests">;
  /** File classes and imports (design 0005); absent when `pure` is unset. */
  structure?: StructureRuleInput;
  /** Tests linked by call, module mocks and `tests.results` (design 0005, phase 6). */
  testBodies?: Omit<TestRuleInput, "units" | "titleLinked">;
  /** Documented-contract facts of `pure` units and `io` files (design 0005); absent when `pure` is unset. */
  contract?: ContractExtraction;
  /** Anti-patterns in `pure` files (design 0005); absent when `pure` is unset. */
  /** Error types per `pure` unit, computed and documented (design 0005); absent when `pure` is unset. */
  exceptions?: readonly ExceptionUnit[];
  /** Port bindings each `pure` unit commands, declared and computed (design 0005). */
  sideEffects?: readonly SideEffectUnit[];
  purity?: { violations: readonly PurityViolation[]; pureFiles: ReadonlySet<string> };
}

/**
 * `downgrade` lowers the configured severity one step (fail → warn, warn → info); `gate` makes a
 * finding that is not `off` a `fail` (the design 0005 completeness gate).
 */
type Draft = Omit<Finding, "severity"> & { downgrade?: boolean; gate?: boolean };

function toIrSeverity(config: Config, rule: RuleId): Severity | undefined {
  const s = severityOf(config, rule);
  return s === "off" ? undefined : s;
}

export function evaluateRules(ctx: RuleContext): Finding[] {
  const drafts: Array<{ rule: RuleId; draft: Draft }> = [];
  const emit = (rule: RuleId, draft: Omit<Draft, "rule">): void => {
    drafts.push({ rule, draft: { rule, ...draft } });
  };
  const idPattern = new RegExp(ctx.config.ids.pattern);
  const placeholder = ctx.config.ids.placeholder;
  const guaranteeKeys = new Set<string>();
  const ignoredDecisions = new Set(ctx.config.decisions.ignore);
  // Several units may share an id (overload signatures); a decision may be named on any of them.
  const unitsById = new Map<string, Unit[]>();
  for (const u of ctx.units) unitsById.set(u.id, [...(unitsById.get(u.id) ?? []), u]);
  const callersOf = new Map<string, string[]>();
  for (const u of ctx.units)
    for (const callee of u.operationCalls) callersOf.set(callee, [...(callersOf.get(callee) ?? []), u.id]);

  if (ctx.structure) evaluateStructureRules(ctx.structure, emit);
  if (ctx.testBodies)
    evaluateTestRules(
      {
        ...ctx.testBodies,
        units: ctx.units,
        titleLinked: new Set(ctx.tests.map((t) => `${t.file}:${t.line}`)),
      },
      emit,
    );
  if (ctx.contract) evaluateContractRules(ctx.contract, emit);
  if (ctx.purity) evaluatePurityRules(ctx.purity.violations, emit);
  if (ctx.exceptions) evaluateExceptionRules(ctx.exceptions, emit);
  if (ctx.sideEffects) evaluateSideEffectRules(ctx.sideEffects, emit);

  for (const m of ctx.docMessages) emit("tsdoc-syntax", { message: m.text, file: m.file, line: m.line });

  for (const s of ctx.strayGuarantees ?? [])
    emit("guarantee-on-non-unit", {
      message: `${s.name} has @guarantee but is not a unit (${s.reason}); its guarantees are not checked`,
      file: s.file,
      line: s.line,
    });

  for (const subpath of ctx.unmappedEntries ?? [])
    emit("entry-unmapped", {
      message: `package.json#exports "${subpath}" points only to build output; map it to its source module with surface.entries to write guarantees on it`,
      file: "package.json",
    });

  if (ctx.surfaceFileCount !== undefined && ctx.units.length === 0)
    emit("surface-empty", {
      message:
        ctx.surfaceFileCount === 0
          ? "surface.include / exclude matched no file"
          : `${ctx.surfaceFileCount} surface file(s) matched but no unit was extracted; check surface.mode ("referenced" needs a non-test importer), surface.exclude (e.g. **/index.ts in a single-file library) and that tsconfig includes the sources`,
    });

  for (const unit of ctx.units) {
    const real = unit.guarantees.filter((g) => g.id !== placeholder && g.id !== "");
    if (unit.guarantees.length === 0) {
      emit("operation-no-guarantee", {
        message: `${unit.id} has no guarantee (${unit.hasDoc ? "doc without @guarantee / @throws" : "no doc comment"})`,
        file: unit.file,
        line: unit.line,
        unit: unit.id,
      });
    } else if (real.length === 0) {
      emit("guarantee-placeholder", {
        message: `${unit.id} has only placeholder guarantees`,
        file: unit.file,
        line: unit.line,
        unit: unit.id,
      });
    }
    const seenIds = new Map<string, number>();
    for (const g of unit.guarantees) {
      if (g.id === placeholder) {
        emit("guarantee-placeholder", {
          message: `${unit.id}: @${g.source} ${placeholder} is still a placeholder`,
          file: unit.file,
          line: g.line,
          unit: unit.id,
        });
        continue;
      }
      if (g.id === "" || !idPattern.test(g.id)) {
        emit("guarantee-id-invalid", {
          message: `${unit.id}: @${g.source} id "${g.id}" does not match ${ctx.config.ids.pattern}`,
          file: unit.file,
          line: g.line,
          unit: unit.id,
          guarantee: g.key,
        });
        continue;
      }
      seenIds.set(g.id, (seenIds.get(g.id) ?? 0) + 1);
      guaranteeKeys.add(g.key);
      if (g.tests.length === 0) {
        emit("guarantee-no-test", {
          message: `${g.key} has no test naming it`,
          file: unit.file,
          line: g.line,
          unit: unit.id,
          guarantee: g.key,
        });
      }
      for (const ref of g.references) {
        if (ref.kind === "unresolved") {
          emit("identifier-unresolved", {
            message: `${g.key}: "${ref.raw}" is not a parameter, declared port, entity or public operation`,
            file: unit.file,
            line: g.line,
            unit: unit.id,
            guarantee: g.key,
          });
        }
      }
    }
    for (const [id, count] of seenIds) {
      if (count > 1)
        emit("guarantee-id-duplicate", {
          message: `${unit.id}: id "${id}" is declared ${count} times`,
          file: unit.file,
          line: unit.line,
          unit: unit.id,
        });
    }
    if (unit.kind === "method" && unit.guarantees.length > 0) {
      const memberToType = new Map(unit.injectedPorts.map((p) => [p.member, p.type] as const));
      const declared = new Set([...unit.uses, ...unit.modifies].filter((p) => p !== placeholder));
      const actual = new Set(unit.portCalls.map((c) => memberToType.get(c.port) ?? c.port));
      const undeclared = [...actual].filter((t) => !declared.has(t) && !declared.has(stripInterfacePrefix(t)));
      const unused = [...declared].filter((d) => ![...actual].some((a) => a === d || stripInterfacePrefix(a) === d));
      if (undeclared.length > 0)
        emit("uses-mismatch", {
          message: `${unit.id} calls ports not declared in @uses/@modifies: ${undeclared.join(", ")}`,
          file: unit.file,
          line: unit.line,
          unit: unit.id,
        });
      if (unused.length > 0)
        emit("uses-mismatch", {
          message: `${unit.id} declares ports it never calls: ${unused.join(", ")}`,
          file: unit.file,
          line: unit.line,
          unit: unit.id,
        });
    }
    // In a `pure` file the phase 2 rules report these, each under its own rule.
    const coveredByPurity = ctx.purity?.pureFiles.has(unit.file) ?? false;
    for (const env of coveredByPurity ? [] : unit.envInputs) {
      emit("env-input-direct", {
        message: `${unit.id} reads an environment input directly (${env.expression}); route it through a port`,
        file: unit.file,
        line: env.line,
        unit: unit.id,
      });
    }
  }

  evaluateDecisionRules(
    {
      units: ctx.units,
      tests: ctx.tests,
      ignore: ignoredDecisions,
      callersOf,
      corpusOf: (unit) => contractCorpus(unit, unitsById, callersOf, placeholder),
      stated: (unit) => unit.guarantees.some((g) => g.id !== placeholder && g.id !== ""),
      truncatedCollections: ctx.truncatedCollections ?? [],
      collectionLimit: ctx.config.decisions.collectionLimit,
      ...(ctx.decisionMeasured ? { measured: ctx.decisionMeasured } : {}),
    },
    emit,
  );

  if (ctx.mutation) {
    const gateOf = completenessGate(ctx);
    evaluateMutationRules(
      {
        ...ctx.mutation,
        linkedTests: linkedTestsIndex(ctx.tests, callersOf),
        namedBy: (unit, value) => namingContract(unit, value, unitsById, callersOf, placeholder, ignoredDecisions),
        ...(ctx.testBodies?.pureFile ? { pureFile: ctx.testBodies.pureFile } : {}),
      },
      (rule, draft) =>
        emit(
          rule,
          rule === "mutant-survived" && draft.unit !== undefined && gateOf(draft.unit)
            ? { ...draft, gate: true }
            : draft,
        ),
    );
  }

  for (const t of ctx.tests) {
    if (!guaranteeKeys.has(t.key)) {
      // `Target#op.id` with no such guarantee, while a top-level `op.id` exists: say where the target came from.
      const bare = t.key.includes("#") ? t.key.slice(t.key.indexOf("#") + 1) : undefined;
      const hint =
        bare !== undefined && guaranteeKeys.has(bare)
          ? ` (a guarantee ${bare} exists; the target "${t.key.slice(0, t.key.indexOf("#"))}" comes from the title or an enclosing describe)`
          : "";
      emit("test-orphan", {
        message: `test names "${t.key}" but no guarantee with that key exists${hint}`,
        file: t.file,
        line: t.line,
        test: t.key,
        ...(t.unitId ? { unit: t.unitId } : {}),
      });
    } else if (t.status === "todo") {
      emit("test-todo", {
        message: `${t.key} is still test.todo`,
        file: t.file,
        line: t.line,
        test: t.key,
        ...(t.unitId ? { unit: t.unitId } : {}),
      });
    } else if (t.status === "failing" && guaranteeKeys.has(t.key)) {
      // The test documents that the implementation does not keep the guarantee (yet).
      emit("guarantee-known-violation", {
        message: `${t.key} has a test expected to fail (test.failing / test.fails): the implementation is known not to keep it`,
        file: t.file,
        line: t.line,
        test: t.key,
        ...(t.unitId ? { unit: t.unitId } : {}),
      });
    }
  }

  if (ctx.baseline) {
    const stale = ctx.baselineStale;
    if (stale)
      emit("baseline-stale", {
        message: `the baseline report was written on ${stale.baseline}, this run is on ${stale.current}; it may come from another branch, so the change-detection findings are one step lower. Pass --baseline to compare on purpose`,
        file: `${ctx.config.output.dir}/report.json`,
      });
    evaluateAgainstBaseline(
      ctx,
      ctx.baseline,
      stale ? (rule, draft) => emit(rule, { ...draft, downgrade: true }) : emit,
    );
  }

  const raw: Finding[] = [];
  for (const { rule, draft } of drafts) {
    const { downgrade, gate, ...finding } = draft;
    const configured = toIrSeverity(ctx.config, rule);
    const severity = configured && gate ? "fail" : configured && downgrade ? lowered(configured) : configured;
    if (severity) raw.push({ ...finding, severity });
  }
  const findings = applyAcceptTags(ctx.units, raw, (rule) => toIrSeverity(ctx.config, rule));
  const order: Record<Severity, number> = { fail: 0, warn: 1, info: 2 };
  return findings.sort(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      (a.file ?? "").localeCompare(b.file ?? "") ||
      (a.line ?? 0) - (b.line ?? 0),
  );
}

function lowered(severity: Severity): Severity {
  return severity === "fail" ? "warn" : "info";
}

function stripInterfacePrefix(name: string): string {
  return /^I[A-Z]/.test(name) ? name.slice(1) : name;
}

function evaluateAgainstBaseline(
  ctx: RuleContext,
  baseline: Report,
  emit: (rule: RuleId, draft: Omit<Draft, "rule">) => void,
): void {
  const baseTests = new Map(baseline.tests.map((t) => [`${t.key}@${t.file}`, t] as const));
  const currentTests = new Map(ctx.tests.map((t) => [`${t.key}@${t.file}`, t] as const));
  const testsUnchanged = (key: string): boolean => {
    const current = ctx.tests.filter((t) => t.key === key);
    if (current.length === 0) return true;
    return current.every((t) => {
      const before = baseTests.get(`${t.key}@${t.file}`);
      return before !== undefined && before.bodyHash === t.bodyHash;
    });
  };
  void currentTests;
  const currentIds = new Set(ctx.units.map((u) => u.id));
  const superseded = new Set(ctx.units.map((u) => u.supersedes).filter((s): s is string => s !== undefined));

  for (const baseUnit of baseline.units) {
    const unit = ctx.units.find((u) => u.id === baseUnit.id);
    if (!unit) {
      if (!currentIds.has(baseUnit.id) && !superseded.has(baseUnit.id)) {
        emit("operation-removed", {
          message: `${baseUnit.id} disappeared from the public surface without @supersedes`,
          file: baseUnit.file,
          line: baseUnit.line,
          unit: baseUnit.id,
        });
      }
      continue;
    }
    let anyGuaranteeChanged = false;
    for (const baseG of baseUnit.guarantees) {
      const g = unit.guarantees.find((x) => x.key === baseG.key);
      if (!g) continue;
      if (g.textHash !== baseG.textHash) {
        anyGuaranteeChanged = true;
        if (testsUnchanged(g.key) && g.tests.length > 0) {
          emit("guarantee-changed-test-unchanged", {
            message: `${g.key} text changed but none of its tests changed`,
            file: unit.file,
            line: g.line,
            unit: unit.id,
            guarantee: g.key,
          });
        }
      }
    }
    const anyTestChanged = unit.guarantees.some((g) => !testsUnchanged(g.key));
    if (unit.implHash !== baseUnit.implHash && !anyGuaranteeChanged && !anyTestChanged && unit.guarantees.length > 0) {
      emit("impl-changed-spec-unchanged", {
        message: `${unit.id} implementation changed but neither guarantees nor tests did`,
        file: unit.file,
        line: unit.line,
        unit: unit.id,
      });
    }
  }
}

export const ALL_RULES: readonly RuleId[] = RULE_IDS;

/**
 * The completeness gate of design 0005: with `pure` set and a baseline from this revision line,
 * a `mutant-survived` finding is a `fail` when its unit is new or its code changed (`codeHash`:
 * body, helpers and read constants; `implHash` against an older baseline), or
 * when the unit has more survivors (Survived plus NoCoverage) than in the baseline (the ratchet).
 * Otherwise it keeps its configured severity.
 */
function completenessGate(ctx: RuleContext): (unitId: string) => boolean {
  const baseline = ctx.baseline;
  if (ctx.config.pure === undefined || baseline === undefined || ctx.baselineStale !== undefined) return () => false;
  const before = new Map(baseline.units.map((u) => [u.id, u] as const));
  const now = new Map(ctx.units.map((u) => [u.id, u] as const));
  const survivors = (u: Unit): number | undefined =>
    u.mutation === undefined ? undefined : u.mutation.survived + u.mutation.noCoverage;
  return (unitId) => {
    const unit = now.get(unitId);
    if (unit === undefined) return false;
    const base = before.get(unitId);
    if (base === undefined) return true;
    const changed =
      base.codeHash !== undefined && unit.codeHash !== undefined
        ? base.codeHash !== unit.codeHash
        : base.implHash !== unit.implHash;
    if (changed) return true;
    const was = survivors(base);
    const is = survivors(unit);
    return was !== undefined && is !== undefined && is > was;
  };
}

/**
 * The contract text a unit's decisions may be named in: its own guarantees and examples, plus
 * those of every surface unit that reaches it (transitively). A test of `ms("1d")` pins the
 * decisions of the `parse` it delegates to, so a value named on the caller counts.
 */
/**
 * The first guarantee or example, of the unit or of a surface unit that reaches it, whose text
 * names the value (the match `decision-unspecified` uses), in the order `contractCorpus` reads
 * them. A value in `decisions.ignore` is named by nothing here, and a one-letter value only when
 * the text quotes it.
 */
function namingContract(
  unit: Unit,
  value: string,
  unitsById: ReadonlyMap<string, readonly Unit[]>,
  callersOf: ReadonlyMap<string, string[]>,
  placeholder: string,
  ignore: ReadonlySet<string>,
): { by: string; text: string } | undefined {
  if (ignore.has(value)) return undefined;
  const probe: Decision = { kind: "constant", values: [value], names: [], expression: value, line: 0 };
  // A one-letter value ("a") is named only quoted or in code: in prose it is a word of the sentence.
  const letter = /^\p{L}$/u.test(value);
  const quoted = new RegExp(`[\`"'“‘]${escapeRegExp(value)}[\`"'”’]`, "u");
  const names = (text: string): boolean => (letter ? quoted.test(text) : decisionMentioned(probe, text, new Set()));
  const seen = new Set<string>();
  const queue = [unit.id];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    for (const u of unitsById.get(id) ?? []) {
      for (const g of u.guarantees)
        if (g.id !== placeholder && g.id !== "" && names(`${g.text} ${g.throws ?? ""}`))
          return { by: `\`${g.key}\``, text: g.text };
      for (const e of u.examples)
        if (names(`${e.expression} ${e.expected}`))
          return { by: `the example of ${u.id}`, text: `${e.expression} → ${e.expected}` };
    }
    queue.push(...(callersOf.get(id) ?? []));
  }
  return undefined;
}

function contractCorpus(
  unit: Unit,
  unitsById: ReadonlyMap<string, readonly Unit[]>,
  callersOf: ReadonlyMap<string, string[]>,
  placeholder: string,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const queue = [unit.id];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    for (const u of unitsById.get(id) ?? []) {
      for (const g of u.guarantees) if (g.id !== placeholder && g.id !== "") parts.push(`${g.text} ${g.throws ?? ""}`);
      for (const e of u.examples) parts.push(`${e.expression} ${e.expected}`);
    }
    queue.push(...(callersOf.get(id) ?? []));
  }
  return parts.join("\n");
}
