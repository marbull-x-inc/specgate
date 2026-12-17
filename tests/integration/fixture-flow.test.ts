import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { zReport } from "../../scripts/ir-schema.zod.ts";
import { main } from "../../src/cli.ts";
import { RULE_IDS } from "../../src/config/schema.ts";
import type { Report } from "../../src/ir/schema.ts";
import { EXAMPLE_SHOP, workDir } from "../helpers/paths.ts";

/**
 * The whole workflow on a repository that shares nothing with any particular company:
 * flat `src/`, jest, English prose, tests already written. If a repo-specific assumption leaks
 * into the core, this is where it shows. The example's content may change, so the assertions are
 * about properties every run must have, not about particular findings.
 */
const repo = join(workDir("flow"), "shop");

function git(args: string[]): string {
  const r = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd: repo,
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}

function run(...args: string[]): Promise<number> {
  return main([...args, "--cwd", repo]);
}

function read(rel: string): string {
  return readFileSync(join(repo, rel), "utf8");
}

function readReport(): Report {
  const report: Report = JSON.parse(read(".specgate/report.json"));
  zReport.parse(report);
  return report;
}

let config = "";

beforeAll(() => {
  // A report left in the example by a local run would be read as the baseline; leave it out.
  cpSync(EXAMPLE_SHOP, repo, { recursive: true, filter: (src) => !src.split(/[\\/]/).includes(".specgate") });
  config = read("specgate.config.ts");
  git(["init", "-q"]);
  git(["add", "-A"]);
  git(["commit", "-qm", "fixture: initial import (#41)"]);
});

describe("init → check → docs", () => {
  test("init writes tsdoc.json and the CI workflow, keeps the existing config", async () => {
    expect(await run("init", "--ci", "--adapter", "jest")).toBe(0);
    expect(JSON.parse(read("tsdoc.json")).extends).toEqual(["@marbull-x-inc/specgate/tsdoc.json"]);
    expect(read(".github/workflows/specgate.yml")).toContain("specgate check");
    expect(read("specgate.config.ts")).toBe(config);
  });

  test("check writes a v2 IR, Step Summary and SARIF; the exit code follows mode and --strict", async () => {
    const code = await run("check");
    const report = readReport();
    expect(report.version).toBe("2");
    const fails = report.summary.findings.fail;
    expect(code).toBe(report.mode === "blocking" && fails > 0 ? 1 : 0);

    // every surface file is classified, and every unit sits in a classified file
    const surface = git(["ls-files", "src"])
      .split("\n")
      .filter((p) => /\.tsx?$/.test(p) && !p.endsWith(".d.ts"));
    const classified = new Map(report.files.map((f) => [f.path, f.class] as const));
    for (const path of surface) expect(classified.has(path)).toBe(true);
    expect(report.units.length).toBeGreaterThan(0);
    for (const u of report.units) expect(classified.get(u.file)).toBe(u.fileClass);

    // the summary agrees with the lists it summarises
    expect(report.summary.units).toBe(report.units.length);
    expect(report.summary.tests).toBe(report.tests.length);
    for (const severity of ["fail", "warn", "info"] as const)
      expect(report.summary.findings[severity]).toBe(
        report.findings.filter((f) => f.severity === severity && !f.accepted).length,
      );

    // tests link to units by calling them
    const testIds = new Set(report.tests.map((t) => `${t.file}:${t.line}`));
    const unitIds = new Set(report.units.map((u) => u.id));
    for (const u of report.units) for (const t of u.tests ?? []) expect(testIds.has(t)).toBe(true);
    for (const t of report.tests) for (const id of t.calls) expect(unitIds.has(id)).toBe(true);
    expect(report.units.some((u) => (u.tests ?? []).length > 0)).toBe(true);

    // only rules that exist are reported
    const known = new Set<string>(RULE_IDS);
    for (const f of report.findings) expect(known.has(f.rule)).toBe(true);

    // provenance from git: introduced by the fixture commit, PR parsed from the subject
    for (const u of report.units) expect(u.provenance?.introduced?.pr).toBe("41");
    expect(report.findings.filter((f) => f.rule === "baseline-stale")).toEqual([]);

    expect(read(".specgate/summary.md")).toContain("| Units | Without test | Tests | Calling no unit |");
    const sarif = JSON.parse(read(".specgate/report.sarif"));
    expect(sarif.runs[0].results.length).toBe(report.findings.length);
    expect(await run("check", "--strict")).toBe(fails > 0 ? 1 : 0);
  });

  test("docs renders a page per surface file with units, plus index and ports", async () => {
    expect(await run("docs")).toBe(0);
    const report = readReport();
    for (const file of new Set(report.units.map((u) => u.file))) {
      const page = read(`docs/spec/${file.replace(/\.tsx?$/, "")}.md`);
      for (const u of report.units.filter((x) => x.file === file)) expect(page).toContain(`## ${u.id}`);
    }
    const index = read("docs/spec/index.md");
    for (const u of report.units) expect(index).toContain(`\`${u.id}\``);
    expect(existsSync(join(repo, "docs/spec/ports.md"))).toBe(true);
    expect(existsSync(join(repo, "docs/spec/vocabulary.md"))).toBe(false);
  });
});
