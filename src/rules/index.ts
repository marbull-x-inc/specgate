import { type Config, RULE_IDS, type RuleId, severityOf } from "../config/schema.ts";
import type { ContractExtraction } from "../extract/contract.ts";
import type { ExceptionUnit } from "../extract/exceptions.ts";
import type { PurityViolation } from "../extract/purity.ts";
import type { SideEffectUnit } from "../extract/side-effects.ts";
import type { TestBody } from "../extract/tests/index.ts";
import type { Finding, Report, Severity, Unit } from "../ir/schema.ts";
import { applyAcceptTags } from "./accept-tags.ts";
import { evaluateContractRules } from "./contract.ts";
import { evaluateDecisionRules, linkedTestsIndex } from "./decisions.ts";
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
  /** Every test, linked to the units it calls */
  tests: readonly TestBody[];
  docMessages: ReadonlyArray<{ file: string; line: number; text: string }>;
  baseline: Report | undefined;
  /** How many files `surface.include` / `exclude` selected (for `surface-empty`). */
  surfaceFileCount?: number;
  /** Collections whose `member` decisions were cut at `decisions.collectionLimit`. */
  truncatedCollections?: ReadonlyArray<{ name: string; file: string; size: number }>;
  /** The default baseline (`file`) came from another revision or config (see `baseline-stale`). */
  baselineStale?: { baseline: string; current: string; file?: string };
  /** The mutation report (`mutation.report`), mapped to units; absent when none is configured. */
  mutation?: Omit<MutationRuleInput, "linkedTests" | "pureFile">;
  /** File classes and imports. */
  structure: StructureRuleInput;
  /** Module mocks, `tests.results` and the `pure` / `pbt.require` matchers. */
  testBodies: Omit<TestRuleInput, "units" | "cases">;
  /** Documented-contract facts of `pure` units and `io` files. */
  contract: ContractExtraction;
  /** Error types per `pure` unit, computed and documented. */
  exceptions: readonly ExceptionUnit[];
  /** Port bindings each `pure` unit commands, declared and computed. */
  sideEffects: readonly SideEffectUnit[];
  /** Anti-patterns in `pure` files. */
  purity: { violations: readonly PurityViolation[]; pureFiles: ReadonlySet<string> };
}

/**
 * `downgrade` lowers the configured severity one step (fail → warn, warn → info); `gate` makes a
 * finding that is not `off` a `fail` (the completeness gate).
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
  const callersOf = new Map<string, string[]>();
  for (const u of ctx.units)
    for (const callee of u.operationCalls) callersOf.set(callee, [...(callersOf.get(callee) ?? []), u.id]);
  const linkedTests = linkedTestsIndex(ctx.tests, callersOf);

  evaluateStructureRules(ctx.structure, emit);
  evaluateTestRules({ ...ctx.testBodies, cases: ctx.tests, units: ctx.units }, emit);
  evaluateContractRules(ctx.contract, emit);
  evaluatePurityRules(ctx.purity.violations, emit);
  evaluateExceptionRules(ctx.exceptions, emit);
  evaluateSideEffectRules(ctx.sideEffects, emit);

  for (const m of ctx.docMessages) emit("tsdoc-syntax", { message: m.text, file: m.file, line: m.line });

  if (ctx.surfaceFileCount !== undefined && ctx.units.length === 0)
    emit("surface-empty", {
      message:
        ctx.surfaceFileCount === 0
          ? "surface.include / exclude matched no file"
          : `${ctx.surfaceFileCount} surface file(s) matched but no unit was extracted; check surface.mode ("referenced" needs a non-test importer), surface.exclude (e.g. **/index.ts in a single-file library) and that tsconfig includes the sources`,
    });

  evaluateDecisionRules(
    {
      units: ctx.units,
      linkedTests,
      truncatedCollections: ctx.truncatedCollections ?? [],
      collectionLimit: ctx.config.decisions.collectionLimit,
    },
    emit,
  );

  if (ctx.mutation) {
    const gateOf = completenessGate(ctx);
    evaluateMutationRules({ ...ctx.mutation, linkedTests, pureFile: ctx.testBodies.pureFile }, (rule, draft) =>
      emit(
        rule,
        rule === "mutant-survived" && draft.unit !== undefined && gateOf(draft.unit) ? { ...draft, gate: true } : draft,
      ),
    );
  }

  if (ctx.baseline) {
    const stale = ctx.baselineStale;
    if (stale)
      emit("baseline-stale", {
        message: `the baseline report was written on ${stale.baseline}, this run is on ${stale.current}; it may come from another branch, so the change-detection findings are one step lower and the completeness gate is off. Pass --baseline to compare on purpose`,
        file: stale.file ?? `${ctx.config.output.dir}/report.json`,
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

function evaluateAgainstBaseline(
  ctx: RuleContext,
  baseline: Report,
  emit: (rule: RuleId, draft: Omit<Draft, "rule">) => void,
): void {
  const currentIds = new Set(ctx.units.map((u) => u.id));
  const superseded = new Set(ctx.units.map((u) => u.supersedes).filter((s): s is string => s !== undefined));
  for (const baseUnit of baseline.units) {
    if (currentIds.has(baseUnit.id) || superseded.has(baseUnit.id)) continue;
    emit("operation-removed", {
      message: `${baseUnit.id} disappeared from the public surface without @supersedes`,
      file: baseUnit.file,
      line: baseUnit.line,
      unit: baseUnit.id,
    });
  }
}

export const ALL_RULES: readonly RuleId[] = RULE_IDS;

/**
 * The completeness gate of design 0005: with a baseline from this revision line,
 * a `mutant-survived` finding is a `fail` when its unit is new or its code changed (`codeHash`:
 * body, helpers and read constants), or
 * when the unit has more survivors (Survived plus NoCoverage) than in the baseline (the ratchet).
 * Otherwise it keeps its configured severity.
 */
function completenessGate(ctx: RuleContext): (unitId: string) => boolean {
  const baseline = ctx.baseline;
  if (baseline === undefined || ctx.baselineStale !== undefined) return () => false;
  const before = new Map(baseline.units.map((u) => [u.id, u] as const));
  const now = new Map(ctx.units.map((u) => [u.id, u] as const));
  const survivors = (u: Unit): number | undefined =>
    u.mutation === undefined ? undefined : u.mutation.survived + u.mutation.noCoverage;
  return (unitId) => {
    const unit = now.get(unitId);
    if (unit === undefined) return false;
    const base = before.get(unitId);
    if (base === undefined) return true;
    const changed = (base.codeHash ?? base.implHash) !== (unit.codeHash ?? unit.implHash);
    if (changed) return true;
    const was = survivors(base);
    const is = survivors(unit);
    return was !== undefined && is !== undefined && is > was;
  };
}
