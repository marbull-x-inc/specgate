import { describe, expect, test } from "bun:test";
import { renderDocs } from "../../src/docs/index.ts";
import type { Report } from "../../src/ir/schema.ts";
import { renderStepSummary, toSarif } from "../../src/report/index.ts";

const report: Report = {
  version: "2",
  tool: { name: "specgate", version: "0.0.0" },
  generatedAt: "2026-01-01T00:00:00.000Z",
  root: "/repo",
  mode: "advisory",
  units: [
    {
      id: "Quest#complete",
      kind: "method",
      target: "Quest",
      operation: "complete",
      file: "src/quest.ts",
      fileClass: "pure",
      line: 10,
      endLine: 20,
      referencedBy: ["src/main.ts"],
      summary: "Completes a quest.",
      remarks: "Because reasons.",
      params: [{ name: "id", type: "string | number", optional: false, doc: "quest id" }],
      returns: "Promise<void>",
      injectedPorts: [
        { member: "clock", type: "Clock", members: ["now"] },
        { member: "quests", type: "QuestRepository", members: ["save"] },
      ],
      portCalls: [
        { port: "clock", member: "now", count: 1 },
        { port: "quests", member: "save", count: 2 },
      ],
      operationCalls: ["isWithinPeriod"],
      decisions: [],
      tests: ["tests/q.test.ts:3"],
      throws: ["NotFoundError"],
      sideEffects: ["deps.quests"],
      implHash: "h",
      hasDoc: true,
      provenance: {
        introduced: { commit: "abcdef0123456789", date: "2026-01-01T00:00:00.000Z", pr: "7" },
        lastChanged: { commit: "fedcba9876543210", date: "2026-02-01T00:00:00.000Z" },
      },
    },
    {
      id: "Clock",
      kind: "port",
      operation: "Clock",
      file: "src/clock.ts",
      fileClass: "pure",
      line: 1,
      endLine: 3,
      referencedBy: [],
      summary: "Time.",
      params: [],
      returns: "",
      injectedPorts: [],
      portCalls: [],
      operationCalls: [],
      decisions: [],
      implHash: "c",
      hasDoc: true,
    },
  ],
  ports: [{ name: "Clock", file: "src/clock.ts", line: 1, members: ["now"], description: "Time." }],
  tests: [
    {
      file: "tests/q.test.ts",
      line: 3,
      titles: ["Quest", "completes"],
      status: "test",
      bodyHash: "b",
      calls: ["Quest#complete"],
      asserts: true,
      properties: false,
      iterates: [],
      requirementIds: [],
    },
    {
      file: "tests/q.test.ts",
      line: 9,
      titles: ["Quest", "later"],
      status: "todo",
      bodyHash: "b2",
      calls: [],
      asserts: false,
      properties: false,
      iterates: [],
      requirementIds: [],
    },
  ],
  findings: [
    {
      rule: "doc-throws",
      severity: "fail",
      message: "Quest#complete throws NotFoundError without @throws",
      file: "src/quest.ts",
      line: 10,
      unit: "Quest#complete",
    },
  ],
  summary: { units: 2, unitsWithoutTest: 0, tests: 2, testsWithoutUnit: 1, findings: { fail: 1, warn: 0, info: 0 } },
  files: [
    { path: "src/clock.ts", class: "pure" },
    { path: "src/quest.ts", class: "pure" },
  ],
};

describe("renderDocs", () => {
  const files = new Map(renderDocs(report).files.map((f) => [f.path, f.content]));
  test("one page per source file with what / why / how, plus index and ports", () => {
    expect([...files.keys()].sort()).toEqual(["index.md", "ports.md", "src/clock.md", "src/quest.md"]);
    const page = files.get("src/quest.md") ?? "";
    expect(page).toContain("`Quest#complete(id: string | number): Promise<void>`");
    expect(page).toContain("### Why\n\nBecause reasons.");
    // pipes in table cells are escaped
    expect(page).toContain("| `id` | `string \\| number` | quest id |");
    expect(page).toContain("Throws: `NotFoundError`  ");
    expect(page).toContain("Side effects: `deps.quests`  ");
    // provenance shows introduced → last changed
    expect(page).toContain("Since: abcdef0 (PR 7) → fedcba9  ");
    expect(page).toContain("| `QuestRepository` | `save` | 2 |");
    expect(page).toContain("Calls public operations: [`isWithinPeriod`](#iswithinperiod)");
    expect(page).toContain("### Tests\n\n- Quest › completes — tests/q.test.ts:3\n");
    // only tests that call the unit are listed
    expect(page).not.toContain("later");
    expect(page).not.toContain("Guarantee");
    expect(files.get("src/clock.md")).toContain("`interface Clock`");
    expect(files.get("src/clock.md")).not.toContain("How it runs");
    expect(files.get("index.md")).toContain("| Unit | Tests | File |");
    expect(files.get("index.md")).toContain("| [`Quest#complete`](src/quest.md#questcomplete) | 1 | src/quest.ts |");
    expect(files.get("index.md")).toContain("| [`Clock`](src/clock.md#clock) | 0 | src/clock.ts |");
    expect(files.get("ports.md")).toContain("## Clock\n\nTime.  \nsrc/clock.ts:1\n\nMembers: `now`");
  });

  test("without ports, ports.md says none is declared", () => {
    const none = renderDocs({ ...report, ports: [] }).files.find((f) => f.path === "ports.md");
    expect(none?.content).toContain("_None declared with `@port`._");
  });
});

describe("reporters", () => {
  test("step summary has the counts table and the findings table", () => {
    const md = renderStepSummary(report);
    expect(md).toContain("| Units | Without test | Tests | Calling no unit |");
    expect(md).toContain("| 2 | 0 | 2 | 1 |");
    expect(md).toContain("| ❌ | `doc-throws` | src/quest.ts:10 |");
    expect(md).not.toContain("Guarantee");
  });
  test("SARIF 2.1.0 with one rule per rule id and a location per finding", () => {
    const sarif = toSarif(report);
    const run = (sarif["runs"] as Array<Record<string, unknown>>)[0] ?? {};
    const driver = (run["tool"] as { driver: { rules: Array<{ id: string }> } }).driver;
    expect(driver.rules.map((r) => r.id)).toEqual(["doc-throws"]);
    const results = run["results"] as Array<Record<string, unknown>>;
    expect(results).toHaveLength(1);
    expect(results[0]?.["level"]).toBe("error");
    expect(JSON.stringify(results[0])).toContain('"startLine":10');
    expect(results[0]?.["properties"]).toEqual({ unit: "Quest#complete" });
  });
});
