import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import { createTsdocParser, parseDocComment } from "../../src/extract/tsdoc-parser.ts";
import type { Report } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

const CONTRACT_RULES = [
  "doc-summary",
  "doc-param",
  "doc-returns",
  "doc-returns-variant",
  "doc-type-property",
  "port-method-kind",
  "doc-io-file",
];

function project(files: Record<string, string>): string {
  const dir = workDir("contract");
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

async function reportOf(dir: string, overrides: ConfigInput = {}): Promise<Report> {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    files: { io: ["src/infra/**"], composition: ["src/main.ts"] },
    pure: {},
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

/** `[rule, file:line, message]` of the contract findings, in report order. */
async function findingsOf(
  files: Record<string, string>,
  overrides: ConfigInput = {},
): Promise<Array<[string, string, string]>> {
  const report = await reportOf(project(files), overrides);
  return report.findings
    .filter((f) => CONTRACT_RULES.includes(f.rule))
    .map((f) => [f.rule, `${f.file ?? ""}:${f.line ?? 0}`, f.message]);
}

async function rulesOf(files: Record<string, string>): Promise<string[]> {
  return (await findingsOf(files)).map(([rule]) => rule);
}

/** The `doc-returns-variant` messages of a single function `f` in `src/f.ts`. */
async function missingVariants(source: string): Promise<string[]> {
  return (await findingsOf({ "src/f.ts": source }))
    .filter(([rule]) => rule === "doc-returns-variant")
    .map(([, , message]) => message);
}

describe("tsdoc parser: phase 3 tags", () => {
  const { parser } = createTsdocParser(workDir("contract-parser"));

  test("@query and @command are modifiers, @sideEffect keeps its code spans", () => {
    const doc = parseDocComment(
      parser,
      "/**\n * Saves.\n * @command\n * @sideEffect stores the order in `orders` and queues one message in `notifier`\n */",
    );
    expect(doc.isCommand).toBe(true);
    expect(doc.isQuery).toBe(false);
    expect(doc.sideEffects.map((s) => s.codeSpans)).toEqual([["orders", "notifier"]]);
    expect(doc.messages).toEqual([]);
    expect(parseDocComment(parser, "/** Reads. @query */").isQuery).toBe(true);
  });

  test("@returns keeps its code spans verbatim", () => {
    const doc = parseDocComment(parser, '/**\n * X.\n * @returns `"ok"` when found, `undefined` otherwise\n */');
    expect(doc.returnsCodeSpans).toEqual(['"ok"', "undefined"]);
  });

  test("the shipped tsdoc.json defines the three tags", async () => {
    const shipped = await Bun.file(join(import.meta.dir, "..", "..", "tsdoc.json")).json();
    const names: unknown[] = shipped.tagDefinitions.map((d: { tagName: string }) => d.tagName);
    expect(names).toEqual(expect.arrayContaining(["@query", "@command", "@sideEffect"]));
  });
});

describe("scope", () => {
  const UNDOCUMENTED = "export function f(a: number): number { return a; }\n";

  test("without pure in the config the contract rules still run on every surface file", async () => {
    const dir = project({ "src/f.ts": UNDOCUMENTED });
    const config = defineConfig({ root: dir, surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" } });
    const report = (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
    expect(report.findings.filter((f) => CONTRACT_RULES.includes(f.rule)).map((f) => f.rule)).toEqual([
      "doc-summary",
      "doc-param",
      "doc-returns",
    ]);
  });

  test("units in io and composition files are not checked; the rules default to fail", async () => {
    const report = await reportOf(
      project({
        "src/f.ts": UNDOCUMENTED,
        "src/infra/db.ts": `/** DB. @packageDocumentation */\n${UNDOCUMENTED}`,
        "src/main.ts": UNDOCUMENTED,
      }),
    );
    const contract = report.findings.filter((f) => CONTRACT_RULES.includes(f.rule));
    expect(contract.map((f) => f.file)).toEqual(["src/f.ts", "src/f.ts", "src/f.ts"]);
    expect(new Set(contract.map((f) => f.severity))).toEqual(new Set(["fail"]));
  });

  test("a fully documented unit has no finding", async () => {
    expect(
      await rulesOf({
        "src/f.ts":
          "/**\n * Doubles.\n * @param a - the number\n * @returns twice `a`\n */\nexport function f(a: number): number { return a * 2; }\n",
      }),
    ).toEqual([]);
  });
});

describe("doc-summary", () => {
  test("a unit with no doc comment, and a comment with tags only, are reported", async () => {
    expect(
      await findingsOf({
        "src/f.ts": "export function f(): void {}\n/** @param a - x */\nexport function g(a: number): void {}\n",
      }),
    ).toEqual([
      ["doc-summary", "src/f.ts:1", "function f has no doc comment; write one with a summary"],
      [
        "doc-summary",
        "src/f.ts:3",
        "the doc comment of function g has no summary; start it with what the function does",
      ],
    ]);
  });

  test("public methods of exported classes and ports are units; private methods are not", async () => {
    expect(
      await findingsOf({
        "src/c.ts":
          "export class C {\n  m(): void {}\n  private p(): void {}\n}\n/** @port */\nexport interface Clock {\n  /** Now. @query */\n  now(): number;\n}\n",
      }),
    ).toEqual([
      ["doc-summary", "src/c.ts:2", "method C#m has no doc comment; write one with a summary"],
      ["doc-summary", "src/c.ts:6", "the doc comment of port Clock has no summary; start it with what the port does"],
    ]);
  });
});

describe("doc-param", () => {
  test("a missing @param and a @param for no parameter are both reported, by exact name", async () => {
    expect(
      await findingsOf({
        "src/f.ts":
          "/**\n * Adds.\n * @param a - first\n * @param count - not a parameter\n */\nexport function f(a: number, b: number): void {}\n",
      }),
    ).toEqual([
      ["doc-param", "src/f.ts:6", 'function f has no @param for parameter "b"'],
      ["doc-param", "src/f.ts:6", 'function f documents @param "count", but has no parameter of that name'],
    ]);
  });

  test("a destructured parameter needs no @param of its own and lets any @param name stand", async () => {
    expect(
      await rulesOf({
        "src/f.ts":
          "/**\n * Adds.\n * @param options - the options\n */\nexport function f({ a, b }: { a: number; b: number }): void {}\n",
      }),
    ).toEqual([]);
  });

  test("an @acceptFinding naming the parameter accepts the finding", async () => {
    const report = await reportOf(
      project({
        "src/f.ts":
          "/**\n * Adds.\n * @acceptFinding doc-param b the name says it all\n */\nexport function f(b: number): void {}\n",
      }),
    );
    const finding = report.findings.find((f) => f.rule === "doc-param");
    expect(finding?.accepted).toBe(true);
    expect(finding?.severity).toBe("info");
  });
});

describe("doc-returns", () => {
  test("void, Promise<void> and never need no @returns; a value and Promise<value> do", async () => {
    expect(
      await findingsOf({
        "src/f.ts": [
          "/** A. */\nexport function a(): void {}",
          "/** B. */\nexport async function b(): Promise<void> {}",
          '/** C. */\nexport function c(): never { throw new Error("x"); }',
          "/** D. */\nexport function d(): number { return 1; }",
          "/** E. */\nexport async function e(): Promise<string> { return ''; }",
          "",
        ].join("\n"),
      }),
    ).toEqual([
      ["doc-returns", "src/f.ts:8", "function d returns a value but has no @returns"],
      ["doc-returns", "src/f.ts:10", "function e returns a value but has no @returns"],
    ]);
  });

  test("without @returns the message lists the values it must name; doc-returns-variant stays quiet", async () => {
    expect(await findingsOf({ "src/f.ts": '/** F. */\nexport function f(): "a" | "b" { return "a"; }\n' })).toEqual([
      ["doc-returns", "src/f.ts:2", 'function f returns a value but has no @returns; it must name `"a"`, `"b"`'],
    ]);
  });

  test("an inferred result is read through the checker", async () => {
    expect(await rulesOf({ "src/f.ts": "/** F. */\nexport function f() { return 1; }\n" })).toEqual(["doc-returns"]);
  });
});

describe("doc-returns-variant: result-type shapes", () => {
  test("string literal union: each value, quoted or bare", async () => {
    const src = (returns: string) =>
      `/**\n * F.\n * @returns ${returns}\n */\nexport function f(): "ok" | "missing" { return "ok"; }\n`;
    expect(await missingVariants(src('`"ok"` or `missing`'))).toEqual([]);
    expect(await missingVariants(src("`ok` when found, missing otherwise"))).toEqual([
      '@returns of function f does not name "missing" (literal) in a code span; write `"missing"`',
    ]);
  });

  test("number literal union", async () => {
    expect(
      await missingVariants("/**\n * F.\n * @returns `0` or `1`\n */\nexport function f(): 0 | 1 | 2 { return 0; }\n"),
    ).toEqual(['@returns of function f does not name "2" (literal) in a code span; write `2`']);
  });

  test("plain boolean names nothing; a single boolean literal with undefined does", async () => {
    expect(
      await missingVariants("/**\n * F.\n * @returns whether\n */\nexport function f(): boolean { return true; }\n"),
    ).toEqual([]);
    expect(
      await missingVariants(
        "/**\n * F.\n * @returns maybe\n */\nexport function f(): true | undefined { return undefined; }\n",
      ),
    ).toEqual([
      '@returns of function f does not name "undefined" (undefined) in a code span; write `undefined`',
      '@returns of function f does not name "true" (literal) in a code span; write `true`',
    ]);
  });

  test("enum: every member, as Enum.Member or the member name", async () => {
    const src = (returns: string) =>
      `export enum Color { Red = "red", Green = "green", Blue = "blue" }\n/**\n * F.\n * @returns ${returns}\n */\nexport function f(): Color { return Color.Red; }\n`;
    expect(await missingVariants(src("`Color.Red`, `Green` or `Blue`"))).toEqual([]);
    expect(await missingVariants(src("`Color.Red` or `Green`"))).toEqual([
      '@returns of function f does not name "Color.Blue" (enum) in a code span; write `Color.Blue`',
    ]);
  });

  test("discriminated union: every discriminant value, also as prop: value", async () => {
    const src = (returns: string) =>
      `/**\n * F.\n * @returns ${returns}\n */\nexport function f(): { kind: "found"; value: number } | { kind: "absent" } { return { kind: "absent" }; }\n`;
    expect(await missingVariants(src('`kind: "found"` with the value, `"absent"` otherwise'))).toEqual([]);
    expect(await missingVariants(src("`found` with the value"))).toEqual([
      '@returns of function f does not name "absent" (discriminant) in a code span; write `"absent"`',
    ]);
  });

  test("boolean discriminant of a result type alias", async () => {
    expect(
      await missingVariants(
        "export type Result = { ok: true; value: number } | { ok: false; error: string };\n/**\n * F.\n * @returns `true` with a value\n */\nexport function f(): Result { return { ok: false, error: '' }; }\n",
      ),
    ).toEqual(['@returns of function f does not name "false" (discriminant) in a code span; write `false`']);
  });

  test("undefined and null, also inside Promise", async () => {
    expect(
      await missingVariants(
        "/**\n * F.\n * @returns the number, or `null`\n */\nexport async function f(): Promise<number | null | undefined> { return null; }\n",
      ),
    ).toEqual(['@returns of function f does not name "undefined" (undefined) in a code span; write `undefined`']);
  });

  test("an object without a discriminant, or a plain value, names nothing; prose is never read", async () => {
    expect(
      await missingVariants(
        "/**\n * F.\n * @returns ok or missing, said in words\n */\nexport function f(): { a: number } | { b: string } { return { a: 1 }; }\n",
      ),
    ).toEqual([]);
  });

  test("methods are checked like functions", async () => {
    expect(
      await findingsOf({
        "src/c.ts":
          "export class C {\n  /**\n   * Finds.\n   * @returns the number\n   */\n  find(): number | undefined { return undefined; }\n}\n",
      }),
    ).toEqual([
      [
        "doc-returns-variant",
        "src/c.ts:6",
        '@returns of method C#find does not name "undefined" (undefined) in a code span; write `undefined`',
      ],
    ]);
  });
});

describe("doc-type-property", () => {
  const DOCUMENTED_F = (signature: string) =>
    `/**\n * F.\n * @param input - in\n * @returns out\n */\nexport function f(${signature} { throw new Error(); }\n`;

  test("undocumented properties of exported interfaces and type literals used as parameter or result", async () => {
    expect(
      await findingsOf({
        "src/types.ts":
          "export interface Input {\n  /** The id. */\n  id: string;\n  name: string;\n}\nexport type Output = {\n  total: number;\n  /** Items. */\n  items: number;\n};\n",
        "src/f.ts": `import type { Input, Output } from "./types.ts";\n${DOCUMENTED_F("input: Input): Promise<Output>")}`,
      }),
    ).toEqual([
      [
        "doc-type-property",
        "src/types.ts:4",
        'property "name" of Input has no doc comment; Input is part of the contract of f',
      ],
      [
        "doc-type-property",
        "src/types.ts:7",
        'property "total" of Output has no doc comment; Output is part of the contract of f',
      ],
    ]);
  });

  test("through arrays, unions and Readonly<T>; reported once however many units use the type", async () => {
    const findings = await findingsOf({
      "src/types.ts": "export interface Line {\n  sku: string;\n}\n",
      "src/f.ts": `import type { Line } from "./types.ts";\n${DOCUMENTED_F("input: readonly Readonly<Line>[] | undefined): number")}/**\n * G.\n * @returns the line\n */\nexport function g(): Line { throw new Error(); }\n`,
    });
    expect(findings.filter(([rule]) => rule === "doc-type-property").map(([, at]) => at)).toEqual(["src/types.ts:2"]);
  });

  test("unexported types and inline object types are not checked", async () => {
    expect(
      await rulesOf({
        "src/f.ts": `interface Hidden { a: number }\n${DOCUMENTED_F("input: Hidden): { b: number }")}`,
      }),
    ).toEqual([]);
  });
});

describe("port-method-kind", () => {
  test("every @port method carries exactly one of @query and @command", async () => {
    expect(
      await findingsOf({
        "src/ports.ts":
          "/** Orders. @port */\nexport interface Orders {\n  /** Finds. @query */\n  find(id: string): number;\n  /** Saves. @command */\n  save(o: number): void;\n  /** Neither. */\n  count(): number;\n  /** Both. @query @command */\n  touch(): void;\n  notify: (m: string) => void;\n}\n",
      }),
    ).toEqual([
      [
        "port-method-kind",
        "src/ports.ts:8",
        'port method Orders#count ("count") carries neither @query nor @command; mark whether it only reads or changes the state behind the port',
      ],
      [
        "port-method-kind",
        "src/ports.ts:10",
        'port method Orders#touch ("touch") carries both @query and @command; keep the one it is',
      ],
      [
        "port-method-kind",
        "src/ports.ts:11",
        'port method Orders#notify ("notify") carries neither @query nor @command; mark whether it only reads or changes the state behind the port',
      ],
    ]);
  });
});

describe("doc-io-file", () => {
  test("an io file without @packageDocumentation is reported; pure and composition files are not", async () => {
    expect(
      await findingsOf({
        "src/infra/db.ts": "export const db = 1;\n",
        "src/infra/http.ts": "/**\n * HTTP client.\n * @packageDocumentation\n */\nexport const http = 1;\n",
        "src/main.ts": "export const main = 1;\n",
        "src/pure.ts": "export const pure = 1;\n",
      }),
    ).toEqual([
      [
        "doc-io-file",
        "src/infra/db.ts:1",
        "src/infra/db.ts is an io file without a @packageDocumentation comment; say what it connects to",
      ],
    ]);
  });
});
