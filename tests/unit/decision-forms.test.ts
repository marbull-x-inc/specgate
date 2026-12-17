import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { defineConfig } from "../../src/config/schema.ts";
import { renderStepSummary, toSarif } from "../../src/report/index.ts";
import { workDir } from "../helpers/paths.ts";

/**
 * The forms a decision is (and is not) recorded in, and `@acceptFinding` (#40) next to the code.
 */
function project(files: Record<string, string>): string {
  const dir = workDir("forms");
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

async function reportOf(files: Record<string, string>) {
  const dir = project(files);
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

const decisionsOf = (report: Awaited<ReturnType<typeof reportOf>>, id: string) =>
  report.units.find((u) => u.id === id)?.decisions.map((d) => `${d.kind}:${d.values.join("|")}`);

describe("decision forms", () => {
  test("a string passed as an option to a library call is not output; one passed to project code is", async () => {
    const report = await reportOf({
      "node_modules/schemalib/package.json": JSON.stringify({ name: "schemalib", types: "index.d.ts" }),
      "node_modules/schemalib/index.d.ts":
        "export declare function toJSONSchema(s: unknown, o: { io: string }): object;\n",
      "src/schemas.ts": `import { toJSONSchema } from "schemalib";
import { describeSchema } from "./local";

/** Schemas for inputs, which allow unknown keys. */
export const toSchemas = () => ({ request: toJSONSchema({}, { io: "input" }) });

/** The schema, described in strict mode. */
export const described = () => describeSchema({ mode: "strict" });
`,
      "src/local.ts": "export const describeSchema = (o: { mode: string }): string => o.mode;\n",
    });
    const outputs = (id: string) =>
      report.units
        .find((u) => u.id === id)
        ?.decisions.filter((d) => d.kind === "output")
        .flatMap((d) => d.values);
    expect(outputs("toSchemas")).toEqual([]);
    expect(outputs("described")).toEqual(["strict"]);
  });

  test("#56: a limit compared with .length is marked as a length", async () => {
    const report = await reportOf({
      "src/limits.ts": `export const MAX_ITEMS = 3;

/** Whether \`items\` holds more than \`MAX_ITEMS\` entries. */
export const tooMany = (items: readonly string[]): boolean => items.length > MAX_ITEMS;
`,
    });
    const decisions = report.units.find((u) => u.id === "tooMany")?.decisions ?? [];
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.every((d) => d.length === true)).toBe(true);
  });

  test("#65: a string in a type position is not a decision; the same string returned still is", async () => {
    const report = await reportOf({
      "src/join.ts": `type Opts = { normalize?: boolean };
type Cased<T, N> = T extends string ? (N extends true ? Lowercase<T> : T) : never;
/** Joins the parts. */
export function join<T extends string, O extends Opts>(parts: T[], opts?: O): Cased<T, O["normalize"]> {
  return parts.join("") as Cased<T, O["normalize"]>;
}
/** Returns a name. */
export function name(): string {
  return "normalize";
}
`,
    });
    expect(decisionsOf(report, "join")).toEqual([]);
    expect(decisionsOf(report, "name")).toEqual(["output:normalize"]);
  });

  test("#68: a replacement pattern and index arithmetic are not decisions; other arithmetic is", async () => {
    const report = await reportOf({
      "src/forms.ts": `/** Converts to kebab case. */
export function kebab(str: string): string {
  return str.replace(/([a-z\\d])([A-Z])/g, "$1-$2").toLowerCase();
}
/** Fills every second slot. */
export function slots(values: string[]): string[] {
  const out: string[] = [];
  values.forEach((v, i) => { const index = i * 2 + 2; out[index] = v; out[i * 3 + 4] = v; });
  return out;
}
/** Returns days. */
export function days(hours: number): number {
  const n = hours / 24;
  return n;
}
`,
    });
    expect(decisionsOf(report, "kebab")).toEqual([]);
    expect(decisionsOf(report, "slots")).toEqual([]);
    expect(decisionsOf(report, "days")).toEqual(["constant:24"]);
  });

  test("#69: an array literal probed in place gives member decisions, not output", async () => {
    const report = await reportOf({
      "src/quote.ts": `/** Quotes everything except keywords. */
export function quote(item: string): string {
  return ["self", "src"].includes(item) ? item : \`"\${item}"\`;
}
`,
    });
    const quote = report.units.find((u) => u.id === "quote");
    expect(decisionsOf(report, "quote")).toEqual(["member:self", "member:src"]);
    expect(quote?.decisions[0]?.collection?.name).toBe("inline list at line 3");
    expect(quote?.decisions[0]?.probe).toBe("exact");
  });
});

/** `isAdult` in a pure file, documented without `@param`: `doc-param` reports `"age"`. */
const ADULT = (tags: string) => `/**
 * Whether the person is an adult.
 * @returns true from 18 on
${tags} */
export function isAdult(age: number): boolean {
  return age >= 18;
}
`;
const ADULT_TEST = `import { expect, it } from "bun:test";
import { isAdult } from "../src/adult";
it("isAdult is true at 30", () => {
  expect(isAdult(30)).toBe(true);
});
`;

describe("@acceptFinding (#40)", () => {
  const run = (tags: string) => reportOf({ "src/adult.ts": ADULT(tags), "tests/adult.test.ts": ADULT_TEST });

  test("a matching tag makes the finding info, accepted, with its reason in the report and in SARIF", async () => {
    const report = await run(' * @acceptFinding doc-param "age" the name and the summary say what it is\n');
    const f = report.findings.find((x) => x.rule === "doc-param");
    expect([f?.severity, f?.accepted, f?.acceptedReason]).toEqual([
      "info",
      true,
      "the name and the summary say what it is",
    ]);
    expect(report.units[0]?.accepts?.map((a) => [a.rule, a.target])).toEqual([["doc-param", '"age"']]);
    const result = (
      toSarif(report) as { runs: Array<{ results: Array<Record<string, unknown>> }> }
    ).runs[0]?.results.find((r) => r["ruleId"] === "doc-param");
    expect(result?.["suppressions"]).toEqual([
      { kind: "inSource", justification: "the name and the summary say what it is" },
    ]);
    expect(report.findings.filter((x) => x.rule.startsWith("accept-tag"))).toEqual([]);
  });

  test("a tag without a reason or with an unknown rule is accept-tag-invalid, and accepts nothing", async () => {
    const report = await run(' * @acceptFinding doc-param "age"\n * @acceptFinding no-such-rule x because\n');
    expect(report.findings.filter((x) => x.rule === "accept-tag-invalid").map((x) => [x.severity, x.message])).toEqual([
      ["fail", "@acceptFinding on isAdult gives no reason; write @acceptFinding <rule-id> <value> <reason>"],
      [
        "fail",
        '@acceptFinding on isAdult names no rule specgate has ("no-such-rule"); write @acceptFinding <rule-id> <value> <reason>',
      ],
    ]);
    expect(report.findings.find((x) => x.rule === "doc-param")?.severity).toBe("fail");
  });

  test("a tag no finding matches any more is accept-tag-unused", async () => {
    const report = await run(' * @acceptFinding doc-param "years" an old parameter\n');
    expect(report.findings.filter((x) => x.rule === "accept-tag-unused").map((x) => [x.severity, x.message])).toEqual([
      ["warn", '@acceptFinding doc-param "years" on isAdult matches no finding any more; remove it'],
    ]);
  });
});

describe("Step Summary: accepted in source (#48)", () => {
  test("lists tag-accepted findings with their reasons, even past 200 info findings", async () => {
    const many = Array.from(
      { length: 210 },
      (_, i) => `export function op${i}(v: string): string {\n  return v;\n}\n`,
    ).join("\n");
    const report = await reportOf({
      "src/many.ts": many,
      "src/adult.ts": ADULT(' * @acceptFinding doc-param "age" checked by the summary\n'),
      "tests/adult.test.ts": ADULT_TEST,
    });
    const withInfo = {
      ...report,
      findings: report.findings.map((f) => (f.file === "src/many.ts" ? { ...f, severity: "info" as const } : f)),
    };
    expect(withInfo.findings.filter((f) => f.severity === "info").length).toBeGreaterThan(200);
    const summary = renderStepSummary(withInfo);
    expect(summary).toContain("<summary>Accepted in source (<code>@acceptFinding</code>)</summary>");
    expect(summary).toContain("| checked by the summary |");
    expect(renderStepSummary({ ...report, findings: [] })).not.toContain("Accepted in source");
  });
});
