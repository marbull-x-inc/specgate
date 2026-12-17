import type { TestCase, Unit } from "../ir/schema.ts";
import { fullTitle } from "../tests-report/index.ts";

/**
 * Rules on the values a unit commits to (`Unit.decisions`).
 *
 * @remarks
 * Whether a test pins a value is measured by value mutants (`specgate mutants`), not guessed from
 * the test's text. What stays static is the one case a mutant cannot show: a test that takes its
 * cases from the very collection the unit checks membership in passes whatever the collection
 * holds, so removing an element survives without the test being wrong in any visible way.
 */
export interface DecisionRuleInput {
  units: readonly Unit[];
  /** The running tests linked to a unit, its callers' included */
  linkedTests: (unitId: string) => readonly TestCase[];
  truncatedCollections: ReadonlyArray<{ name: string; file: string; size: number }>;
  collectionLimit: number;
}

export type DecisionRuleId = "test-tautology" | "decision-collection-truncated";

export interface DecisionDraft {
  message: string;
  file?: string;
  line?: number;
  unit?: string;
  test?: string;
}

/** Tests that do not run cannot pin anything. */
function runs(t: TestCase): boolean {
  return t.status !== "todo" && t.status !== "skip";
}

const RESOLVED_MODULE = /\.(?:m|c)?tsx?$/;

/**
 * The running tests linked to a unit: those that call it, plus those of every surface unit that
 * reaches it through calls (transitively). A test of `ms("1d")` exercises the `parse` it
 * delegates to.
 */
export function linkedTestsIndex(
  tests: readonly TestCase[],
  callersOf: ReadonlyMap<string, readonly string[]>,
): (unitId: string) => TestCase[] {
  const testsByUnit = new Map<string, TestCase[]>();
  for (const t of tests) {
    if (!runs(t)) continue;
    for (const id of t.calls) testsByUnit.set(id, [...(testsByUnit.get(id) ?? []), t]);
  }
  const cache = new Map<string, TestCase[]>();
  return (id) => {
    const cached = cache.get(id);
    if (cached) return cached;
    const seen = new Set<string>();
    const queue = [id];
    const out = new Set<TestCase>();
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined || seen.has(cur)) continue;
      seen.add(cur);
      for (const t of testsByUnit.get(cur) ?? []) out.add(t);
      queue.push(...(callersOf.get(cur) ?? []));
    }
    const list = [...out];
    cache.set(id, list);
    return list;
  };
}

export function evaluateDecisionRules(
  input: DecisionRuleInput,
  emit: (rule: DecisionRuleId, draft: DecisionDraft) => void,
): void {
  // test-tautology: a test of the unit (or of a caller) that derives its cases from the very
  // collection the unit checks membership in. A test linked elsewhere that walks the collection
  // checks a property of the list itself ("every element exists in the route table") and is fine.
  const reported = new Set<string>();
  for (const unit of input.units) {
    const files = new Map<string, Set<string>>();
    for (const d of unit.decisions) {
      if (d.kind !== "member") continue;
      for (const name of d.names) {
        const set = files.get(name) ?? new Set<string>();
        if (d.collection?.name === name) set.add(d.collection.file);
        files.set(name, set);
      }
    }
    if (files.size === 0) continue;
    for (const t of input.linkedTests(unit.id)) {
      for (const iterated of t.iterates) {
        const declared = files.get(iterated.name);
        if (!declared) continue;
        // A resolved module must be the one declaring the collection; an aliased specifier is matched by name.
        if (RESOLVED_MODULE.test(iterated.from) && declared.size > 0 && !declared.has(iterated.from)) continue;
        const key = `${t.file}:${t.line}|${iterated.name}`;
        if (reported.has(key)) continue;
        reported.add(key);
        emit("test-tautology", {
          message: `${fullTitle(t.titles)} takes its cases from ${iterated.name} itself; it passes whatever ${iterated.name} holds, so removing an element cannot fail it. List the elements it should hold as literals`,
          file: t.file,
          line: t.line,
          test: fullTitle(t.titles),
          unit: unit.id,
        });
      }
    }
  }

  for (const c of input.truncatedCollections)
    emit("decision-collection-truncated", {
      message: `${c.name} holds ${c.size} elements; only the first ${input.collectionLimit} are recorded as member decisions, so value mutants change only those (decisions.collectionLimit)`,
      file: c.file,
    });
}
