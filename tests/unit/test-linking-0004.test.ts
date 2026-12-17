import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { defineConfig } from "../../src/config/schema.ts";
import type { Finding } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

/** Benchmark 0004, issue candidates 1, 3, 8, 9, 10, 11 and 13: test linking and assertion detection. */
function project(files: Record<string, string>, compilerOptions: Record<string, unknown> = {}): string {
  const dir = workDir("linking-0004");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        target: "ES2022",
        types: [],
        ...compilerOptions,
      },
      include: ["src/**/*", "tests/**/*"],
    }),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

async function reportOf(dir: string) {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts", "src/**/*.tsx"], exclude: ["src/testing/**"], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"] },
    pure: { allow: {} },
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

function findings(report: { findings: Finding[] }, rule: string): string[] {
  return report.findings
    .filter((f) => f.rule === rule)
    .map((f) => `${f.file}:${f.line ?? ""}${f.unit ? ` ${f.unit}` : ""}`)
    .sort();
}

function testsOf(report: { units: Array<{ id: string; tests?: string[] }> }, id: string): string[] | undefined {
  return report.units.find((u) => u.id === id)?.tests;
}

describe("test-no-assertion (#1)", () => {
  test("an assertion helper imported from another file counts, through the helpers it calls", async () => {
    const dir = project({
      "src/math.ts": "export function inc(n: number): number {\n  return n + 1;\n}\n",
      "src/testing/expect-issue.ts": `import { expect } from "bun:test";
export function expectSame(a: number, b: number): void {
  expect(a).toBe(b);
}
export function expectAll(pairs: Array<[number, number]>): void {
  for (const [a, b] of pairs) expectSame(a, b);
}
export function noCheck(n: number): number {
  return n;
}
`,
      "tests/math.test.ts": `import { test } from "bun:test";
import { inc } from "../src/math.ts";
import { expectAll, expectSame, noCheck } from "../src/testing/expect-issue.ts";
test("direct helper", () => {
  expectSame(inc(1), 2);
});
test("helper through a helper", () => {
  expectAll([[inc(1), 2]]);
});
test("helper without assertion", () => {
  noCheck(inc(1));
});
`,
    });
    expect(findings(await reportOf(dir), "test-no-assertion")).toEqual(["tests/math.test.ts:10"]);
  });

  test("a unit's own assert (an invariant) is not the test's assertion", async () => {
    const dir = project({
      "src/math.ts": `import assert from "node:assert";
export function half(n: number): number {
  assert(n % 2 === 0);
  return n / 2;
}
`,
      "tests/math.test.ts": `import { test } from "bun:test";
import { half } from "../src/math.ts";
test("calls only", () => {
  half(2);
});
`,
    });
    expect(findings(await reportOf(dir), "test-no-assertion")).toEqual(["tests/math.test.ts:3"]);
  });

  test("a Testing Library getBy*/findBy* query asserts (it throws on no match); queryBy* does not", async () => {
    const dir = project(
      {
        "src/label.tsx": "export function Label(props: { text: string }): unknown {\n  return props.text;\n}\n",
        "tests/testing-library.d.ts": `declare module "@testing-library/react" {
  interface Queries {
    getByText(text: string): unknown;
    getAllByText(text: string): unknown[];
    queryByText(text: string): unknown;
    findByRole(role: string): Promise<unknown>;
  }
  export const screen: Queries;
  export function render(ui: unknown): Queries;
  export function within(element: unknown): Queries;
}
`,
        "tests/label.test.tsx": `import { test } from "bun:test";
import { render, screen, within } from "@testing-library/react";
import { Label } from "../src/label.tsx";
function getByText(_text: string): void {}
test("getByText on screen", () => {
  render(<Label text="a" />);
  screen.getByText("a");
});
test("getAllByText on within() of a render() result", () => {
  const { getByText: get } = render(<Label text="a" />);
  within(get("a")).getAllByText("a");
});
test("await findByRole", async () => {
  render(<Label text="a" />);
  await screen.findByRole("note");
});
test("queryByText only", () => {
  render(<Label text="a" />);
  screen.queryByText("a");
});
test("a local getByText", () => {
  render(<Label text="a" />);
  getByText("a");
});
`,
      },
      { jsx: "preserve" },
    );
    expect(findings(await reportOf(dir), "test-no-assertion")).toEqual([
      "tests/label.test.tsx:17",
      "tests/label.test.tsx:21",
    ]);
  });
});

const RESULT = `export class Ok {
  constructor(readonly value: number) {}
  isErr(): boolean {
    return false;
  }
  unwrap(): number {
    return this.value;
  }
  orElse(_f: (error: string) => Result): Result {
    return this;
  }
}
export class Err {
  constructor(readonly error: string) {}
  isErr(): boolean {
    return true;
  }
  unwrap(): number {
    throw new Error(this.error);
  }
}
export type Result = Ok | Err;
export function ok(value: number): Ok {
  return new Ok(value);
}
export function err(error: string): Err {
  return new Err(error);
}
export function map(r: Result, f: (n: number) => number): Result {
  return r instanceof Ok ? ok(f(r.value)) : r;
}
`;

describe("test-expected-from-impl (#3, #11)", () => {
  test("units are paired with the expected value of their own assertion; a method on a union pairs with none", async () => {
    const dir = project({
      "src/result.ts": RESULT,
      "tests/result.test.ts": `import { expect, test, vi } from "bun:test";
import { err, map, ok } from "../src/result.ts";
test("skips map on an Err", () => {
  const r = map(err("x"), (n) => n + 1);
  expect(r.isErr()).toBe(true);
  expect(r).toEqual(err("x"));
});
test("an uninvoked mock implementation is not the actual side", () => {
  const onErr = vi.fn(() => err("y"));
  const r = ok(12).orElse(onErr);
  expect(r).toEqual(ok(12));
});
`,
    });
    const report = await reportOf(dir);
    // Not Ok#isErr / Err#isErr against err (the union call), nor err against ok (only in the mock).
    expect(findings(report, "test-expected-from-impl")).toEqual([
      "tests/result.test.ts:11 Ok#orElse",
      "tests/result.test.ts:6 map",
    ]);
    // The union call still counts as a call of both methods.
    expect(testsOf(report, "Ok#isErr")).toEqual(["tests/result.test.ts:3"]);
    expect(testsOf(report, "Err#isErr")).toEqual(["tests/result.test.ts:3"]);
  });

  test("a unit in the expected slot (swapped arguments) is not compared against the actual side", async () => {
    const dir = project({
      "src/result.ts": RESULT,
      "tests/result.test.ts": `import { expect, test } from "bun:test";
import { ok } from "../src/result.ts";
function one(): number {
  return 1;
}
test("swapped", () => {
  const okVal = ok(one());
  expect(one()).toEqual(okVal.unwrap());
});
`,
    });
    const report = await reportOf(dir);
    expect(findings(report, "test-expected-from-impl")).toEqual([]);
    expect(testsOf(report, "Ok#unwrap")).toEqual(["tests/result.test.ts:6"]);
  });
});

describe("unit-no-test", () => {
  test("#8: a barrel import resolves when the tsconfig sets module ESNext and no moduleResolution", async () => {
    const dir = project(
      {
        "src/parse.ts": "export function parseHost(s: string): string {\n  return s.split(':')[0] ?? s;\n}\n",
        "src/index.ts": 'export * from "./parse";\n',
        "tests/parse.test.ts": `import { expect, test } from "bun:test";
import { parseHost } from "../src";
test("host", () => {
  expect(parseHost("a:1")).toBe("a");
});
`,
      },
      { moduleResolution: undefined },
    );
    const report = await reportOf(dir);
    expect(testsOf(report, "parseHost")).toEqual(["tests/parse.test.ts:3"]);
    expect(findings(report, "unit-no-test")).toEqual([]);
  });

  test("#9: a JSX element and a renderHook wrapper render the component", async () => {
    const dir = project(
      {
        "src/provider.tsx": `export function Provider(props: { children?: unknown }): unknown {
  return props.children;
}
export function Wrapper(props: { children?: unknown }): unknown {
  return props.children;
}
export function useThing(): number {
  return 1;
}
`,
        "tests/provider.test.tsx": `import { expect, test } from "bun:test";
import { Provider, Wrapper, useThing } from "../src/provider.tsx";
function renderHook(hook: () => unknown, _options: { wrapper: unknown }): unknown {
  return hook();
}
test("renders", () => {
  expect(<Provider />).toBeDefined();
});
test("wrapper", () => {
  expect(renderHook(() => useThing(), { wrapper: Wrapper })).toBe(1);
});
`,
      },
      { jsx: "preserve", allowImportingTsExtensions: true, noEmit: true },
    );
    const report = await reportOf(dir);
    expect(testsOf(report, "Provider")).toEqual(["tests/provider.test.tsx:6"]);
    expect(testsOf(report, "Wrapper")).toEqual(["tests/provider.test.tsx:9"]);
    expect(testsOf(report, "useThing")).toEqual(["tests/provider.test.tsx:9"]);
  });

  test("#10: calls in beforeEach, a describe body and the file's top level link the tests of that scope", async () => {
    const dir = project({
      "src/app.ts": `export function make(n: number): number {
  return n;
}
export function build(): number {
  return 0;
}
export function reset(): number {
  return 0;
}
export function viaHelperOnly(): number {
  return 0;
}
`,
      "tests/app.test.ts": `import { beforeEach, describe, expect, test } from "bun:test";
import { build, make, reset, viaHelperOnly } from "../src/app.ts";
const shared = make(1);
const helper = () => viaHelperOnly();
describe("scope", () => {
  const app = build();
  let x = 0;
  beforeEach(() => {
    x = reset();
  });
  test("inside", () => {
    expect(x + app + shared).toBe(1);
  });
});
test("outside", () => {
  expect(shared).toBe(1);
});
`,
    });
    const report = await reportOf(dir);
    expect(testsOf(report, "make")).toEqual(["tests/app.test.ts:11", "tests/app.test.ts:15"]);
    expect(testsOf(report, "build")).toEqual(["tests/app.test.ts:11"]);
    expect(testsOf(report, "reset")).toEqual(["tests/app.test.ts:11"]);
    expect(testsOf(report, "viaHelperOnly")).toBeUndefined();
  });

  test("#13: a call through a computed symbol key, yield* and for … of run [Symbol.iterator]", async () => {
    const dir = project({
      "src/range.ts": `export class Range {
  *[Symbol.iterator](): Generator<number> {
    yield 1;
  }
}
export class Box {
  *[Symbol.iterator](): Generator<number> {
    yield 2;
  }
}
export class Bag {
  *[Symbol.iterator](): Generator<number> {
    yield 3;
  }
}
`,
      "tests/range.test.ts": `import { expect, test } from "bun:test";
import { Bag, Box, Range } from "../src/range.ts";
test("computed key", () => {
  expect(new Range()[Symbol.iterator]().next().value).toBe(1);
});
test("yield*", () => {
  function* all(): Generator<number> {
    yield* new Box();
  }
  expect([...all()]).toEqual([2]);
});
test("for of", () => {
  const out: number[] = [];
  for (const n of new Bag()) out.push(n);
  expect(out).toEqual([3]);
});
`,
    });
    const report = await reportOf(dir);
    expect(testsOf(report, "Range#[Symbol.iterator]")).toEqual(["tests/range.test.ts:3"]);
    expect(testsOf(report, "Box#[Symbol.iterator]")).toEqual(["tests/range.test.ts:6"]);
    expect(testsOf(report, "Bag#[Symbol.iterator]")).toEqual(["tests/range.test.ts:12"]);
  });
});
