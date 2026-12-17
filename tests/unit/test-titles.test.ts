import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "../../src/config/schema.ts";
import { extractTests } from "../../src/extract/tests/index.ts";
import { workDir } from "../helpers/paths.ts";

describe("extractTests", () => {
  test("records the describe titles and the case title, and recognises todo/skip/each", () => {
    const dir = workDir("titles");
    const file = join(dir, "quest.test.ts");
    writeFileSync(
      file,
      `
describe("QuestUseCase", () => {
  describe("method createQuest()", () => {
    test("正常系: saved", () => {});
    test.todo("異常系: duplicate slug");
    it.skip("other ports untouched", () => {});
    test.each([1, 2])("atomic k=%s", () => {});
  });
});
describe("addMoney", () => {
  test("adds", () => {});
});
`,
    );
    const config = defineConfig({ root: dir, tests: { include: ["*.test.ts"] } });
    const { cases } = extractTests({ ...config, root: dir }, [file]);
    expect(cases.map((t) => [t.titles, t.status, t.line])).toEqual([
      [["QuestUseCase", "method createQuest()", "正常系: saved"], "test", 4],
      [["QuestUseCase", "method createQuest()", "異常系: duplicate slug"], "todo", 5],
      [["QuestUseCase", "method createQuest()", "other ports untouched"], "skip", 6],
      [["QuestUseCase", "method createQuest()", "atomic k=%s"], "each", 7],
      [["addMoney", "adds"], "test", 11],
    ]);
    expect(cases.find((t) => t.status === "todo")?.hasBody).toBe(false);
    // without call linking, no test calls anything
    expect(cases.every((t) => t.calls.length === 0)).toBe(true);
  });

  test("playwright adapter reads test.describe and ignores it as a test", () => {
    const dir = workDir("pw");
    const file = join(dir, "flow.spec.ts");
    writeFileSync(
      file,
      `test.describe("Checkout", () => { test.describe("placeOrder", () => { test("shows confirmation", async () => {}); }); });`,
    );
    const config = defineConfig({ root: dir, tests: { adapter: "playwright", include: ["*.spec.ts"] } });
    const { cases } = extractTests({ ...config, root: dir }, [file], "playwright");
    expect(cases.map((t) => t.titles)).toEqual([["Checkout", "placeOrder", "shows confirmation"]]);
  });

  test("optional frozen-requirement header ids are opaque strings", () => {
    const dir = workDir("req");
    const file = join(dir, "x.test.ts");
    writeFileSync(file, `// @requirement 01J9ZK3Q8W7R2M5N6P7Q8R9S0T\ntest("y", () => {});`);
    const on = defineConfig({ root: dir, requirementHeader: { enabled: true } });
    expect(extractTests({ ...on, root: dir }, [file]).cases[0]?.requirementIds).toEqual(["01J9ZK3Q8W7R2M5N6P7Q8R9S0T"]);
    const off = defineConfig({ root: dir });
    expect(extractTests({ ...off, root: dir }, [file]).cases[0]?.requirementIds).toEqual([]);
  });
});
