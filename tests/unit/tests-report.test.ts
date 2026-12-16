import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "../../src/config/schema.ts";
import {
  fullTitle,
  outcomeOf,
  parseTestResults,
  readTestResults,
  type TestResult,
  titleMatcher,
} from "../../src/tests-report/index.ts";
import { decodeEntities, parseXml } from "../../src/tests-report/xml.ts";
import { PACKAGE_ROOT, workDir } from "../helpers/paths.ts";

/** Reports captured from real runs of the same seven tests (see tests/fixtures/test-results/README.md). */
const FIXTURES = join(PACKAGE_ROOT, "tests", "fixtures", "test-results");
const ROOT = "/work/repo";

function fixture(name: string): TestResult[] {
  const read = parseTestResults(readFileSync(join(FIXTURES, name), "utf8"), ROOT);
  if ("error" in read) throw new Error(read.error);
  return read.results;
}

/** What every fixture reports, as `full title → status`. */
const EXPECTED: Record<string, TestResult["status"]> = {
  "add adds two numbers": "passed",
  "add fails on purpose": "failed",
  "add is skipped": "skipped",
  "add add(1, 1) is 2": "passed",
  "add add(2, 3) is 5": "passed",
  "add nested deep title": "passed",
  "top level": "passed",
};

function byTitle(results: readonly TestResult[]): Record<string, TestResult["status"]> {
  return Object.fromEntries(results.map((r) => [fullTitle(r.titles), r.status]));
}

describe("reporter formats", () => {
  test("vitest --reporter=json: absolute file made relative, ancestor titles kept", () => {
    const results = fixture("vitest.json");
    expect(byTitle(results)).toEqual(EXPECTED);
    expect(results.every((r) => r.file === "math.test.ts")).toBe(true);
    expect(results.find((r) => r.titles.at(-1) === "deep title")?.titles).toEqual(["add", "nested", "deep title"]);
  });

  test("vitest --reporter=junit: file from classname, titles split at ' > '", () => {
    const results = fixture("vitest-junit.xml");
    expect(byTitle(results)).toEqual(EXPECTED);
    expect(results.every((r) => r.file === "math.test.ts")).toBe(true);
    expect(results.find((r) => r.titles.at(-1) === "deep title")?.titles).toEqual(["add", "nested", "deep title"]);
  });

  test("jest --json: pending is skipped", () => {
    const results = fixture("jest.json");
    expect(byTitle(results)).toEqual(EXPECTED);
    expect(results.every((r) => r.file === "math.test.js")).toBe(true);
  });

  test("jest-junit (addFileAttribute): the name is already the full title", () => {
    const results = fixture("jest-junit.xml");
    expect(byTitle(results)).toEqual(EXPECTED);
    expect(results.every((r) => r.file === "math.test.js")).toBe(true);
  });

  test("bun test --reporter=junit: titles from the nested suites below the file's suite", () => {
    const results = fixture("bun-junit.xml");
    expect(byTitle(results)).toEqual(EXPECTED);
    expect(results.every((r) => r.file === "math.test.ts")).toBe(true);
    expect(results.find((r) => r.titles.at(-1) === "deep title")?.titles).toEqual(["add", "nested", "deep title"]);
    expect(results.find((r) => r.titles.at(-1) === "top level")?.titles).toEqual(["top level"]);
  });

  test("a single <testsuite> root without a file attribute", () => {
    const read = parseTestResults(
      `<testsuite name="s"><testcase name="a"/><testcase name="b"><error message="x"/></testcase></testsuite>`,
      ROOT,
    );
    expect(read).toEqual({
      results: [
        { titles: ["a"], status: "passed" },
        { titles: ["b"], status: "failed" },
      ],
    });
  });
});

describe("unreadable input", () => {
  test.each([
    ["not json {", "neither XML nor valid JSON"],
    ["[]", "not a JSON object"],
    ['{"numTotalTests": 1}', "no `testResults` array"],
    ['{"testResults": [{"name": "a.test.ts"}]}', "assertionResults is missing"],
    ["<html><body/></html>", "root element <html>"],
    ["<testsuites><testsuite></testsuites>", "not well-formed XML"],
  ])("%s", (text, error) => {
    const read = parseTestResults(text, ROOT);
    expect("error" in read && read.error).toContain(error);
  });

  test("readTestResults reads every path and says why each bad one failed", () => {
    const dir = workDir("tests-report");
    writeFileSync(join(dir, "good.json"), readFileSync(join(FIXTURES, "vitest.json"), "utf8"));
    writeFileSync(join(dir, "bad.xml"), "<testsuites>");
    const config = { ...defineConfig({ tests: { results: ["good.json", "bad.xml", "gone.xml"] } }), root: dir };
    const read = readTestResults(config);
    expect(read?.results).toHaveLength(7);
    expect(read?.errors).toEqual([
      { path: "bad.xml", error: "not well-formed XML (<testsuites> is not closed)" },
      { path: "gone.xml", error: "file not found" },
    ]);
  });

  test("unset tests.results reads nothing", () => {
    expect(readTestResults(defineConfig({}))).toBeUndefined();
  });

  test("tests.results is a path or a list of paths", () => {
    expect(defineConfig({ tests: { results: "a.xml" } }).tests.results).toBe("a.xml");
    expect(() => defineConfig(JSON.parse('{"tests":{"results":3}}'))).toThrow(
      "tests.results must be a string or an array of strings",
    );
  });
});

describe("xml", () => {
  test("entities, CDATA, comments and the declaration", () => {
    const parsed = parseXml(
      `﻿<?xml version="1.0"?><!-- c --><!DOCTYPE x><a k='1 &amp; 2' n="&#x41;&#66;&lt;"><![CDATA[<b>]]><b/></a>`,
    );
    expect(parsed).toEqual({
      root: {
        name: "a",
        attributes: { k: "1 & 2", n: "AB<" },
        children: [{ name: "b", attributes: {}, children: [] }],
      },
    });
  });

  test("an unknown entity is kept as written", () => {
    expect(decodeEntities("&nbsp;&quot;")).toBe('&nbsp;"');
  });

  test.each([
    ["<a></b>", "unexpected closing tag </b>"],
    ["<a>", "<a> is not closed"],
    ["<a/><b/>", "a second root element <b>"],
    ["text", "no root element"],
    ["<a k=1/>", "invalid attribute"],
    ["<a><!-- x", "unterminated comment"],
  ])("%s", (text, error) => {
    const parsed = parseXml(text);
    expect("error" in parsed && parsed.error).toContain(error);
  });
});

describe("joining results to tests", () => {
  const results: TestResult[] = [
    { file: "tests/a.test.ts", titles: ["math", "adds"], status: "passed" },
    { file: "tests/a.test.ts", titles: ["math", "fails"], status: "failed" },
    { file: "tests/b.test.ts", titles: ["math", "adds"], status: "failed" },
    { file: "tests/a.test.ts", titles: ["row 1 is 2"], status: "passed" },
    { file: "tests/a.test.ts", titles: ["row 2 is 4"], status: "failed" },
    { file: "a.test.ts", titles: ["skipped one"], status: "skipped" },
    { titles: ["no file"], status: "failed" },
  ];

  test("by file and full title", () => {
    expect(outcomeOf(results, "tests/a.test.ts", ["math", "adds"])).toBe("passed");
    expect(outcomeOf(results, "tests/b.test.ts", ["math", "adds"])).toBe("failed");
    expect(outcomeOf(results, "tests/c.test.ts", ["math", "adds"])).toBeUndefined();
  });

  test("an each title matches every row; one failed row fails the test", () => {
    expect(outcomeOf(results, "tests/a.test.ts", ["row %i is %i"])).toBe("failed");
  });

  test("a path suffix matches; a result without a file matches any file", () => {
    expect(outcomeOf(results, "tests/a.test.ts", ["skipped one"])).toBe("skipped");
    expect(outcomeOf(results, "tests/z.test.ts", ["no file"])).toBe("failed");
  });

  test.each([
    [["add(%i, %i) is %i"], "add(1, 2) is 3", true],
    [["$a + $b.c"], "1 + 2", true],
    [["value ".concat("$", "{}")], "value 42", true],
    [["100%% sure %s"], "100% sure yes", true],
    [["costs $5"], "costs $5", true],
    [["plain (title)"], "plain (title)", true],
    [["plain (title)"], "plain title", false],
    [["  spaced   out "], "spaced out", true],
  ])("titleMatcher(%p) on %p", (titles, title, matches) => {
    expect(titleMatcher(titles)(title)).toBe(matches);
  });
});
