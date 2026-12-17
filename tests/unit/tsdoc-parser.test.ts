import { describe, expect, test } from "bun:test";
import { createTsdocParser, parseDocComment } from "../../src/extract/tsdoc-parser.ts";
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
