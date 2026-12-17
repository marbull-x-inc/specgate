import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import { workDir } from "../helpers/paths.ts";

/** Regression tests for the issues found in the first adoption (marbull-x-inc/specgate#4 … #9). */

function project(files: Record<string, string>): string {
  const dir = workDir("feedback");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts"],
    }),
  );
  mkdirSync(join(dir, "src"), { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, "src", name), content);
  return dir;
}

async function reportOf(dir: string, overrides: ConfigInput = {}) {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

describe("#9 rough edges", () => {
  test("surface.operationPattern limits which operations are units", async () => {
    const dir = project({
      "uc.ts": `
export class Uc {
  /** Runs. */
  run(): number { return 1; }
  other(): number { return 2; }
}
export function helperFn(): number { return 3; }
`,
    });
    const all = await reportOf(dir);
    expect(all.units.map((u) => u.id).sort()).toEqual(["Uc#other", "Uc#run", "helperFn"]);
    const narrowed = await reportOf(dir, {
      surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported", operationPattern: "^run$" },
    });
    expect(narrowed.units.map((u) => u.id)).toEqual(["Uc#run"]);
    // operations outside the pattern are not units, so no rule reports them
    expect(narrowed.findings.filter((f) => f.unit === "Uc#other" || f.unit === "helperFn")).toEqual([]);
  });
});
