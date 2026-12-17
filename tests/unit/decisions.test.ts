import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { defineConfig } from "../../src/config/schema.ts";
import { workDir } from "../helpers/paths.ts";

function project(source: string): string {
  const dir = workDir("decisions");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts"],
    }),
  );
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "duration.ts"), source);
  return dir;
}

async function reportOf(dir: string) {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

const SOURCE = `
const SECOND = 1000;
const DAY = SECOND * 86400;
const WEEK_MS = DAY * 7;

function unitOf(ms: number): string {
  if (ms >= WEEK_MS) return "week";
  return "day";
}

/** Labels a duration. */
export function label(ms: number, kind: string): string {
  if (typeof kind === "string" && kind === "__proto__") return "";
  if (ms === 0 || ms < 1) return "none";
  return unitOf(ms);
}

class NotFoundError extends Error {}

/** Finds an item. */
export function find(id: string): NotFoundError | boolean {
  if (id.length === 0) return new NotFoundError("Item missing");
  return typeof id === "string" && "length" in Object(id);
}

/** Labels a duration with a fixed kind. */
export function caller(ms: number): string {
  return label(ms, "x");
}
`;

describe("decision extraction", () => {
  test("collects boundaries, constants, outputs and matches through local helpers", async () => {
    const report = await reportOf(project(SOURCE));
    const label = report.units.find((u) => u.id === "label");
    const summary = (label?.decisions ?? []).map((d) => `${d.kind}:${d.values.join(",")}:${d.names.join(",")}`);
    expect(summary).toContain("match:__proto__:");
    expect(summary).toContain("boundary:604800000:WEEK_MS");
    expect(summary).toContain("constant:604800000:WEEK_MS");
    expect(summary).toContain("constant:86400000:DAY");
    expect(summary).toContain("constant:1000:SECOND");
    expect(summary).toContain("output:week:");
    expect(summary).toContain("output:none:");
    // 0, 1 and typeof checks are not decisions
    expect(summary.some((s) => s.startsWith("match:0") || s.startsWith("boundary:1:") || s === "match:string:")).toBe(
      false,
    );
  });
});

describe("decision outputs", () => {
  test("error messages and the operands of a test are not outputs", async () => {
    const report = await reportOf(project(SOURCE));
    expect(report.units.find((u) => u.id === "find")?.decisions).toEqual([]);
  });
});
