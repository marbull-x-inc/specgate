import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { main } from "../../src/cli.ts";
import type { Report } from "../../src/ir/schema.ts";

/**
 * `check --out <dir>` writes the report to `<dir>`, so the next `check --out <dir>` must read its
 * default baseline from there too, not from `output.dir`. The projects live outside this
 * repository so that its own `.git` is not found.
 */
function write(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

const BOTH = `/** Returns one. */
export function one(): number {
  return 1;
}

/** Returns two. */
export function two(): number {
  return 2;
}
`;
const ONE = `/** Returns one. */
export function one(): number {
  return 1;
}
`;

function config(collectionLimit: number): string {
  return JSON.stringify({
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    decisions: { collectionLimit },
  });
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "specgate-out-baseline-"));
  write(dir, {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts", "tests/**/*.ts"],
    }),
    "specgate.config.json": config(500),
    "src/numbers.ts": BOTH,
  });
  return dir;
}

async function check(dir: string, ...args: string[]): Promise<void> {
  await main(["check", "--no-provenance", ...args, "--cwd", dir]);
}

function findings(dir: string, out: string, rule: string): Report["findings"] {
  const report: Report = JSON.parse(readFileSync(join(dir, out, "report.json"), "utf8"));
  return report.findings.filter((f) => f.rule === rule);
}

describe("check --out and the default baseline", () => {
  test("a unit removed between two runs with the same --out is operation-removed", async () => {
    const dir = project();
    await check(dir, "--out", "build/sg");
    write(dir, { "src/numbers.ts": ONE });
    await check(dir, "--out", "build/sg");
    expect(findings(dir, "build/sg", "operation-removed").map((f) => [f.message.split(" ")[0], f.severity])).toEqual([
      ["two", "fail"],
    ]);
    expect(existsSync(join(dir, ".specgate"))).toBe(false);
  });

  test("a report under --out written with another config is baseline-stale, and names that file", async () => {
    const dir = project();
    await check(dir, "--out", "build/sg");
    write(dir, { "src/numbers.ts": ONE, "specgate.config.json": config(50) });
    await check(dir, "--out", "build/sg");
    expect(findings(dir, "build/sg", "baseline-stale").map((f) => f.file)).toEqual(["build/sg/report.json"]);
    expect(findings(dir, "build/sg", "operation-removed").map((f) => f.severity)).toEqual(["warn"]);
  });

  test("an explicit --baseline wins over the report under --out", async () => {
    const dir = project();
    await check(dir, "--out", "before");
    write(dir, { "src/numbers.ts": ONE });
    // Leaves build/sg/report.json without `two`: as the default baseline it would hide the removal.
    await check(dir, "--out", "build/sg");
    await check(dir, "--out", "build/sg", "--baseline", "before/report.json");
    expect(findings(dir, "build/sg", "operation-removed").map((f) => f.message.split(" ")[0])).toEqual(["two"]);
    expect(findings(dir, "build/sg", "baseline-stale")).toEqual([]);
  });
});
