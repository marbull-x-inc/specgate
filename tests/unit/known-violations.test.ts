import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { defineConfig } from "../../src/config/schema.ts";
import { workDir } from "../helpers/paths.ts";

function project(): string {
  const dir = workDir("known");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", types: [] } }),
  );
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(
    join(dir, "src", "fmt.ts"),
    `/** Formats a duration. */
export function fmt(ms: number, options: { long: boolean }): string {
  return options.long ? String(ms) : String(Math.round(ms));
}
`,
  );
  return dir;
}

function configFor(dir: string, adapter: "bun" | "vitest") {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"], adapter },
  });
  return { ...config, root: dir };
}

describe("expected failures", () => {
  for (const [adapter, call] of [
    ["bun", "test.failing"],
    ["vitest", "test.fails"],
  ] as const) {
    test(`${call} is status "failing"`, async () => {
      const dir = project();
      writeFileSync(
        join(dir, "tests", "fmt.test.ts"),
        `import { fmt } from "../src/fmt.ts";\n${call}("-1.5 rounds like 1.5", () => { expect(fmt(-1.5, { long: false })).toBe("-2"); });\n`,
      );
      const { report } = await analyze(configFor(dir, adapter), { provenance: false, baseline: null });
      expect(report.tests.map((t) => [t.titles, t.status])).toEqual([[["-1.5 rounds like 1.5"], "failing"]]);
    });
  }
});
