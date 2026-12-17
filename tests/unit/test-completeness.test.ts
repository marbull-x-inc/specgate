import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import type { Finding } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

/** Design 0005, phase 6: call linking, test results and test anti-patterns. */
function project(files: Record<string, string>): string {
  const dir = workDir("completeness");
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
    tests: { include: ["tests/**/*.test.ts"], ...overrides.tests },
    ...(overrides.pure ? { pure: overrides.pure } : {}),
    ...(overrides.files ? { files: overrides.files } : {}),
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

const PHASE6 = new Set([
  "unit-no-test",
  "test-failed",
  "test-results-unreadable",
  "test-expected-from-impl",
  "test-mocks-pure",
  "test-nondeterministic",
  "test-no-assertion",
]);

/** The phase 6 findings except unit-no-test, for fixtures that leave some units untested on purpose. */
function testFindings(report: { findings: Finding[] }): string[] {
  return findings(report).filter((f) => !f.startsWith("unit-no-test "));
}

function findings(report: { findings: Finding[] }, rule?: string): string[] {
  return report.findings
    .filter((f) => (rule === undefined ? PHASE6.has(f.rule) : f.rule === rule))
    .map((f) => `${f.rule} ${f.file}:${f.line ?? ""}${f.unit ? ` ${f.unit}` : ""}`)
    .sort();
}

const MATH = `export const LIMIT = 10;
export function clamp(n: number): number {
  return Math.min(n, LIMIT);
}
export function double(n: number): number {
  return n * 2;
}
export function triple(n: number): number {
  return n * 3;
}
export function unused(n: number): number {
  return n - 1;
}
export class Counter {
  next(n: number): number {
    return n + 1;
  }
}
export const half = (n: number): number => n / 2;
`;

describe("call linking", () => {
  test("direct calls, test-file functions, each tables and methods link; titles do not", async () => {
    const dir = project({
      "src/math.ts": MATH,
      "tests/math.test.ts": `import { describe, expect, test } from "bun:test";
import { Counter, clamp, double, half, triple } from "../src/math.ts";

const viaHelper = (n: number) => triple(n);
function check(n: number) {
  expect(viaHelper(n)).toBe(n * 3);
}

describe("math", () => {
  test("clamps", () => {
    expect(clamp(20)).toBe(10);
  });
  test("helper", () => {
    check(2);
  });
  test.each([[double, 4]])("table %#", (fn, expected) => {
    expect(fn(2)).toBe(expected);
  });
  test("method", () => {
    expect(new Counter().next(1)).toBe(2);
  });
  test("arrow const", () => {
    expect(half(4)).toBe(2);
  });
  test("unused.ok.title names a unit but does not call it", () => {
    expect(1).toBe(1);
  });
});
`,
    });
    const report = await reportOf(dir, { pure: { allow: {} } });
    const testsOf = (id: string) => report.units.find((u) => u.id === id)?.tests;
    expect(testsOf("clamp")).toEqual(["tests/math.test.ts:10"]);
    expect(testsOf("triple")).toEqual(["tests/math.test.ts:13"]);
    expect(testsOf("double")).toEqual(["tests/math.test.ts:16"]);
    expect(testsOf("Counter#next")).toEqual(["tests/math.test.ts:19"]);
    expect(testsOf("half")).toEqual(["tests/math.test.ts:22"]);
    expect(testsOf("unused")).toBeUndefined();
    expect(findings(report, "unit-no-test")).toEqual(["unit-no-test src/math.ts:11 unused"]);
  });

  test("unit-no-test reports only pure files", async () => {
    const dir = project({
      "src/math.ts": MATH,
      "src/infra/clock.ts": "export function now(): number {\n  return 0;\n}\n",
      "tests/math.test.ts": `import { expect, test } from "bun:test";
import { clamp } from "../src/math.ts";
test("clamps", () => {
  expect(clamp(20)).toBe(10);
});
`,
    });
    const allPure = findings(await reportOf(dir), "unit-no-test");
    expect(allPure).toContain("unit-no-test src/infra/clock.ts:1 now");
    const withPure = await reportOf(dir, { pure: { allow: {} }, files: { io: ["src/infra/**"] } });
    const reported = findings(withPure, "unit-no-test");
    expect(reported).toContain("unit-no-test src/math.ts:11 unused");
    expect(reported.some((f) => f.includes("src/infra/clock.ts"))).toBe(false);
    expect(reported.some((f) => f.includes(" clamp"))).toBe(false);
  });
});

describe("test anti-patterns", () => {
  test("test-no-assertion: none in the body or a test-file function it calls", async () => {
    const dir = project({
      "src/math.ts": MATH,
      "tests/math.test.ts": `import { expect, test } from "bun:test";
import fc from "fast-check";
import assert from "node:assert";
import { clamp } from "../src/math.ts";
function verify() {
  expect(clamp(1)).toBe(1);
}
test("no assertion", () => {
  clamp(1);
});
test("through a helper", () => {
  verify();
});
test("property", () => {
  fc.assert(fc.property(fc.integer(), (n) => clamp(n) <= 10));
});
test("node assert", () => {
  assert.equal(clamp(1), 1);
});
test.todo("later");
`,
    });
    expect(findings(await reportOf(dir), "test-no-assertion")).toEqual(["test-no-assertion tests/math.test.ts:8"]);
  });

  test("test-nondeterministic: clock, random, timers and fetch; fakes are fine", async () => {
    const dir = project({
      "src/math.ts": MATH,
      "tests/real.test.ts": `import { expect, test } from "bun:test";
test("sources", async () => {
  const t = Date.now();
  const d = new Date();
  const fixed = new Date(0);
  const r = Math.random();
  const id = crypto.randomUUID();
  await new Promise((resolve) => setTimeout(resolve, 1));
  await fetch("https://example.test");
  expect([t, d, fixed, r, id]).toHaveLength(5);
});
`,
      "tests/fake.test.ts": `import { expect, test, vi } from "vitest";
vi.useFakeTimers();
test("fake clock", async () => {
  const fetch = async (_url: string) => "ok";
  const t = Date.now();
  setTimeout(() => {}, 1);
  expect(await fetch("x")).toBe("ok");
  expect(t).toBe(0);
});
`,
    });
    expect(findings(await reportOf(dir), "test-nondeterministic")).toEqual([
      "test-nondeterministic tests/real.test.ts:3",
      "test-nondeterministic tests/real.test.ts:4",
      "test-nondeterministic tests/real.test.ts:6",
      "test-nondeterministic tests/real.test.ts:7",
      "test-nondeterministic tests/real.test.ts:8",
      "test-nondeterministic tests/real.test.ts:9",
    ]);
  });

  test("test-expected-from-impl: a constant or function of the called unit's module in the expected value", async () => {
    const dir = project({
      "src/math.ts": MATH,
      "src/other.ts": "export const TEN = 10;\n",
      "tests/math.test.ts": `import { expect, test } from "bun:test";
import * as m from "../src/math.ts";
import { clamp, double, LIMIT } from "../src/math.ts";
import { TEN } from "../src/other.ts";
test("constant", () => {
  expect(clamp(20)).toBe(LIMIT);
});
test("through a local", () => {
  const expected = double(LIMIT) / 2;
  expect(clamp(20)).toEqual(expected);
});
test("namespace", () => {
  expect(m.clamp(20)).not.toBe(m.LIMIT + 1);
});
test("as input only", () => {
  expect(clamp(LIMIT + 5)).toBe(10);
});
test("another module", () => {
  expect(clamp(20)).toBe(TEN);
});
test("the unit itself", () => {
  expect(clamp(20)).toBe(clamp(30));
});
`,
    });
    expect(findings(await reportOf(dir), "test-expected-from-impl")).toEqual([
      "test-expected-from-impl tests/math.test.ts:13 clamp",
      "test-expected-from-impl tests/math.test.ts:6 clamp",
      "test-expected-from-impl tests/math.test.ts:9 clamp",
      "test-expected-from-impl tests/math.test.ts:9 clamp",
      // `double` builds the expected value, so the test calls it too; LIMIT is of its module.
      "test-expected-from-impl tests/math.test.ts:9 double",
    ]);
  });

  test("test-mocks-pure: a mock of a pure module; io modules and packages are fine", async () => {
    const dir = project({
      "src/math.ts": MATH,
      "src/infra/db.ts": "export function load(): number {\n  return 1;\n}\n",
      "tests/math.test.ts": `import { expect, test, vi } from "vitest";
import { clamp } from "../src/math.ts";
vi.mock("../src/math.ts", () => ({ clamp: () => 1 }));
vi.mock("../src/infra/db.ts");
vi.mock("node:fs");
jest.mock(import("../src/math.ts"));
test("x", () => {
  expect(clamp(1)).toBe(1);
});
`,
    });
    const config = { pure: { allow: {} }, files: { io: ["src/infra/**"] } };
    expect(findings(await reportOf(dir, config), "test-mocks-pure")).toEqual([
      "test-mocks-pure tests/math.test.ts:3",
      "test-mocks-pure tests/math.test.ts:6",
    ]);
    // Without files.io every surface file is pure, the infra module included.
    expect(findings(await reportOf(dir), "test-mocks-pure")).toEqual([
      "test-mocks-pure tests/math.test.ts:3",
      "test-mocks-pure tests/math.test.ts:4",
      "test-mocks-pure tests/math.test.ts:6",
    ]);
  });
});

describe("test results", () => {
  const TESTS = `import { describe, expect, test } from "bun:test";
import { clamp, double } from "../src/math.ts";
describe("math", () => {
  test("passes", () => {
    expect(clamp(1)).toBe(1);
  });
  test("fails", () => {
    expect(clamp(20)).toBe(20);
  });
  test.skip("skipped", () => {
    expect(double(1)).toBe(2);
  });
  test.each([[1, 2], [2, 4]])("double %i is %i", (n, d) => {
    expect(double(n)).toBe(d);
  });
  test("calls nothing", () => {
    expect(1).toBe(1);
  });
});
`;
  const JUNIT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test">
  <testsuite name="tests/math.test.ts" file="tests/math.test.ts">
    <testsuite name="math" file="tests/math.test.ts">
      <testcase name="passes" file="tests/math.test.ts"/>
      <testcase name="fails" file="tests/math.test.ts"><failure message="x"/></testcase>
      <testcase name="skipped" file="tests/math.test.ts"><skipped/></testcase>
      <testcase name="double 1 is 2" file="tests/math.test.ts"/>
      <testcase name="double 2 is 4" file="tests/math.test.ts"><failure message="x"/></testcase>
      <testcase name="calls nothing" file="tests/math.test.ts"><failure message="x"/></testcase>
    </testsuite>
  </testsuite>
</testsuites>
`;

  test("test-failed: a linked test that failed or was skipped; an unlinked one is not reported", async () => {
    const dir = project({ "src/math.ts": MATH, "tests/math.test.ts": TESTS, "reports/junit.xml": JUNIT });
    expect(testFindings(await reportOf(dir, { tests: { results: "reports/junit.xml" } }))).toEqual(
      [
        "test-failed tests/math.test.ts:13 double",
        "test-failed tests/math.test.ts:7 clamp",
        "test-failed tests/math.test.ts:10 double",
      ].sort(),
    );
  });

  test("test-results-unreadable: one finding per bad input; test-failed does not run, the rest does", async () => {
    const dir = project({
      "src/math.ts": MATH,
      "tests/math.test.ts": `${TESTS}test("no assertion", () => {});\n`,
      "reports/junit.xml": JUNIT,
      "reports/broken.json": "{",
    });
    const report = await reportOf(dir, { tests: { results: ["reports/junit.xml", "reports/broken.json"] } });
    expect(testFindings(report)).toEqual([
      "test-no-assertion tests/math.test.ts:20",
      "test-results-unreadable reports/broken.json:",
    ]);
    expect(report.findings.find((f) => f.rule === "test-results-unreadable")?.message).toContain(
      "test-failed did not run",
    );
  });

  test("without tests.results there is no test-failed", async () => {
    const dir = project({ "src/math.ts": MATH, "tests/math.test.ts": TESTS });
    expect(findings(await reportOf(dir), "test-failed")).toEqual([]);
  });
});
