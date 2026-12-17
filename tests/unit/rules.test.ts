import { describe, expect, test } from "bun:test";
import { defineConfig } from "../../src/config/schema.ts";
import type { TestBody } from "../../src/extract/tests/index.ts";
import type { Report, Unit } from "../../src/ir/schema.ts";
import { evaluateRules, type RuleContext } from "../../src/rules/index.ts";

function unit(id: string, implHash = "impl-a", extra: Partial<Unit> = {}): Unit {
  return {
    id,
    kind: "function",
    operation: id,
    file: "src/a.ts",
    fileClass: "pure",
    line: 1,
    endLine: 9,
    referencedBy: ["src/b.ts"],
    summary: "",
    params: [],
    returns: "void",
    injectedPorts: [],
    portCalls: [],
    operationCalls: [],
    decisions: [],
    implHash,
    hasDoc: true,
    ...extra,
  };
}

function testCase(calls: string[], line = 5): TestBody {
  return {
    file: "tests/a.test.ts",
    line,
    titles: [`calls ${calls.join(", ")}`],
    status: "test",
    bodyHash: "b",
    calls,
    asserts: true,
    properties: false,
    iterates: [],
    requirementIds: [],
    hasBody: true,
    nondeterministic: [],
    expected: [],
  };
}

function report(units: Unit[]): Report {
  return {
    version: "2",
    tool: { name: "specgate", version: "0" },
    generatedAt: "",
    root: "/",
    mode: "advisory",
    units,
    ports: [],
    tests: [],
    findings: [],
    summary: { units: 0, unitsWithoutTest: 0, tests: 0, testsWithoutUnit: 0, findings: { fail: 0, warn: 0, info: 0 } },
    files: [],
  };
}

/** A context with every extraction empty; `pureFile` says whether src/a.ts is pure. */
function context(args: Partial<RuleContext> & { pure?: boolean } = {}): RuleContext {
  const { pure = false, ...rest } = args;
  return {
    config: defineConfig({}),
    units: [],
    tests: [],
    docMessages: [],
    baseline: undefined,
    structure: { files: [], imports: [], allow: {} },
    testBodies: { mocks: [], pureFile: () => pure },
    contract: { units: [], types: [], portMethods: [], ioFiles: [] },
    exceptions: [],
    sideEffects: [],
    purity: { violations: [], pureFiles: new Set() },
    ...rest,
  };
}

function rulesOf(args: Partial<RuleContext> & { pure?: boolean } = {}): string[] {
  return evaluateRules(context(args)).map((f) => `${f.severity}:${f.rule}`);
}

describe("evaluateRules", () => {
  test("severity is configuration; off removes the finding, advisory mode does not change it", () => {
    const docMessages = [{ file: "src/a.ts", line: 2, text: "tsdoc-unknown-tag: @foo" }];
    const units = [unit("a"), unit("b")];
    const tests = [testCase(["b"])];
    expect(rulesOf({ units, tests, docMessages, pure: true })).toEqual(["fail:unit-no-test", "warn:tsdoc-syntax"]);
    const cfg = defineConfig({ mode: "advisory", rules: { "unit-no-test": "off", "tsdoc-syntax": "fail" } });
    expect(rulesOf({ config: cfg, units, tests, docMessages, pure: true })).toEqual(["fail:tsdoc-syntax"]);
  });

  test("an operation that disappears fails unless another unit @supersedes it", () => {
    const base = report([unit("old")]);
    expect(rulesOf({ units: [], baseline: base })).toContain("fail:operation-removed");
    expect(
      rulesOf({ units: [unit("new", "i", { supersedes: "old" })], tests: [testCase(["new"])], baseline: base }),
    ).not.toContain("fail:operation-removed");
  });

  test("surface-empty: no file matched, or files matched but no unit was extracted", () => {
    const none = evaluateRules(context({ surfaceFileCount: 0 })).filter((f) => f.rule === "surface-empty");
    expect(none.map((f) => f.message)).toEqual(["surface.include / exclude matched no file"]);
    const some = evaluateRules(context({ surfaceFileCount: 3 })).filter((f) => f.rule === "surface-empty");
    expect(some[0]?.message).toStartWith("3 surface file(s) matched but no unit was extracted");
    expect(rulesOf({ surfaceFileCount: 1, units: [unit("a")] })).not.toContain("warn:surface-empty");
    expect(rulesOf({})).not.toContain("warn:surface-empty");
  });

  test("baseline-stale: a baseline from another revision lowers change detection one step", () => {
    const base = report([unit("old")]);
    expect(rulesOf({ baseline: base, baselineStale: { baseline: "aaa", current: "bbb" } })).toEqual([
      "warn:operation-removed",
      "info:baseline-stale",
    ]);
  });
});
