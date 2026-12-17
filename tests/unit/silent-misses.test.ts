import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import type { Finding } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

/** Regression tests for results that used to go wrong without any finding. */

const TSCONFIG = {
  compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
  include: ["src/**/*.ts"],
};

function project(files: Record<string, string>, tsconfig: object = TSCONFIG): string {
  const dir = workDir("silent");
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return dir;
}

function configFor(dir: string, overrides: ConfigInput = {}) {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"], adapter: "bun" },
    ...overrides,
  });
  return { ...config, root: dir };
}

async function run(dir: string, overrides: ConfigInput = {}) {
  return analyze(configFor(dir, overrides), { provenance: false, baseline: null });
}

const rulesOf = (findings: readonly Finding[], rule: string): Finding[] => findings.filter((f) => f.rule === rule);

describe("tsconfig with project references", () => {
  test("a solution-style tsconfig still yields the sources", async () => {
    const dir = project(
      { "src/a.ts": "/** One. */\nexport function one(): number { return 1; }\n" },
      { files: [], references: [{ path: "./tsconfig.src.json" }] },
    );
    writeFileSync(
      join(dir, "tsconfig.src.json"),
      JSON.stringify({ ...TSCONFIG, compilerOptions: { ...TSCONFIG.compilerOptions, composite: true } }),
    );
    const { report } = await run(dir);
    expect(report.units.map((u) => u.id)).toEqual(["one"]);
  });
});

describe("surface-empty", () => {
  test("says when files matched but no unit was extracted, and when nothing matched", async () => {
    const dir = project({ "src/index.ts": "export function one(): number { return 1; }\n" });
    const excluded = await run(dir, { surface: { include: ["src/**/*.ts"], exclude: ["**/index.ts"] } });
    expect(rulesOf(excluded.report.findings, "surface-empty")[0]?.message).toContain("matched no file");
    const referenced = await run(dir, { surface: { include: ["src/**/*.ts"], exclude: [], mode: "referenced" } });
    expect(rulesOf(referenced.report.findings, "surface-empty")[0]?.message).toContain("1 surface file(s) matched");
  });
});

describe("functions produced by an expression", () => {
  test("export const f = factory() is a unit, with the signature from the checker", async () => {
    const dir = project({
      "src/defu.ts": `
export function createMerger(): (a: object, b?: object) => object {
  return (a, b) => ({ ...b, ...a });
}
/** Keys of \`a\` win over \`b\`. */
export const merge = createMerger();
/** Same as merge. */
export const mergeAs = createMerger() as (a: object, b?: object) => object;
export const VERSION = "1";
`,
    });
    const { report } = await run(dir);
    const merge = report.units.find((u) => u.id === "merge");
    expect(merge?.kind).toBe("function");
    expect(merge?.params.map((p) => [p.name, p.optional])).toEqual([
      ["a", false],
      ["b", true],
    ]);
    expect(report.units.some((u) => u.id === "mergeAs")).toBe(true);
    expect(report.units.some((u) => u.id === "VERSION")).toBe(false);
  });
});

describe("overloads", () => {
  test("signatures and implementation are one unit", async () => {
    const dir = project({
      "src/ms.ts": `
/** A string is parsed. */
export function ms(value: string): number;
/** A number is formatted. */
export function ms(value: number): string;
export function ms(value: string | number): string | number {
  return typeof value === "string" ? value.length : String(value);
}
export class Clock {
  /** Now. */
  at(): number;
  /** Given. */
  at(t: number): number;
  at(t?: number): number { return t ?? 0; }
}
`,
    });
    const { report } = await run(dir);
    const ms = report.units.filter((u) => u.id === "ms");
    expect(ms).toHaveLength(1);
    expect(ms[0]?.line).toBe(3);
    const at = report.units.filter((u) => u.id === "Clock#at");
    expect(at).toHaveLength(1);
    expect(at[0]?.kind).toBe("method");
  });
});
