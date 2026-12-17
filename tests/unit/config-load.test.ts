import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/config/load.ts";
import { dddTs } from "../../src/config/presets/ddd-ts.ts";
import { defineConfig, parseConfig, severityOf } from "../../src/config/schema.ts";
import { workDir } from "../helpers/paths.ts";

describe("defineConfig", () => {
  test("merges presets then the repo config; arrays are replaced, objects merged", () => {
    const config = defineConfig({
      presets: [dddTs],
      surface: { include: ["lib/**/*.ts"] },
      rules: { "unit-no-test": "off" },
    });
    expect(config.surface.include).toEqual(["lib/**/*.ts"]);
    expect(config.surface.exclude).toEqual(dddTs.surface?.exclude ?? []);
    expect(config.surface.mode).toBe("referenced");
    expect(config.tests.include).toEqual(dddTs.tests?.include ?? []);
    expect(severityOf(config, "tsdoc-syntax")).toBe("warn");
    expect(severityOf(config, "unit-no-test")).toBe("off");
    expect(severityOf(config, "pure-package")).toBe("fail");
  });
  test("rejects unknown severities", () => {
    expect(() => defineConfig({ rules: { "unit-no-test": "loud" as never } })).toThrow();
  });
  test("pure is always present, with empty defaults", () => {
    expect(defineConfig({}).pure).toEqual({ allow: {}, random: [], log: [], locators: [] });
  });
  test("keys and rules removed in 0.9 are ignored, not errors", () => {
    const config = parseConfig({
      ids: { pattern: "^G\\d+$" },
      envInputs: { forbid: ["Date.now"] },
      resolve: {},
      surface: { entries: ["src/main.ts"] },
      decisions: { ignore: ["x"] },
      tests: { mirror: { from: "src", to: "tests/unit" }, prefixes: {}, include: ["t/**/*.test.ts"] },
      rules: { "guarantee-no-test": "off", "pure-package": "warn" },
    });
    expect(Object.keys(config)).not.toContain("ids");
    expect(Object.keys(config)).not.toContain("envInputs");
    expect(Object.keys(config.tests).sort()).toEqual(["adapter", "include"]);
    expect(config.tests.include).toEqual(["t/**/*.test.ts"]);
    expect(severityOf(config, "pure-package")).toBe("warn");
  });
});

describe("loadConfig", () => {
  test("without a config file every default applies and root is the cwd", async () => {
    const dir = workDir("cfg-none");
    const { config, path } = await loadConfig(dir);
    expect(path).toBeUndefined();
    expect(config.root).toBe(dir);
    expect(config.mode).toBe("advisory");
  });
  test("reads specgate.config.json", async () => {
    const dir = workDir("cfg-json");
    writeFileSync(join(dir, "specgate.config.json"), JSON.stringify({ mode: "blocking", tests: { adapter: "jest" } }));
    const { config, path } = await loadConfig(dir);
    expect(path).toBe(join(dir, "specgate.config.json"));
    expect(config.mode).toBe("blocking");
    expect(config.tests.adapter).toBe("jest");
  });
  test("reads a TypeScript config that default-exports defineConfig(...)", async () => {
    const dir = workDir("cfg-ts");
    writeFileSync(
      join(dir, "specgate.config.ts"),
      `import { defineConfig } from "@marbull-x-inc/specgate";\nexport default defineConfig({ pure: { random: ["uuid"] } });\n`,
    );
    const { config } = await loadConfig(dir);
    expect(config.pure.random).toEqual(["uuid"]);
  });
  test("an explicit path that does not export an object is an error", async () => {
    const dir = workDir("cfg-bad");
    writeFileSync(join(dir, "weird.config.mjs"), "export default 42;\n");
    await expect(loadConfig(dir, "weird.config.mjs")).rejects.toThrow(/must export a config object/);
  });
});
