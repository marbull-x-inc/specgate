import { expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { main as mutate } from "../../packages/specgate-mutate/src/cli.ts";
import type { Report } from "../../src/ir/schema.ts";
import { PACKAGE_ROOT, workDir } from "../helpers/paths.ts";

/**
 * Design 0005, phase 7, end to end: a baseline on the last commit, a change to one unit, then
 * `scope → specgate-mutate run --only → check`. Only the changed unit is mutated, and its
 * survivors fail the gate.
 */

const WORDS = `export const ARTICLES = ["a", "an", "the"];

export function isKnown(word: string): boolean {
  return ARTICLES.includes(word);
}
`;

const NUMBERS = `export function isBig(n: number): boolean {
  return n > 100;
}
`;

const TESTS = `import { expect, test } from "bun:test";
import { isBig } from "../src/numbers";
import { isKnown } from "../src/words";

test("known", () => {
  expect(isKnown("a")).toBe(true);
});
test("big", () => {
  expect(isBig(1000)).toBe(true);
});
`;

const SPECGATE = [process.execPath, join(PACKAGE_ROOT, "src", "cli.ts")];

function run(dir: string, args: string[]): { code: number; stdout: string } {
  const r = Bun.spawnSync([...SPECGATE, ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, stdout: r.stdout.toString() };
}

function git(dir: string, args: string[]): void {
  const r = Bun.spawnSync(["git", ...args], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

function project(): string {
  const dir = workDir("completeness-flow");
  const files: Record<string, string> = {
    "src/words.ts": WORDS,
    "src/numbers.ts": NUMBERS,
    "tests/all.test.ts": TESTS,
    ".gitignore": ".specgate/\nreports/\n",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts", "tests/**/*.ts"],
    }),
    "specgate.config.json": JSON.stringify({
      surface: { include: ["src/**/*.ts"], mode: "exported" },
      tests: { include: ["tests/**/*.test.ts"] },
      provenance: { enabled: false },
      pure: {},
      mutation: { report: ["reports/mutation/value.json"] },
    }),
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  return dir;
}

async function quietly<T>(body: () => Promise<T>): Promise<T> {
  const out = spyOn(process.stdout, "write").mockImplementation(() => true);
  const err = spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    return await body();
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

test("scope → specgate-mutate → check: only the changed unit is mutated, and its survivors fail", async () => {
  const dir = project();
  // The baseline: a check on the committed code, without a mutation report yet.
  expect(run(dir, ["check"]).code).toBe(0);

  writeFileSync(join(dir, "src/words.ts"), WORDS.replace('"the"]', '"the", "of"]'));
  const scope = JSON.parse(run(dir, ["scope", "--since", "HEAD", "--json"]).stdout) as {
    units: Array<{ id: string }>;
    ranges: string[];
    valueMutants: string[];
  };
  expect(scope.units.map((u) => u.id)).toEqual(["isKnown"]);
  expect(scope.ranges).toEqual(["src/words.ts:1-1", "src/words.ts:3-5"]);
  expect(scope.valueMutants.length).toBeGreaterThan(0);

  const specgate = SPECGATE.map((p) => `'${p}'`).join(" ");
  expect(await quietly(() => mutate(["list", "--root", dir, "--specgate", specgate]))).toBe(0);
  const listed = JSON.parse(readFileSync(join(dir, ".specgate/mutants.json"), "utf8")) as {
    mutants: Array<{ id: string; unit: string }>;
  };
  expect(listed.mutants.some((m) => m.unit === "isBig")).toBe(true);
  expect(
    await quietly(() =>
      mutate([
        "run",
        "--root",
        dir,
        "--only",
        scope.valueMutants.join(","),
        "--command",
        `'${process.execPath}' test`,
        "--concurrency",
        "1",
      ]),
    ),
  ).toBe(0);

  run(dir, ["check"]);
  const report = JSON.parse(readFileSync(join(dir, ".specgate/report.json"), "utf8")) as Report;
  const survived = report.findings.filter((f) => f.rule === "mutant-survived");
  expect(survived.length).toBeGreaterThan(0);
  expect(survived.every((f) => f.unit === "isKnown" && f.severity === "fail")).toBe(true);
  expect(report.units.find((u) => u.id === "isBig")?.mutation).toBeUndefined();
  expect(readFileSync(join(dir, ".specgate/summary.md"), "utf8")).toContain("Completeness by unit");
}, 120_000);
