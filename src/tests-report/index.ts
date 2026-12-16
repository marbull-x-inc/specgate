import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { Config } from "../config/schema.ts";
import { fileExists, relativeTo } from "../util/paths.ts";
import { parseXml, type XmlElement } from "./xml.ts";

/**
 * Reading the test results another tool wrote in the same CI job (design 0005, section 5).
 *
 * @remarks
 * specgate never runs tests. It reads JUnit XML (Vitest's `junit` reporter, `bun test
 * --reporter=junit`, jest-junit) and the JSON reporter of Vitest and Jest (`--reporter=json`,
 * `--json`), and keeps of each test only its file, its titles (enclosing `describe` titles first)
 * and whether it passed, failed or did not run. Tests are joined to the ones specgate extracted
 * by file and full title, the titles joined with one space (as Jest and Vitest write `fullName`).
 */
export type TestResultStatus = "passed" | "failed" | "skipped";

export interface TestResult {
  /** The test file as the report names it, relative to root when it was absolute; absent when the report does not say. */
  file?: string;
  /** Enclosing `describe` titles, then the test's own title. */
  titles: string[];
  status: TestResultStatus;
}

export type TestResultsRead = { results: TestResult[] } | { error: string };

/** The results of every path of `tests.results`, or, per path that could not be used, why. */
export type TestResultsReadAll = {
  results: TestResult[];
  errors: Array<{ path: string; error: string }>;
};

/** `tests.results` as a list of paths (one string is a list of one). */
export function resultPaths(config: Config): string[] {
  const r = config.tests.results;
  return r === undefined ? [] : typeof r === "string" ? [r] : r;
}

/**
 * Reads every path of `tests.results`.
 * @returns `undefined` when none is configured; otherwise the results of the readable inputs and,
 *   for each input that could not be read, why. Never throws.
 */
export function readTestResults(config: Config): TestResultsReadAll | undefined {
  const paths = resultPaths(config);
  if (paths.length === 0) return undefined;
  const results: TestResult[] = [];
  const errors: Array<{ path: string; error: string }> = [];
  for (const path of paths) {
    const absolute = resolve(config.root, path);
    if (!fileExists(absolute)) {
      errors.push({ path, error: "file not found" });
      continue;
    }
    let text: string;
    try {
      text = readFileSync(absolute, "utf8");
    } catch (e) {
      errors.push({ path, error: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const read = parseTestResults(text, config.root);
    if ("error" in read) errors.push({ path, error: read.error });
    else results.push(...read.results);
  }
  return { results, errors };
}

/**
 * Parses one report: JUnit XML when the text starts with `<`, the Jest / Vitest JSON otherwise.
 * Absolute file paths are made relative to `root`.
 */
export function parseTestResults(text: string, root: string): TestResultsRead {
  const trimmed = text.replace(/^﻿/, "").trimStart();
  if (trimmed.startsWith("<")) return parseJunit(trimmed, root);
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch (e) {
    return { error: `neither XML nor valid JSON (${e instanceof Error ? e.message : String(e)})` };
  }
  return parseJestJson(value, root);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function filePath(path: string, root: string): string {
  const posix = path.replaceAll("\\", "/");
  return isAbsolute(posix) ? relativeTo(root, posix) : posix.replace(/^\.\//, "");
}

/** Jest and Vitest JSON statuses: `pending`, `todo`, `disabled` and the rest did not run. */
function jsonStatus(status: string): TestResultStatus {
  if (status === "passed") return "passed";
  if (status === "failed") return "failed";
  return "skipped";
}

/** The JSON of `jest --json` and `vitest --reporter=json` (the same shape). */
export function parseJestJson(value: unknown, root: string): TestResultsRead {
  if (!isRecord(value)) return { error: "not a JSON object" };
  const files = value["testResults"];
  if (!Array.isArray(files)) return { error: "no `testResults` array (not a Jest or Vitest JSON report)" };
  const results: TestResult[] = [];
  for (const [index, entry] of files.entries()) {
    const at = `testResults[${index}]`;
    if (!isRecord(entry)) return { error: `${at} is not an object` };
    const name = entry["name"];
    const assertions = entry["assertionResults"];
    if (typeof name !== "string") return { error: `${at}.name is missing` };
    if (!Array.isArray(assertions)) return { error: `${at}.assertionResults is missing` };
    for (const [i, a] of assertions.entries()) {
      const where = `${at}.assertionResults[${i}]`;
      if (!isRecord(a)) return { error: `${where} is not an object` };
      const title = a["title"];
      const status = a["status"];
      const ancestors = a["ancestorTitles"];
      if (typeof title !== "string") return { error: `${where}.title is missing` };
      if (typeof status !== "string") return { error: `${where}.status is missing` };
      results.push({
        file: filePath(name, root),
        titles: [...(isStringArray(ancestors) ? ancestors : []), title],
        status: jsonStatus(status),
      });
    }
  }
  return { results };
}

const TEST_FILE = /\.(?:[cm]?[jt]sx?)$/;

/**
 * JUnit XML. The file comes from the test case's `file` attribute, its suites' `file`, or a
 * `classname` or suite name that is a path (Vitest). The titles come from the suite chain
 * below the file's suite (`bun test`, which nests a suite per `describe`), or from the test
 * case's `name` split at ` > ` (Vitest, and jest-junit, whose name is already the full title).
 */
export function parseJunit(text: string, root: string): TestResultsRead {
  const parsed = parseXml(text);
  if ("error" in parsed) return { error: `not well-formed XML (${parsed.error})` };
  const top = parsed.root;
  if (top.name !== "testsuites" && top.name !== "testsuite")
    return { error: `root element <${top.name}> is not <testsuites> or <testsuite> (not JUnit XML)` };
  const nestedSuites = top.attributes["name"] === "bun test";
  const results: TestResult[] = [];
  const walk = (element: XmlElement, suites: readonly XmlElement[]): void => {
    for (const child of element.children) {
      if (child.name === "testsuite" || child.name === "testsuites") walk(child, [...suites, child]);
      else if (child.name === "testcase") results.push(testCaseResult(child, suites, nestedSuites, root));
    }
  };
  walk(top, top.name === "testsuite" ? [top] : []);
  return { results };
}

function testCaseResult(
  testCase: XmlElement,
  suites: readonly XmlElement[],
  nestedSuites: boolean,
  root: string,
): TestResult {
  const attrs = testCase.attributes;
  const name = attrs["name"] ?? "";
  const classname = attrs["classname"];
  const suiteFile = [...suites].reverse().find((s) => s.attributes["file"] !== undefined)?.attributes["file"];
  const nearestSuiteName = suites[suites.length - 1]?.attributes["name"];
  const file =
    attrs["file"] ??
    suiteFile ??
    (classname !== undefined && TEST_FILE.test(classname) ? classname : undefined) ??
    (nearestSuiteName !== undefined && TEST_FILE.test(nearestSuiteName) ? nearestSuiteName : undefined);
  const titles = nestedSuites
    ? [
        ...suites
          .filter((s) => s.name === "testsuite" && !TEST_FILE.test(s.attributes["name"] ?? ""))
          .map((s) => s.attributes["name"] ?? ""),
        name,
      ]
    : name.split(" > ");
  const failed = testCase.children.some((c) => c.name === "failure" || c.name === "error");
  const skipped = testCase.children.some((c) => c.name === "skipped");
  return {
    ...(file !== undefined ? { file: filePath(file, root) } : {}),
    titles,
    status: failed ? "failed" : skipped ? "skipped" : "passed",
  };
}

/** `describe` and test titles joined as Jest and Vitest write `fullName`, whitespace collapsed. */
export function fullTitle(titles: readonly string[]): string {
  return titles.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * A matcher for the results of one test written with placeholders: `test.each` titles
 * (`%s`, `%i`, `$name`, `${…}`) stand for whatever the runner wrote there.
 */
export function titleMatcher(titles: readonly string[]): (title: string) => boolean {
  const full = fullTitle(titles);
  const placeholder = /%[sdifjoOpc#]|\$\{\}|\$[A-Za-z_][\w.]*/g;
  if (!placeholder.test(full)) return (title) => title === full;
  placeholder.lastIndex = 0;
  let pattern = "";
  let last = 0;
  for (const m of full.matchAll(placeholder)) {
    pattern += `${escapeRegExp(full.slice(last, m.index).replaceAll("%%", "%"))}.*?`;
    last = m.index + m[0].length;
  }
  pattern += escapeRegExp(full.slice(last).replaceAll("%%", "%"));
  const re = new RegExp(`^${pattern}$`, "s");
  return (title) => re.test(title);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether a report's file names the test file (relative to root): equal, or one a path suffix of the other. */
export function sameTestFile(testFile: string, reported: string | undefined): boolean {
  if (reported === undefined) return true;
  return testFile === reported || testFile.endsWith(`/${reported}`) || reported.endsWith(`/${testFile}`);
}

/**
 * The results of one test: same file, and the full title equal (or matching, for `each`).
 * @returns What the report says about it, or `undefined` when no result names it.
 */
export function outcomeOf(
  results: readonly TestResult[],
  file: string,
  titles: readonly string[],
): TestResultStatus | undefined {
  const matches = titleMatcher(titles);
  const mine = results.filter((r) => sameTestFile(file, r.file) && matches(fullTitle(r.titles)));
  if (mine.length === 0) return undefined;
  if (mine.some((r) => r.status === "failed")) return "failed";
  if (mine.every((r) => r.status === "skipped")) return "skipped";
  return "passed";
}
