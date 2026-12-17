import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import type { Report } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

function project(files: Record<string, string>): string {
  const dir = workDir("exceptions");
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
  return dir;
}

async function reportOf(files: Record<string, string>, overrides: ConfigInput = {}, pure = true): Promise<Report> {
  const dir = project(files);
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    files: { io: ["src/infra/**"] },
    ...(pure ? { pure: {} } : {}),
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

/** Per unit, the error types `doc-throws` says are missing (all of them, for undocumented units). */
async function thrown(files: Record<string, string>, overrides: ConfigInput = {}): Promise<Record<string, string[]>> {
  const report = await reportOf(files, overrides);
  const out: Record<string, string[]> = {};
  for (const f of report.findings) {
    if (f.rule !== "doc-throws" || !f.message.includes("can throw") || f.unit === undefined) continue;
    const name = /"(.*)"/.exec(f.message)?.[1] ?? "";
    out[f.unit] = [...(out[f.unit] ?? []), name].sort();
  }
  return out;
}

const ERRORS = `export class EmptyError extends Error {}
export class LimitError extends Error {}
export class HardLimitError extends LimitError {}
`;

describe("exception flow sources", () => {
  test("throws in the body, calls into pure functions, recursion and constructors", async () => {
    const found = await thrown({
      "src/errors.ts": ERRORS,
      "src/order.ts": `import { EmptyError, LimitError } from "./errors";
export function check(n: number): number {
  if (n === 0) throw new EmptyError("empty");
  return n;
}
export function viaHelper(n: number): number {
  return check(n);
}
export function countdown(n: number): number {
  if (n > 100) throw new LimitError("limit");
  return n <= 0 ? 0 : countdown(n - 1);
}
export function viaRecursion(n: number): number {
  return countdown(n);
}
class Guarded {
  constructor(n: number) {
    check(n);
  }
}
export function build(n: number): unknown {
  return new Guarded(n);
}
export function rejecting(): Promise<never> {
  return Promise.reject(new EmptyError("empty"));
}
export function safe(n: number): number {
  return n + 1;
}
export function viaCallback(items: number[]): number[] {
  return items.map((n) => check(n));
}
export function deferred(n: number): () => number {
  return () => check(n);
}
`,
    });
    expect(found).toEqual({
      check: ["EmptyError"],
      viaHelper: ["EmptyError"],
      countdown: ["LimitError"],
      viaRecursion: ["LimitError"],
      build: ["EmptyError"],
      rejecting: ["EmptyError"],
      viaCallback: ["EmptyError"],
    });
  });

  test("port methods, built-ins and pure.allow throws", async () => {
    const found = await thrown(
      {
        "src/errors.ts": ERRORS,
        "src/ports.ts": `import type { LimitError } from "./errors";
/** @port */
export interface Stock {
  /**
   * Reserves items.
   * @command
   * @throws {@link LimitError} when stock runs out
   */
  reserve(n: number): void;
}
`,
        "src/use.ts": `import type { Stock } from "./ports";
import { Parser } from "fakeparse";
export function reserve(stock: Stock, n: number): void {
  stock.reserve(n);
}
export function read(text: string): unknown {
  return JSON.parse(text);
}
export function link(text: string): URL {
  return new URL(text);
}
export function pad(text: string, n: number): string {
  return text.repeat(n);
}
export function parse(p: Parser, text: string): number {
  return p.parse(text);
}
`,
        "node_modules/fakeparse/package.json": JSON.stringify({ name: "fakeparse", types: "index.d.ts" }),
        "node_modules/fakeparse/index.d.ts": "export declare class Parser {\n  parse(text: string): number;\n}\n",
      },
      { pure: { allow: { fakeparse: { throws: { "Parser.parse": "ParseError" } } } } },
    );
    expect(found).toEqual({
      reserve: ["LimitError"],
      read: ["SyntaxError"],
      link: ["TypeError"],
      pad: ["RangeError"],
      parse: ["ParseError"],
    });
  });
});

describe("try / catch", () => {
  test("a catch removes what it handles and keeps what it rethrows", async () => {
    const found = await thrown({
      "src/errors.ts": ERRORS,
      "src/flow.ts": `import { EmptyError, HardLimitError, LimitError } from "./errors";
function risky(n: number): number {
  if (n === 0) throw new EmptyError("empty");
  if (n > 10) throw new HardLimitError("hard");
  return n;
}
export function swallowAll(n: number): number {
  try {
    return risky(n);
  } catch {
    return 0;
  }
}
export function narrowed(n: number): number {
  try {
    return risky(n);
  } catch (e) {
    if (e instanceof LimitError) return 10;
    throw e;
  }
}
export function rethrown(n: number): number {
  try {
    return risky(n);
  } catch (e) {
    throw e;
  }
}
export function translated(n: number): number {
  try {
    return risky(n);
  } catch {
    throw new LimitError("translated");
  }
}
export function nested(n: number): number {
  try {
    try {
      return risky(n);
    } catch (e) {
      if (e instanceof EmptyError) return 0;
      throw e;
    }
  } catch (e) {
    if (e instanceof HardLimitError) return 10;
    throw e;
  } finally {
    JSON.parse("1");
  }
}
`,
    });
    expect(found).toEqual({
      narrowed: ["EmptyError"],
      rethrown: ["EmptyError", "HardLimitError"],
      translated: ["LimitError"],
      nested: ["SyntaxError"],
    });
  });
});

describe("doc-throws", () => {
  test("reports missing and extra @throws, and @acceptFinding accepts one", async () => {
    const report = await reportOf({
      "src/errors.ts": ERRORS,
      "src/doc.ts": `import { EmptyError, LimitError } from "./errors";
/**
 * Checks n.
 * @param n - the number
 * @returns n
 * @throws {@link EmptyError} when n is zero
 */
export function documented(n: number): number {
  if (n === 0) throw new EmptyError("empty");
  return n;
}
/**
 * Checks n.
 * @param n - the number
 * @returns n
 * @throws {@link LimitError} when n is large
 */
export function extra(n: number): number {
  if (n === 0) throw new EmptyError("empty");
  return n;
}
/**
 * Checks n.
 * @param n - the number
 * @returns n
 * @acceptFinding doc-throws EmptyError callers check for zero first
 */
export function accepted(n: number): number {
  if (n === 0) throw new EmptyError("empty");
  return n;
}
void LimitError;
`,
    });
    const findings = report.findings
      .filter((f) => f.rule === "doc-throws" && f.file === "src/doc.ts")
      .map((f) => [f.unit, f.accepted ?? false, f.message.includes("can throw") ? "missing" : "extra"])
      .sort((a, b) => String(a).localeCompare(String(b), "en"));
    expect(findings).toEqual([
      ["accepted", true, "missing"],
      ["extra", false, "extra"],
      ["extra", false, "missing"],
    ]);
  });

  test("runs without pure in the config", async () => {
    const report = await reportOf(
      { "src/a.ts": "export function a(): never {\n  throw new Error('x');\n}\n" },
      {},
      false,
    );
    expect(report.findings.filter((f) => f.rule === "doc-throws").map((f) => f.unit)).toEqual(["a"]);
  });
});

describe("false throws found in benchmark 0004", () => {
  test("pure.allow throws read only their own keys, not Object.prototype members (#6)", async () => {
    const found = await thrown(
      {
        "src/use.ts": `import { DateTime } from "fakedate";
export function stamp(d: DateTime): number {
  return d.valueOf();
}
export function label(d: DateTime): string {
  return d.toString();
}
export function parse(text: string): DateTime {
  return DateTime.parse(text);
}
`,
        "node_modules/fakedate/package.json": JSON.stringify({ name: "fakedate", types: "index.d.ts" }),
        "node_modules/fakedate/index.d.ts":
          "export declare class DateTime {\n  static parse(text: string): DateTime;\n  valueOf(): number;\n  toString(): string;\n}\n",
      },
      { pure: { allow: { fakedate: { throws: { "DateTime.parse": "ParseError" } } } } },
    );
    expect(found).toEqual({ parse: ["ParseError"] });
  });

  test("built-in calls whose arguments rule the error out do not throw (#5)", async () => {
    const found = await thrown({
      "src/text.ts": `export function padRight(str: string, length: number): string {
  return str.length >= length ? str : \`\${str}\${" ".repeat(length - str.length)}\`;
}
export function padEarly(str: string, length: number): string {
  if (str.length >= length) return str;
  return str + " ".repeat(length - str.length);
}
export function padIf(str: string, length: number): string {
  if (length > str.length) {
    return str + " ".repeat(length - str.length);
  }
  return str;
}
export function indent(depth: string[]): string {
  const width = depth.length;
  return " ".repeat(2) + "-".repeat(width);
}
export function copy<T>(data: T[]): T[] {
  const out = new Array<T>(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] as T;
  return out;
}
export function wrap(text: string): string[] {
  return new Array(text);
}
export function money(n: number): string {
  return n.toFixed(2) + n.toPrecision(3);
}
export function unguarded(str: string, length: number): string {
  return " ".repeat(length - str.length);
}
export function wrongGuard(str: string, length: number): string {
  return str.length < length ? str : " ".repeat(length - str.length);
}
export function sized(n: number): unknown[] {
  return new Array(n);
}
export function digits(n: number, d: number): string {
  return n.toFixed(d);
}
`,
    });
    expect(found).toEqual({
      unguarded: ["RangeError"],
      wrongGuard: ["RangeError"],
      sized: ["RangeError"],
      digits: ["RangeError"],
    });
  });

  test("JSON.stringify throws TypeError only when its value can hold a BigInt or a cycle (#20)", async () => {
    const files = {
      "src/json.ts": `export function ofString(str: string): string {
  if (typeof str !== "string") throw new Error(\`not a string: \${JSON.stringify(str)}\`);
  return JSON.stringify(str);
}
export function ofNarrowed(value: string | number): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return JSON.stringify(value);
}
export function ofPrimitives(value: "a" | 1 | true | null | undefined, flag: boolean): string {
  return JSON.stringify(value) + JSON.stringify(flag, null, 2) + JSON.stringify(value, ["a"]);
}
export function viaString(str: string): string {
  return ofString(str);
}
export function ofRecord(value: Record<string, any>): string {
  return JSON.stringify(value);
}
export function ofObject(value: { name: string }): string {
  return JSON.stringify(value);
}
export function ofBigint(value: bigint): string {
  return JSON.stringify(value);
}
export function ofUnknown(value: unknown): string {
  return JSON.stringify(value);
}
export function withReplacer(str: string, replacer: (key: string, value: unknown) => unknown): string {
  return JSON.stringify(str, replacer);
}
`,
    };
    const expected = {
      ofString: ["Error"],
      ofRecord: ["TypeError"],
      ofObject: ["TypeError"],
      ofBigint: ["TypeError"],
      ofUnknown: ["TypeError"],
      withReplacer: ["TypeError"],
      viaString: ["Error"],
    };
    // lib.es5.d.ts documents \`@throws {TypeError}\` on JSON.stringify, which JSDoc mode reads.
    expect(await thrown(files, { tsdoc: { jsdoc: true } })).toEqual(expected);
    expect(await thrown(files)).toEqual(expected);
  });

  test("a callback stored for later does not run at the call; one called or passed on does (#14)", async () => {
    const found = await thrown({
      "src/errors.ts": ERRORS,
      "src/atoms.ts": `import { EmptyError } from "./errors";
interface Config {
  write?: (n: number) => void;
}
function store(write: (n: number) => void): Config {
  const config: Config = {};
  config.write = write;
  return config;
}
function atom(read: () => number): Config;
function atom(read: () => number, write: (n: number) => void): Config;
function atom(read: () => number, write?: (n: number) => void): Config {
  const config: Config = {};
  if (write) config.write = write;
  return config;
}
function run(fn: () => void): void {
  fn();
}
function passOn(fn: () => void): void {
  [1].forEach(() => fn());
}
function later(fn: () => void): () => void {
  return () => fn();
}
export function stored(): Config {
  return store(() => {
    throw new EmptyError("stored");
  });
}
export function overloaded(): Config {
  return atom(
    () => 0,
    () => {
      throw new EmptyError("write");
    },
  );
}
export function ran(): void {
  run(() => {
    throw new EmptyError("ran");
  });
}
export function passedOn(): void {
  passOn(() => {
    throw new EmptyError("passed");
  });
}
export function wrappedForLater(): () => void {
  return later(() => {
    throw new EmptyError("later");
  });
}
`,
    });
    expect(found).toEqual({ ran: ["EmptyError"], passedOn: ["EmptyError"] });
  });

  test("a package function whose signature returns its function argument does not run it; a callback typed as a function does", async () => {
    const found = await thrown({
      "src/errors.ts": ERRORS,
      "src/hooks.ts": `import { useCallback, useMemo } from "react";
import { EmptyError } from "./errors";
type Setter = (n: number) => void;
function useSetter(): Setter;
function useSetter(strict: boolean): Setter;
function useSetter(strict?: boolean): Setter {
  return useCallback(
    (n: number) => {
      if (strict && n < 0) throw new EmptyError("negative");
    },
    [strict],
  );
}
export function memoized(): () => void {
  return useCallback(() => {
    throw new EmptyError("memoized");
  }, []);
}
export function viaOverload(): Setter {
  return useSetter(true);
}
export function caller(): void {
  const set = viaOverload();
  void set;
}
export function factory(): number {
  return useMemo(() => {
    throw new EmptyError("factory");
  }, []);
}
export function mapped(items: number[]): number[] {
  return items.map((n) => {
    if (n < 0) throw new EmptyError("negative");
    return n;
  });
}
`,
      "node_modules/react/package.json": JSON.stringify({ name: "react", types: "index.d.ts" }),
      "node_modules/react/index.d.ts": `export declare function useCallback<T extends Function>(callback: T, deps: readonly unknown[]): T;
export declare function useMemo<T>(factory: () => T, deps: readonly unknown[]): T;
`,
    });
    expect(found).toEqual({ factory: ["EmptyError"], mapped: ["EmptyError"] });
  });

  test("calling a generator only creates it; its throws stay with the generator (#14)", async () => {
    const found = await thrown({
      "src/errors.ts": ERRORS,
      "src/gen.ts": `import { EmptyError } from "./errors";
function* numbers(): Generator<number> {
  yield 1;
  throw new EmptyError("done");
}
export function make(): Generator<number> {
  return numbers();
}
export function immediately(): Generator<number> {
  return (function* () {
    yield 1;
    throw new EmptyError("done");
  })();
}
export function* own(): Generator<number> {
  yield 1;
  throw new EmptyError("done");
}
`,
    });
    expect(found).toEqual({ own: ["EmptyError"] });
  });

  test("@throws in every doc comment before an io declaration counts, not only the last", async () => {
    const found = await thrown({
      "src/errors.ts": ERRORS,
      "src/infra/store.ts": `import type { LimitError } from "./../errors";
/** @throws {@link LimitError} when the store is full */
/** Saves a value. */
export function save(n: number): void {
  void n;
}
`,
      "src/put.ts": `import { save } from "./infra/store";
export function put(n: number): void {
  save(n);
}
`,
    });
    expect(found).toEqual({ put: ["LimitError"] });
  });

  test("a call to an overloaded pure function scans the implementation, not the signatures' @throws", async () => {
    const found = await thrown({
      "src/errors.ts": ERRORS,
      "src/parse.ts": `import { EmptyError } from "./errors";
function parse(text: string): number;
/** @throws {@link LimitError} documented on a signature, never thrown */
function parse(text: string, strict: boolean): number;
/** @throws {@link HardLimitError} documented on the implementation, never thrown */
function parse(text: string, strict?: boolean): number {
  if (strict && text === "") throw new EmptyError("empty");
  return text.length;
}
class Reader {
  read(text: string): number;
  /** @throws {@link LimitError} documented on a signature, never thrown */
  read(text: string, strict: boolean): number;
  read(text: string, strict?: boolean): number {
    if (strict && text === "") throw new EmptyError("empty");
    return text.length;
  }
}
export function viaOverload(text: string): number {
  return parse(text, true);
}
export function viaMethodOverload(text: string): number {
  return new Reader().read(text, true);
}
`,
    });
    expect(found).toEqual({ viaOverload: ["EmptyError"], viaMethodOverload: ["EmptyError"] });
  });

  describe("a call to an overloaded io function reads the @throws of every signature and of the implementation", () => {
    /** The doc-throws findings of two documented pure callers, and the `throws` computed for each. */
    const callerOf = async (store: string, documented: readonly string[]) => {
      const doc = documented.map((name) => ` * @throws {@link ${name}} when the store fails\n`).join("");
      const report = await reportOf({
        "src/errors.ts": ERRORS,
        "src/infra/store.ts": store,
        "src/put.ts": `import { save, Store } from "./infra/store";
import type { EmptyError, LimitError, HardLimitError } from "./errors";
/**
 * Saves n.
 * @param n - the number
${doc} */
export function put(n: number): void {
  save(n);
}
/**
 * Saves n through a store.
 * @param n - the number
${doc} */
export function putVia(n: number): void {
  new Store().save(n);
}
export type Unused = EmptyError | LimitError | HardLimitError;
`,
      });
      return {
        findings: report.findings
          .filter((f) => f.rule === "doc-throws" && f.file === "src/put.ts")
          .map((f) => f.message),
        throws: report.units.filter((u) => u.file === "src/put.ts").map((u) => [...(u.throws ?? [])].sort()),
      };
    };
    const store = (onSignature: string, onImplementation: string): string => `/** @packageDocumentation Storage. */
import type { EmptyError, LimitError, HardLimitError } from "./../errors";
export type Unused = EmptyError | LimitError | HardLimitError;
export function save(n: number): void;
${onSignature}export function save(n: number, force: boolean): void;
${onImplementation}export function save(n: number, force?: boolean): void {
  void n;
  void force;
}
export class Store {
  save(n: number): void;
  ${onSignature}save(n: number, force: boolean): void;
  ${onImplementation}save(n: number, force?: boolean): void {
    void n;
    void force;
  }
}
`;

    test("@throws on the implementation only", async () => {
      const found = await callerOf(store("", "/** @throws {@link LimitError} when full */\n"), ["LimitError"]);
      expect(found.findings).toEqual([]);
      expect(found.throws).toEqual([["LimitError"], ["LimitError"]]);
    });

    test("@throws on a signature the call does not resolve to", async () => {
      const found = await callerOf(store("/** @throws {@link EmptyError} when empty */\n", ""), ["EmptyError"]);
      expect(found.findings).toEqual([]);
      expect(found.throws).toEqual([["EmptyError"], ["EmptyError"]]);
    });

    test("@throws on both: their union, reported as missing when undocumented", async () => {
      const both = store(
        "/** @throws {@link EmptyError} when empty */\n",
        "/** @throws {@link HardLimitError} when full */\n",
      );
      const documented = await callerOf(both, ["EmptyError", "HardLimitError"]);
      expect(documented.findings).toEqual([]);
      expect(documented.throws).toEqual([
        ["EmptyError", "HardLimitError"],
        ["EmptyError", "HardLimitError"],
      ]);
      const undocumented = await callerOf(both, []);
      expect(undocumented.findings).toHaveLength(4);
    });
  });
});
