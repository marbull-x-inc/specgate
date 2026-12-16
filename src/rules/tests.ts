import type { ModuleMock, TestBody } from "../extract/tests/index.ts";
import type { Unit } from "../ir/schema.ts";
import { fullTitle, outcomeOf, type TestResult } from "../tests-report/index.ts";

/**
 * Test completeness rules (design 0005, section 5; phase 6).
 *
 * @remarks
 * Tests are linked to units by call (`TestBody.calls`), not by title. The rules read what a test
 * body does and, with `tests.results`, what the runner reported; specgate runs no test.
 *
 * | Rule                      | Reports                                                                    |
 * | ------------------------- | -------------------------------------------------------------------------- |
 * | `unit-no-test`            | a function or method in a `pure` file that no test calls (`pure` set)      |
 * | `test-failed`             | a linked test that failed or did not run in `tests.results`                |
 * | `test-results-unreadable` | an input of `tests.results` that could not be read                         |
 * | `test-expected-from-impl` | a test compares against a constant or function of the called unit's module |
 * | `test-mocks-pure`         | a test mocks a `pure` module (`pure` set)                                  |
 * | `test-nondeterministic`   | a clock, random, timer or network read in a test                           |
 * | `test-no-assertion`       | a test with no `expect`, `assert` or `fc.assert`                           |
 * | `pbt-missing`             | a unit in `pbt.require` that no property-running test calls                |
 */
export type TestRuleId =
  | "unit-no-test"
  | "test-failed"
  | "test-results-unreadable"
  | "test-expected-from-impl"
  | "test-mocks-pure"
  | "test-nondeterministic"
  | "test-no-assertion"
  | "pbt-missing";

export interface TestRuleInput {
  cases: readonly TestBody[];
  mocks: readonly ModuleMock[];
  units: readonly Unit[];
  /** Keys of title-linked tests (`file:line`): linked even when they call no unit */
  titleLinked: ReadonlySet<string>;
  /**
   * Whether a path (relative to root) is a surface file of class `pure`. Absent when `pure` is
   * unset: `unit-no-test` and `test-mocks-pure` do not run.
   */
  pureFile?: (path: string) => boolean;
  /** Whether a path matches `pbt.require`; absent when it is empty. */
  pbtRequired?: (path: string) => boolean;
  /** `tests.results` as read; absent when unset */
  results?: { results: readonly TestResult[]; errors: ReadonlyArray<{ path: string; error: string }> };
}

export interface TestDraft {
  message: string;
  file: string;
  line?: number;
  unit?: string;
  test?: string;
}

const CALLABLE: ReadonlySet<Unit["kind"]> = new Set(["function", "method"]);

export function evaluateTestRules(input: TestRuleInput, emit: (rule: TestRuleId, draft: TestDraft) => void): void {
  const unitsById = new Map<string, Unit[]>();
  for (const u of input.units) unitsById.set(u.id, [...(unitsById.get(u.id) ?? []), u]);
  const titleOf = (t: TestBody): string => fullTitle(t.titles);
  const at = (t: TestBody): { file: string; line: number; test: string } => ({
    file: t.file,
    line: t.line,
    test: titleOf(t),
  });

  if (input.pureFile) {
    const called = new Set(input.cases.flatMap((t) => t.calls));
    for (const unit of input.units) {
      if (!CALLABLE.has(unit.kind) || called.has(unit.id) || !input.pureFile(unit.file)) continue;
      emit("unit-no-test", {
        message: `${unit.id} is in a pure file but no test calls it (directly, through a function of the test file or an each table)`,
        file: unit.file,
        line: unit.line,
        unit: unit.id,
      });
    }
    for (const mock of input.mocks) {
      if (mock.target === undefined || !input.pureFile(mock.target)) continue;
      emit("test-mocks-pure", {
        message: `${mock.file} mocks "${mock.specifier}" (${mock.target}), a pure module; call the real code and fake only the ports it receives`,
        file: mock.file,
        line: mock.line,
      });
    }
  }

  const results = input.results;
  if (results) {
    for (const e of results.errors)
      emit("test-results-unreadable", {
        message: `tests.results ${e.path}: ${e.error}; test-failed did not run`,
        file: e.path,
      });
    if (results.errors.length === 0)
      for (const t of input.cases) {
        const linked = t.calls.length > 0 || input.titleLinked.has(`${t.file}:${t.line}`);
        if (!linked) continue;
        const outcome = outcomeOf(results.results, t.file, t.titles);
        if (outcome !== "failed" && outcome !== "skipped") continue;
        const units = t.calls.length > 0 ? ` (calls ${t.calls.join(", ")})` : "";
        emit("test-failed", {
          message:
            outcome === "failed"
              ? `"${titleOf(t)}" failed in tests.results${units}`
              : `"${titleOf(t)}" was skipped in tests.results${units}; a test that does not run checks nothing`,
          ...at(t),
          ...(t.calls[0] !== undefined ? { unit: t.calls[0] } : {}),
        });
      }
  }

  if (input.pbtRequired) {
    const withProperty = new Set(input.cases.filter((t) => t.properties).flatMap((t) => t.calls));
    for (const unit of input.units) {
      if (!CALLABLE.has(unit.kind) || withProperty.has(unit.id) || !input.pbtRequired(unit.file)) continue;
      emit("pbt-missing", {
        message: `${unit.id} is in a pbt.require file but no test that calls it runs a property (fc.assert or fc.check)`,
        file: unit.file,
        line: unit.line,
        unit: unit.id,
      });
    }
  }

  for (const t of input.cases) {
    if (!t.hasBody || t.status === "todo") continue;
    if (!t.asserts)
      emit("test-no-assertion", {
        message: `"${titleOf(t)}" calls no expect, assert or fc.assert; it passes whatever the code does`,
        ...at(t),
      });
    const seen = new Set<string>();
    for (const n of t.nondeterministic) {
      if (seen.has(n.expression)) continue;
      seen.add(n.expression);
      emit("test-nondeterministic", {
        message: `"${titleOf(t)}" uses ${n.expression}; inject a clock, random source, scheduler or port fake instead`,
        file: t.file,
        line: n.line,
        test: titleOf(t),
      });
    }
    for (const id of t.calls) {
      // Overloads share an id and a module; one is enough.
      const unit = unitsById.get(id)?.[0];
      if (unit)
        for (const e of t.expected) {
          if (e.from !== unit.file || e.name === unit.operation || e.name === unit.target) continue;
          emit("test-expected-from-impl", {
            message: `"${titleOf(t)}" compares ${unit.id} against ${e.name} from the unit's own module, so the expected value changes with the implementation; write it as a literal`,
            file: t.file,
            line: e.line,
            unit: unit.id,
            test: titleOf(t),
          });
        }
    }
  }
}
