import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ChangedLines, renderScope, scopeOf } from "../../src/commands/scope.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import type { MutationCounts, Report, Unit } from "../../src/ir/schema.ts";
import { countMutants, type MappedMutant, mapMutants, mutationScore } from "../../src/mutation/report.ts";
import { renderStepSummary } from "../../src/report/index.ts";
import { evaluateRules, type RuleContext } from "../../src/rules/index.ts";
import { workDir } from "../helpers/paths.ts";

/** Design 0005, phase 7: the completeness gate, pbt-missing, mutation-design-leak and scope. */

function unit(id: string, implHash: string, extra: Partial<Unit> = {}): Unit {
  return {
    id,
    kind: "function",
    operation: id,
    file: "src/a.ts",
    fileClass: "pure",
    line: 1,
    endLine: 9,
    referencedBy: [],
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

function counts(survived: number): MutationCounts {
  return { killed: 1, survived, noCoverage: 0, ignored: 0 };
}

function survivor(u: Unit, status = "Survived", file = u.file): MappedMutant {
  return {
    mutant: {
      id: `${u.id}-${status}`,
      mutator: "ConditionalExpression",
      status,
      file,
      line: u.line + 1,
      endLine: u.line + 1,
    },
    outcome: status === "Survived" ? "survived" : "ignored",
    units: [{ unit: u, place: "body" }],
  };
}

function baselineOf(units: Unit[]): Report {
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

/** A rule context with every extraction empty. */
function context(args: Partial<RuleContext> & { pureFile?: (path: string) => boolean }): RuleContext {
  const { pureFile = () => true, ...rest } = args;
  return {
    config: defineConfig({}),
    units: [],
    tests: [],
    docMessages: [],
    baseline: undefined,
    structure: { files: [], imports: [], allow: {} },
    testBodies: { mocks: [], pureFile },
    contract: { units: [], types: [], portMethods: [], ioFiles: [] },
    exceptions: [],
    sideEffects: [],
    purity: { violations: [], pureFiles: new Set() },
    ...rest,
  };
}

function gate(input: { units: Unit[]; mapped: MappedMutant[]; baseline?: Report; stale?: boolean }) {
  return evaluateRules(
    context({
      units: input.units,
      baseline: input.baseline,
      ...(input.stale ? { baselineStale: { baseline: "aaa", current: "bbb" } } : {}),
      mutation: { path: "reports/mutation.json", result: { mapped: input.mapped } },
    }),
  )
    .filter((f) => f.rule === "mutant-survived" || f.rule === "mutation-design-leak")
    .map((f) => `${f.severity}:${f.rule}:${f.unit ?? ""}`)
    .sort();
}

describe("completeness gate", () => {
  const changed = unit("changed", "impl-new", { mutation: counts(1) });
  const added = unit("added", "impl-x", { mutation: counts(1), line: 20, endLine: 29 });
  const same = unit("same", "impl-same", { mutation: counts(1), line: 40, endLine: 49 });
  const worse = unit("worse", "impl-worse", { mutation: counts(2), line: 60, endLine: 69 });
  const baseline = baselineOf([
    unit("changed", "impl-old", { mutation: counts(1) }),
    unit("same", "impl-same", { mutation: counts(1), line: 40, endLine: 49 }),
    unit("worse", "impl-worse", { mutation: counts(1), line: 60, endLine: 69 }),
  ]);
  const mapped = [changed, added, same, worse].map((u) => survivor(u));

  test("a changed or added unit fails on any survivor; another fails only past its baseline count", () => {
    expect(gate({ units: [changed, added, same, worse], mapped, baseline })).toEqual([
      "fail:mutant-survived:added",
      "fail:mutant-survived:changed",
      "fail:mutant-survived:worse",
      "warn:mutant-survived:same",
    ]);
  });

  test("without a baseline, or with a stale baseline, survivors keep their configured severity", () => {
    const all = [
      "warn:mutant-survived:added",
      "warn:mutant-survived:changed",
      "warn:mutant-survived:same",
      "warn:mutant-survived:worse",
    ];
    expect(gate({ units: [changed, added, same, worse], mapped })).toEqual(all);
    expect(gate({ units: [changed, added, same, worse], mapped, baseline, stale: true })).toEqual(all);
  });

  test("an accepted survivor is not a fail", () => {
    const accepted = unit("changed", "impl-new", {
      mutation: counts(1),
      accepts: [{ rule: "mutant-survived", target: "*", reason: "equivalent mutant", line: 1 }],
    });
    expect(gate({ units: [accepted], mapped: [survivor(accepted)], baseline })).not.toContain(
      "fail:mutant-survived:changed",
    );
  });

  test("mutation-design-leak: RuntimeError in a pure file; Timeout, io files and other statuses are fine", () => {
    const u = unit("loop", "h");
    const io = unit("fetcher", "h", { file: "src/infra/http.ts" });
    const config = defineConfig({ files: { io: ["src/infra/**"] } });
    const run = (m: MappedMutant[]) =>
      evaluateRules(
        context({
          config,
          units: [u, io],
          mutation: { path: "m.json", result: { mapped: m } },
          pureFile: (p) => !p.startsWith("src/infra/"),
        }),
      ).filter((f) => f.rule === "mutation-design-leak");
    const found = run([
      survivor(u, "Timeout"),
      survivor(u, "RuntimeError"),
      survivor(u, "CompileError"),
      survivor(io, "Timeout"),
      survivor(io, "RuntimeError"),
    ]);
    expect(found.map((f) => `${f.unit}:${f.mutant?.status}`)).toEqual(["loop:RuntimeError"]);
    // Benchmark 0004 (Q2): the RuntimeErrors came from floating promises, so the message names that
    // first and does not claim a gap in the anti-pattern rules.
    expect(found[0]?.message).toContain("no-floating-promises");
    expect(found[0]?.message).not.toContain("points at");
  });

  test("a Timeout mutant in a pure file is not reported and counts as killed", () => {
    const u = unit("loop", "h");
    const timeout = {
      id: "t",
      mutator: "ConditionalExpression",
      status: "Timeout",
      file: u.file,
      line: u.line + 1,
      endLine: u.line + 1,
    };
    const mapped = mapMutants([u], [timeout], defineConfig({}).mutation.detected);
    expect(mapped.map((m) => m.outcome)).toEqual(["killed"]);
    const c = countMutants(mapped).get(u);
    expect(c).toEqual({ killed: 1, survived: 0, noCoverage: 0, ignored: 0 });
    expect(c ? mutationScore(c) : undefined).toBe(100);
    const rules = evaluateRules(context({ units: [u], mutation: { path: "m.json", result: { mapped } } })).map(
      (f) => f.rule,
    );
    expect(rules).not.toContain("mutation-design-leak");
    expect(rules).not.toContain("mutant-survived");
  });
});

function project(files: Record<string, string>): string {
  const dir = workDir("phase7");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts", "tests/**/*.ts"],
    }),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

async function reportOf(dir: string, overrides: ConfigInput = {}) {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

describe("pbt-missing", () => {
  test("a unit in pbt.require needs a linked test that runs fc.assert or fc.check, directly or through a helper", async () => {
    const dir = project({
      "src/core/math.ts": `export function add(a: number, b: number): number {
  return a + b;
}
export function sub(a: number, b: number): number {
  return a - b;
}
export function mul(a: number, b: number): number {
  return a * b;
}
`,
      "src/other.ts": `export function free(n: number): number {
  return n;
}
`,
      "tests/math.test.ts": `import { expect, test } from "bun:test";
import fc from "fast-check";
import { add, mul, sub } from "../src/core/math.ts";
import { free } from "../src/other.ts";
const commutes = () => fc.assert(fc.property(fc.integer(), fc.integer(), (a, b) => mul(a, b) === mul(b, a)));
test("add commutes", () => {
  fc.assert(fc.property(fc.integer(), fc.integer(), (a, b) => add(a, b) === add(b, a)));
});
test("mul through a helper", () => {
  commutes();
});
test("sub by example", () => {
  expect(sub(3, 1)).toBe(2);
  expect(free(1)).toBe(1);
});
`,
    });
    const report = await reportOf(dir, { pbt: { require: ["src/core/**"] } });
    expect(report.findings.filter((f) => f.rule === "pbt-missing").map((f) => f.unit)).toEqual(["sub"]);
    const property = Object.fromEntries(report.units.map((u) => [u.id, u.property]));
    expect(property).toEqual({ add: true, sub: false, mul: true, free: false });
    const none = await reportOf(dir);
    expect(none.findings.filter((f) => f.rule === "pbt-missing")).toEqual([]);
  });
});

describe("scope", () => {
  const a = unit("a", "h", { file: "src/a.ts", line: 1, endLine: 5, helperRanges: [{ line: 20, endLine: 25 }] });
  const b = unit("b", "h", { file: "src/a.ts", line: 6, endLine: 9 });
  const c = unit("c", "h", {
    file: "src/c.ts",
    line: 1,
    endLine: 3,
    constantRanges: [{ name: "TABLE", file: "src/table.ts", line: 1, endLine: 4 }],
  });
  const k = unit("K", "h", { kind: "port", file: "src/k.ts", line: 1, endLine: 30 });

  test("a unit is in scope when one of its lines, its helpers or the constants it reads changed", () => {
    const changed: ChangedLines = new Map<string, Set<number> | "all">([
      ["src/a.ts", new Set([22])],
      ["src/table.ts", new Set([2])],
      ["src/k.ts", "all"],
    ]);
    const scope = scopeOf([a, b, c, k], changed, [
      {
        id: "value-1",
        unit: "a",
        file: "src/a.ts",
        line: 2,
        column: 1,
        endLine: 2,
        endColumn: 2,
        start: 0,
        end: 1,
        kind: "number",
        original: "1",
        replacement: "2",
        description: "",
      },
      {
        id: "value-2",
        unit: "b",
        file: "src/a.ts",
        line: 7,
        column: 1,
        endLine: 7,
        endColumn: 2,
        start: 0,
        end: 1,
        kind: "number",
        original: "1",
        replacement: "2",
        description: "",
      },
    ]);
    expect(scope.units.map((u) => u.id)).toEqual(["a", "c"]);
    expect(scope.ranges).toEqual(["src/a.ts:1-5", "src/a.ts:20-25", "src/c.ts:1-3", "src/table.ts:1-4"]);
    expect(scope.valueMutants).toEqual(["value-1"]);
    expect(renderScope(scope, "origin/main")).toContain("stryker: --mutate src/a.ts:1-5,src/a.ts:20-25");
  });

  test("adjacent and overlapping ranges merge; nothing changed says so", () => {
    const changed: ChangedLines = new Map([["src/a.ts", "all"]]);
    expect(scopeOf([a, b], changed).ranges).toEqual(["src/a.ts:1-9", "src/a.ts:20-25"]);
    expect(renderScope(scopeOf([a, b], new Map()), "HEAD")).toBe("scope: no function or method changed since HEAD\n");
  });
});

describe("Step Summary: completeness by unit", () => {
  test("tests and outcomes, mutants with accepted, property and side effects; absent without a function or method", () => {
    const a = unit("place", "h", {
      tests: ["tests/a.test.ts:3", "tests/a.test.ts:9"],
      testOutcomes: { passed: 1, failed: 1, skipped: 0, missing: 0 },
      mutation: { killed: 4, survived: 1, noCoverage: 1, ignored: 0 },
      property: true,
      sideEffects: ["orders", "deps.mail"],
    });
    const b = unit("pure", "h", { sideEffects: [] });
    const report = baselineOf([a, b]);
    report.findings = [{ rule: "mutant-survived", severity: "info", message: "m", unit: "place", accepted: true }];
    const summary = renderStepSummary(report);
    expect(summary).toContain("| `place` | 1/2 passed, 1 failed | 4 / 2 / 1 | yes | `orders`, `deps.mail` |");
    expect(summary).toContain("| `pure` | — | — | — | none |");
    expect(renderStepSummary(baselineOf([unit("plain", "h", { tests: ["t:1"], property: false })]))).toContain(
      "| `plain` | 1 | no | — |",
    );
    expect(renderStepSummary(baselineOf([unit("Port", "h", { kind: "port" })]))).not.toContain("Completeness by unit");
  });
});
