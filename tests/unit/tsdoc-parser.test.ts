import { describe, expect, test } from "bun:test";
import { createTsdocParser, mergeDocs, parseDocComment } from "../../src/extract/tsdoc-parser.ts";
import { PACKAGE_ROOT } from "../helpers/paths.ts";

const { parser } = createTsdocParser(PACKAGE_ROOT);

describe("parseDocComment", () => {
  test("reads summary, remarks, params, returns, throws types and side effects", () => {
    const doc = parseDocComment(
      parser,
      `/**
 * Summary line.
 * @remarks Why it is so.
 * @param period - the period
 * @returns \`true\` when inside the period
 * @throws {@link InvalidPeriodError} end < start
 * @sideEffect writes through \`QuestRepository\`
 */`,
    );
    expect(doc.summary).toBe("Summary line.");
    expect(doc.remarks).toBe("Why it is so.");
    expect(doc.params.get("period")).toBe("the period");
    expect(doc.returnsCodeSpans).toEqual(["true"]);
    expect(doc.throws).toEqual([{ errorType: "InvalidPeriodError", text: "end < start", lineOffset: 5 }]);
    expect(doc.sideEffects).toEqual([
      { text: "writes through `QuestRepository`", codeSpans: ["QuestRepository"], lineOffset: 6 },
    ]);
    expect(doc.messages).toEqual([]);
  });

  test("a @throws without a leading link has no error type", () => {
    const doc = parseDocComment(parser, "/**\n * @throws when the input is empty\n */");
    expect(doc.throws).toEqual([{ errorType: undefined, text: "when the input is empty", lineOffset: 1 }]);
  });

  test("undefined tags are reported, HTML/escape pedantry is not", () => {
    const doc = parseDocComment(parser, "/**\n * a < b and // => c\n * @unknownTag x\n */");
    expect(doc.messages.map((m) => m.text)).toEqual([
      'The TSDoc tag "@unknownTag" is not defined in this configuration',
    ]);
  });

  test("removed contract tags such as @guarantee are reported as undefined", () => {
    const doc = parseDocComment(parser, "/**\n * @guarantee ok.x result = 1\n */");
    expect(doc.messages.map((m) => m.text)).toEqual([
      'The TSDoc tag "@guarantee" is not defined in this configuration',
    ]);
  });

  test("modifier tags @port, @query and @command are recognised", () => {
    expect(parseDocComment(parser, "/** @port */").isPort).toBe(true);
    expect(parseDocComment(parser, "/** @query */").isQuery).toBe(true);
    expect(parseDocComment(parser, "/** @command */").isCommand).toBe(true);
  });
});

describe("createTsdocParser", () => {
  test("falls back to built-in tags when a tsdoc.json extends an unresolvable package", () => {
    const { configMessages } = createTsdocParser(`${PACKAGE_ROOT}/tests/fixtures/broken-tsdoc`);
    expect(configMessages[0]).toContain("does-not-exist/tsdoc.json");
  });
});

describe("JSDoc forms (benchmark 0004)", () => {
  test("a bracketed, defaulted or dotted @param keeps its name and path (#15)", () => {
    const doc = parseDocComment(
      parser,
      `/**
 * Parses.
 * @param {string} expression - the expression
 * @param {object} [options] - options
 * @param {boolean} [options.strict=false] - strict mode
 * @param {Date} [options.currentDate=new Date()] - the start
 */`,
      { jsdoc: true },
    );
    expect([...doc.params.entries()]).toEqual([
      ["expression", "the expression"],
      ["options", "options"],
      ["options.strict", "strict mode"],
      ["options.currentDate", "the start"],
    ]);
  });

  test("@throws names its error by {@link X}, a JSDoc {X} or a plain first word ending in Error (#17)", () => {
    const doc = parseDocComment(
      parser,
      `/**
 * Converts.
 * @throws Error if value is not a non-empty string or a number
 * @throws {TypeError} when the input is not a string
 * @throws {@link RangeError} out of range
 * @throws errors.ParseException on bad syntax
 * @throws If the input is empty
 */`,
      { jsdoc: true },
    );
    expect(doc.throws.map((t) => [t.errorType, t.text])).toEqual([
      ["Error", "if value is not a non-empty string or a number"],
      ["TypeError", "when the input is not a string"],
      ["RangeError", "out of range"],
      ["errors.ParseException", "on bad syntax"],
      [undefined, "If the input is empty"],
    ]);
  });

  test("mergeDocs takes single values from the first doc that has them and joins lists", () => {
    const near = parseDocComment(parser, "/**\n * @param a - near\n * @returns `1`\n */");
    const far = parseDocComment(
      parser,
      "/**\n * Summary.\n * @param a - far\n * @param b - only far\n * @returns `2`\n * @throws {@link E} x\n */",
    );
    const merged = mergeDocs([near, far]);
    expect(merged?.summary).toBe("Summary.");
    expect(merged?.params).toEqual(
      new Map([
        ["a", "near"],
        ["b", "only far"],
      ]),
    );
    expect(merged?.returns).toBe("`1`");
    expect(merged?.returnsCodeSpans).toEqual(["1", "2"]);
    expect(merged?.throws.map((t) => t.errorType)).toEqual(["E"]);
    expect(mergeDocs([])).toBeUndefined();
  });
});
