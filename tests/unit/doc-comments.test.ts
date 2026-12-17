import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { defineConfig } from "../../src/config/schema.ts";
import { workDir } from "../helpers/paths.ts";

/**
 * Where a unit's doc comes from (benchmark 0004, Issue candidates #2, #7, #12, #15, #16, #17):
 * the doc-* findings of minimal reproductions of the reported false verdicts.
 */

const DOC_RULES = ["doc-summary", "doc-param", "doc-returns", "doc-returns-variant", "doc-throws"];

async function findingsOf(files: Record<string, string>): Promise<Array<[string, string]>> {
  const dir = workDir("doc-comments");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts"],
    }),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    pure: {},
    tsdoc: { jsdoc: true },
  });
  const { report } = await analyze({ ...config, root: dir }, { provenance: false, baseline: null });
  return report.findings.filter((f) => DOC_RULES.includes(f.rule)).map((f) => [f.rule, f.message]);
}

describe("doc comments read like TypeScript reads them", () => {
  test("a class method without a doc takes the doc of the interface member it implements (#2)", async () => {
    expect(
      await findingsOf({
        "src/result.ts": `interface IResult {
  /**
   * Runs \`f\` on an error and keeps the result.
   * @param f - the function to run
   * @returns \`true\` when it ran
   */
  orTee(f: (e: string) => void): boolean;
}

/** A success. */
export class Ok implements IResult {
  orTee(f: (e: string) => void): boolean {
    return f === undefined;
  }
}
`,
      }),
    ).toEqual([]);
  });

  test("a method's own doc wins over the interface's; a missing @param is still reported", async () => {
    expect(
      await findingsOf({
        "src/result.ts": `interface IResult {
  /**
   * Runs.
   * @param f - the function
   */
  run(f: () => void): void;
}

/** A success. */
export class Ok implements IResult {
  /** Runs, documented here. */
  run(f: () => void): void {
    f();
  }
}
`,
      }),
    ).toEqual([["doc-param", 'method Ok#run has no @param for parameter "f"']]);
  });

  test("an inherited @param names the interface's parameter; the implementation may rename it", async () => {
    expect(
      await findingsOf({
        "src/result.ts": `interface IResult {
  /**
   * Maps the error.
   * @param f - the function to run on the error
   * @param label - a label for the error
   * @returns \`true\` when it ran
   */
  mapErr(f: (e: string) => string, label: string): boolean;
}

/** A success. */
export class Ok implements IResult {
  mapErr(_f: (e: string) => string, _label: string): boolean {
    return true;
  }
}
`,
      }),
    ).toEqual([]);
  });

  test("an inherited @param that names no parameter of the interface member is still reported", async () => {
    expect(
      await findingsOf({
        "src/result.ts": `interface IResult {
  /**
   * Maps the error.
   * @param fn - the function to run on the error
   * @returns \`true\` when it ran
   */
  mapErr(f: (e: string) => string): boolean;
}

/** A success. */
export class Ok implements IResult {
  mapErr(_f: (e: string) => string): boolean {
    return true;
  }
}
`,
      }),
    ).toEqual([
      ["doc-param", 'method Ok#mapErr has no @param for parameter "_f"'],
      ["doc-param", 'method Ok#mapErr documents @param "fn", but has no parameter of that name'],
    ]);
  });

  test("a method's own @param must name its own parameter, even when it implements an interface", async () => {
    expect(
      await findingsOf({
        "src/result.ts": `interface IResult {
  /**
   * Maps the error.
   * @param f - the function to run on the error
   * @returns \`true\` when it ran
   */
  mapErr(f: (e: string) => string): boolean;
}

/** A success. */
export class Ok implements IResult {
  /**
   * Maps the error, documented here.
   * @param f - the function to run on the error
   * @returns \`true\` when it ran
   */
  mapErr(_f: (e: string) => string): boolean {
    return true;
  }
}
`,
      }),
    ).toEqual([
      ["doc-param", 'method Ok#mapErr has no @param for parameter "_f"'],
      ["doc-param", 'method Ok#mapErr documents @param "f", but has no parameter of that name'],
    ]);
  });

  test("`export const x = Y.method` reads Y.method's @param against Y.method's parameters", async () => {
    expect(
      await findingsOf({
        "src/result.ts": `export namespace Result {
  /**
   * Wraps a function that may throw.
   * @param fn - the function
   * @param extra - not a parameter
   * @returns the wrapped function
   */
  export function fromThrowable(fn: () => number): () => number {
    return fn;
  }
}

export const fromThrowable = Result.fromThrowable;
`,
      }),
    ).toEqual([["doc-param", 'function fromThrowable documents @param "extra", but has no parameter of that name']]);
  });

  test("every overload's @param counts, not only the first documented overload's (#7)", async () => {
    expect(
      await findingsOf({
        "src/length.ts": `/**
 * Checks the length.
 * @param requirement - the length
 * @returns the action
 */
export function length(requirement: number): string;
/**
 * Checks the length.
 * @param requirement - the length
 * @param message - the error message
 * @returns the action
 */
export function length(requirement: number, message: string): string;
export function length(requirement: number, message?: string): string {
  return \`\${requirement}\${message ?? ""}\`;
}
`,
      }),
    ).toEqual([]);
  });

  test("`export const x = Y.method` takes the doc of Y.method (#12)", async () => {
    expect(
      await findingsOf({
        "src/result.ts": `export namespace Result {
  /**
   * Wraps a function that may throw.
   * @param fn - the function
   * @returns the wrapped function
   */
  export function fromThrowable(fn: () => number): () => number {
    return fn;
  }
}

export const fromThrowable = Result.fromThrowable;
`,
      }),
    ).toEqual([]);
  });

  test("a JSDoc property path in @param is not reported as an unknown parameter (#15)", async () => {
    expect(
      await findingsOf({
        "src/parse.ts": `/**
 * Parses an expression.
 * @param {string} expression - the expression
 * @param {object} [options] - options
 * @param {boolean} [options.strict=false] - strict mode
 * @param {string} [other.name] - not a parameter
 * @returns the length
 */
export function parse(expression: string, options: { strict?: boolean } = {}): number {
  return options.strict ? expression.length : 0;
}
`,
      }),
    ).toEqual([["doc-param", 'function parse documents @param "other.name", but has no parameter of that name']]);
  });

  test("two doc comments before a declaration are both read (#16)", async () => {
    expect(
      await findingsOf({
        "src/kebab.ts": `/**
 * Converts a string to kebab case.
 * @param str - the string
 * @returns the kebab-case string
 */
/** @remarks Added later. */
export function kebabCase(str: string): string {
  return str.toLowerCase();
}
`,
      }),
    ).toEqual([]);
  });

  test("a plain-text `@throws Error if …` names Error (#17)", async () => {
    expect(
      await findingsOf({
        "src/ms.ts": `/**
 * Parses a duration.
 * @param value - the duration
 * @returns milliseconds
 * @throws Error if value is not a non-empty string
 */
export function ms(value: string): number {
  if (value.length === 0) throw new Error("empty");
  return value.length;
}
`,
      }),
    ).toEqual([]);
  });
});
