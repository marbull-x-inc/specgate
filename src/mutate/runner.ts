/**
 * Value-mutant runner (docs/design/0004-value-mutants.md), behind `specgate mutate run`. It is
 * the only code in specgate that runs the project's tests; every other command stays static.
 *
 * Applies each change of `specgate mutants` (`.specgate/mutants.json`) one at a time, with
 * `// @ts-nocheck` prepended to the changed file as Stryker does, runs the test command,
 * restores the file and writes a mutation-testing-report-schema v2 report (`mutatorName:
 * "Value"`) that `mutation.report` reads next to Stryker's.
 *
 * Usage:
 *
 *   specgate mutate run --command "npx vitest run {files}" \
 *     [--mutants .specgate/mutants.json] [--stryker reports/mutation/mutation.json] \
 *     [--out reports/mutation/value.json] [--root .] [--cwd .] [--concurrency 1] [--timeout-ms <n>]
 *
 * `--cwd` is where the command runs, relative to `--root` (a package of a monorepo); selected test
 * files are passed relative to it. Each distinct selection is run once without any change first;
 * one that fails falls back to the whole suite.
 *
 * With `--stryker`, only the test files that cover the site (from `coveredBy` of the innermost
 * Stryker mutant whose location contains it) are run: they replace `{files}` in the command, or
 * are appended to it. Otherwise the whole command runs.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

export interface ValueMutant {
  id: string;
  unit: string;
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  start: number;
  end: number;
  kind: string;
  original: string;
  replacement: string;
  description: string;
  /** The code that runs the site, with the callers of each piece when traced (specgate mutants) */
  readers?: Reader[];
  /** Constants or collections the site is written in */
  names?: string[];
  /** Test files that reference the site's constant directly */
  tests?: string[];
}

export interface Reader {
  file: string;
  line: number;
  endLine: number;
  callers?: Reader[];
}

export interface ValueMutantList {
  schemaVersion: string;
  files: Record<string, { sha256: string }>;
  mutants: ValueMutant[];
}

export type Status = "Killed" | "Survived" | "Timeout" | "NoCoverage" | "Ignored";

export interface RunResult {
  mutant: ValueMutant;
  status: Status;
  statusReason?: string;
  coveredBy?: string[];
  durationMs: number;
}

/** Which tests to run for a site: all of them, none (no test reaches it), or these test files. */
export type Selection = { all: true } | { none: true } | { files: string[]; tests: string[] };

interface StrykerMutant {
  file: string;
  start: { line: number; column: number };
  end: { line: number; column: number };
  coveredBy?: string[];
  static: boolean;
}

export interface StrykerCoverage {
  mutants: Map<string, StrykerMutant[]>;
  /** Test id → test file, relative to root */
  testFile: Map<string, string>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValueMutant(v: unknown): v is ValueMutant {
  return (
    isRecord(v) &&
    typeof v["id"] === "string" &&
    typeof v["unit"] === "string" &&
    typeof v["file"] === "string" &&
    ["line", "column", "endLine", "endColumn", "start", "end"].every((k) => typeof v[k] === "number") &&
    typeof v["kind"] === "string" &&
    typeof v["original"] === "string" &&
    typeof v["replacement"] === "string" &&
    typeof v["description"] === "string"
  );
}

/** The shape `specgate mutants` writes; enough of it to apply and report each change. */
export function isValueMutantList(v: unknown): v is ValueMutantList {
  return (
    isRecord(v) &&
    typeof v["schemaVersion"] === "string" &&
    isRecord(v["files"]) &&
    Array.isArray(v["mutants"]) &&
    v["mutants"].every(isValueMutant)
  );
}

function toPosix(p: string): string {
  return p.split(sep).join("/");
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Reads `coveredBy` and `testFiles` from a Stryker (mutation-testing-report-schema) report. */
export function readStrykerCoverage(path: string, root: string): StrykerCoverage {
  const report: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(report) || !isRecord(report["files"])) throw new Error(`${path} is not a mutation report`);
  const base = typeof report["projectRoot"] === "string" ? resolve(root, report["projectRoot"]) : root;
  const rel = (p: string): string => toPosix(relative(root, isAbsolute(p) ? p : resolve(base, p)));
  const mutants = new Map<string, StrykerMutant[]>();
  for (const [file, entry] of Object.entries(report["files"])) {
    if (!isRecord(entry) || !Array.isArray(entry["mutants"])) continue;
    const list: StrykerMutant[] = [];
    for (const m of entry["mutants"]) {
      if (!isRecord(m) || !isRecord(m["location"])) continue;
      const loc = m["location"];
      const s = loc["start"];
      const e = loc["end"];
      if (!isRecord(s) || !isRecord(e)) continue;
      const coveredBy = Array.isArray(m["coveredBy"]) ? m["coveredBy"].map(String) : undefined;
      list.push({
        file: rel(file),
        start: { line: Number(s["line"]), column: Number(s["column"]) },
        end: { line: Number(e["line"]), column: Number(e["column"]) },
        ...(coveredBy ? { coveredBy } : {}),
        static: m["static"] === true,
      });
    }
    mutants.set(rel(file), list);
  }
  const testFile = new Map<string, string>();
  if (isRecord(report["testFiles"]))
    for (const [file, entry] of Object.entries(report["testFiles"])) {
      if (!isRecord(entry) || !Array.isArray(entry["tests"])) continue;
      for (const t of entry["tests"])
        if (isRecord(t) && t["id"] !== undefined) testFile.set(String(t["id"]), rel(file));
    }
  return { mutants, testFile };
}

function before(a: { line: number; column: number }, b: { line: number; column: number }): boolean {
  return a.line < b.line || (a.line === b.line && a.column <= b.column);
}

/**
 * The tests that can reach a site.
 *
 * 1. Those covering the innermost Stryker mutant whose location contains it: a test that reaches
 *    the site entered that mutant's code.
 * 2. When there is none, or it is static (module-level code, which Stryker does not track per
 *    test): those covering the code that reads the site (`readers`, every function of the program
 *    that references its constant), plus the test files that reference the constant directly
 *    (`tests`). Each reader must lie in a file of the Stryker report and hold a non-static mutant
 *    with coverage, or nothing is known about who runs it.
 * 3. Otherwise, all tests.
 */
export function selectTests(m: ValueMutant, coverage: StrykerCoverage | undefined): Selection {
  if (!coverage) return { all: true };
  const start = { line: m.line, column: m.column };
  const end = { line: m.endLine, column: m.endColumn };
  const containing = (coverage.mutants.get(m.file) ?? [])
    .filter((s) => before(s.start, start) && before(end, s.end))
    .sort((a, b) => a.end.line - a.start.line - (b.end.line - b.start.line) || a.end.column - b.end.column);
  const inner = containing[0];
  if (inner && !inner.static && inner.coveredBy !== undefined) {
    if (inner.coveredBy.length === 0) return { none: true };
    return filesOf(inner.coveredBy, coverage) ?? { all: true };
  }
  if (!m.readers || m.readers.length === 0) return { all: true };
  const tests = new Set<string>();
  for (const r of m.readers) {
    const covered = testsRunning(r, coverage, 0);
    if (!covered) return { all: true };
    for (const id of covered) tests.add(id);
  }
  const byTests = filesOf([...tests].sort(), coverage);
  if (!byTests) return { all: true };
  const files = [...new Set([...byTests.files, ...(m.tests ?? [])])].sort();
  if (files.length === 0) return { none: true };
  return { files, tests: byTests.tests };
}

/**
 * The tests that run a reader: those covering a non-static mutant inside it, or, when the report
 * has none there (the reader is outside the report, or Stryker marked it static), the tests that
 * run each of its callers. `undefined` when that cannot be told.
 */
function testsRunning(r: Reader, coverage: StrykerCoverage, depth: number): Set<string> | undefined {
  const inReader = (coverage.mutants.get(r.file) ?? []).filter(
    (s) => !s.static && s.coveredBy !== undefined && s.start.line >= r.line && s.end.line <= r.endLine,
  );
  if (inReader.length > 0) {
    const out = new Set<string>();
    for (const s of inReader) for (const id of s.coveredBy ?? []) out.add(id);
    return out;
  }
  if (!r.callers || depth > 5) return undefined;
  const out = new Set<string>();
  for (const c of r.callers) {
    const covered = testsRunning(c, coverage, depth + 1);
    if (!covered) return undefined;
    for (const id of covered) out.add(id);
  }
  return out;
}

/** The test files of these test ids, or `undefined` when one has no file in the report. */
function filesOf(
  tests: readonly string[],
  coverage: StrykerCoverage,
): { files: string[]; tests: string[] } | undefined {
  const files = new Set<string>();
  for (const id of tests) {
    const f = coverage.testFile.get(id);
    if (f === undefined) return undefined;
    files.add(f);
  }
  return { files: [...files].sort(), tests: [...tests] };
}

/** The command with `{files}` replaced (or the files appended). An empty list runs everything. */
export function commandFor(command: string, files: readonly string[]): string {
  const quoted = files.map((f) => `'${f.replace(/'/g, "'\\''")}'`).join(" ");
  if (command.includes("{files}")) return command.replace("{files}", quoted);
  return quoted ? `${command} ${quoted}` : command;
}

/** The file's text with the change applied and `// @ts-nocheck` prepended (after a shebang). */
export function mutatedText(text: string, m: ValueMutant): string {
  const changed = text.slice(0, m.start) + m.replacement + text.slice(m.end);
  if (changed.startsWith("#!")) {
    const nl = changed.indexOf("\n");
    return `${changed.slice(0, nl + 1)}// @ts-nocheck\n${changed.slice(nl + 1)}`;
  }
  return `// @ts-nocheck\n${changed}`;
}

function runCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((done) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }, timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      done({ code, timedOut });
    });
    child.on("error", () => {
      clearTimeout(timer);
      done({ code: 127, timedOut });
    });
  });
}

/** Copies the project for a worker; `node_modules` directories are symlinked, `.git` is skipped. */
function makeSandbox(root: string, target: string): void {
  mkdirSync(target, { recursive: true });
  const walk = (from: string, to: string): void => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".stryker-tmp") continue;
      const src = join(from, entry.name);
      const dst = join(to, entry.name);
      if (entry.name === "node_modules" && entry.isDirectory()) symlinkSync(src, dst, "dir");
      else if (entry.isDirectory()) {
        mkdirSync(dst);
        walk(src, dst);
      } else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(src), dst);
      else cpSync(src, dst);
    }
  };
  walk(root, target);
}

export interface RunOptions {
  root: string;
  command: string;
  /** Directory the command runs in, relative to root; selected test files are passed relative to it */
  cwd?: string;
  coverage?: StrykerCoverage;
  concurrency?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

/**
 * Runs every mutant of the list.
 * @returns One result per mutant, in list order, and the duration of the first, unmutated run.
 */
export async function runValueMutants(
  list: ValueMutantList,
  options: RunOptions,
): Promise<{ results: RunResult[]; baselineMs: number }> {
  const root = resolve(options.root);
  const log = options.log ?? (() => {});
  const texts = new Map<string, string>();
  const stale = new Map<string, string>();
  for (const [file, { sha256 }] of Object.entries(list.files)) {
    const path = join(root, file);
    if (!existsSync(path)) {
      stale.set(file, "file not found");
      continue;
    }
    const text = stripBom(readFileSync(path, "utf8"));
    if (createHash("sha256").update(text).digest("hex") !== sha256)
      stale.set(file, "the file changed after `specgate mutants`");
    texts.set(file, text);
  }

  const t0 = Date.now();
  const cwd = options.cwd ?? ".";
  const baseline = await runCommand(commandFor(options.command, []), join(root, cwd), 30 * 60_000);
  const baselineMs = Date.now() - t0;
  if (baseline.code !== 0) throw new Error(`the test command fails before any change (exit ${baseline.code})`);
  // As Stryker: the run's own time × 1.5 + 5 s; for a selection, the time of its unchanged run.
  // Alone (or with concurrency 1), as Stryker: net time × 1.5 + 5 s. While runs share the machine,
  // looser (× 3 + 10 s): a timeout there is only a reason to run the mutant again alone.
  const timeoutFor = (netMs: number, shared: boolean): number =>
    options.timeoutMs ?? Math.round(shared ? netMs * 3 + 10_000 : netMs * 1.5 + 5_000);
  // The unchanged run of a selection gets the whole suite's loose limit: it must not time out.
  const timeoutMs = timeoutFor(baselineMs, true);
  log(`baseline run ${baselineMs} ms; whole-suite timeout ${timeoutFor(baselineMs, false)} ms alone`);

  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  const sandboxBase = concurrency > 1 ? mkdtempSync(join(tmpdir(), "value-mutants-")) : undefined;
  const workers = Array.from({ length: concurrency }, (_, i) => {
    if (!sandboxBase) return root;
    const dir = join(sandboxBase, `sandbox-${i}`);
    makeSandbox(root, dir);
    return dir;
  });

  // Restore every file a worker changed, also on an interrupt.
  const dirty = new Map<string, string>();
  const restoreAll = (): void => {
    for (const [path, text] of dirty) writeFileSync(path, text);
    dirty.clear();
  };
  const onSignal = (): void => {
    restoreAll();
    if (sandboxBase) rmSync(sandboxBase, { recursive: true, force: true });
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const results: RunResult[] = new Array(list.mutants.length);
  let next = 0;
  // Runs of the whole command go one at a time: a test runner already spreads one run over every
  // core, so several at once only make each slower (and past the timeout). Runs of selected test
  // files stay parallel.
  let wholeRun: Promise<void> = Promise.resolve();
  const exclusive = async <T>(task: () => Promise<T>): Promise<T> => {
    const previous = wholeRun;
    let release = (): void => {};
    wholeRun = new Promise((r) => {
      release = r;
    });
    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  };
  const work = async (dir: string): Promise<void> => {
    for (;;) {
      const index = next++;
      const m = list.mutants[index];
      if (!m) return;
      const startedAt = Date.now();
      const result = await runOne(m, dir);
      results[index] = { ...result, mutant: m, durationMs: Date.now() - startedAt };
      log(`${m.id} ${result.status.padEnd(10)} ${m.file}:${m.line} ${m.description}`);
    }
  };
  // Each distinct selection is run once without any change, in a clean directory.
  const verified = new Map<string, Promise<{ ok: boolean; ms: number }>>();
  const verify = (files: readonly string[], dir: string): Promise<{ ok: boolean; ms: number }> => {
    const key = files.join("\n");
    let done = verified.get(key);
    if (!done) {
      const startedAt = Date.now();
      done = runCommand(commandFor(options.command, files), join(dir, cwd), timeoutMs).then((r) => ({
        ok: r.code === 0 && !r.timedOut,
        ms: Date.now() - startedAt,
      }));
      verified.set(key, done);
    }
    return done;
  };
  const runOne = async (
    m: ValueMutant,
    dir: string,
    alone = false,
  ): Promise<Omit<RunResult, "mutant" | "durationMs">> => {
    const reason = stale.get(m.file);
    if (reason) return { status: "Ignored", statusReason: reason };
    const text = texts.get(m.file);
    if (text === undefined) return { status: "Ignored", statusReason: "file not listed" };
    if (text.slice(m.start, m.end) !== m.original)
      return { status: "Ignored", statusReason: "the original text is not at the listed offsets" };
    const selection = selectTests(m, options.coverage);
    if ("none" in selection) return { status: "NoCoverage", statusReason: "no test covers the site", coveredBy: [] };
    // Selected files, relative to where the command runs. A selection that fails without any
    // change (a file the runner cannot find, a file that fails alone) falls back to the whole
    // suite, so a broken run is never read as a kill.
    let files = "files" in selection ? selection.files.map((f) => toPosix(relative(cwd, f))) : [];
    const check = files.length > 0 ? await verify(files, dir) : undefined;
    const selectionWorks = check?.ok ?? true;
    if (!selectionWorks) files = [];
    const shared = concurrency > 1 && !alone;
    const runTimeout = timeoutFor(check?.ok ? check.ms : baselineMs, shared);
    const path = join(dir, m.file);
    const original = readFileSync(path, "utf8");
    dirty.set(path, original);
    try {
      writeFileSync(path, mutatedText(text, m));
      const run = (): Promise<{ code: number | null; timedOut: boolean }> =>
        runCommand(commandFor(options.command, files), join(dir, cwd), runTimeout);
      const { code, timedOut } = alone || files.length > 0 ? await run() : await exclusive(run);
      const coveredBy =
        "files" in selection && selectionWorks
          ? { coveredBy: selection.tests }
          : !selectionWorks
            ? { statusReason: "the selected tests fail without the change; the whole suite ran" }
            : {};
      if (timedOut)
        return { status: "Timeout", ...(alone ? { statusReason: "timed out on its own" } : {}), ...coveredBy };
      return code === 0
        ? { status: "Survived", ...coveredBy }
        : { status: "Killed", statusReason: `exit ${code}`, ...coveredBy };
    } finally {
      writeFileSync(path, original);
      dirty.delete(path);
    }
  };

  try {
    await Promise.all(workers.map(work));
    // A run that timed out while other runs shared the machine is run again on its own: only a
    // second timeout, with no other run competing for the cores, is reported as Timeout.
    if (concurrency > 1)
      for (const [index, r] of results.entries()) {
        if (r?.status !== "Timeout") continue;
        const startedAt = Date.now();
        const again = await runOne(r.mutant, workers[0] ?? root, true);
        results[index] = { ...again, mutant: r.mutant, durationMs: Date.now() - startedAt };
        log(`${r.mutant.id} ${again.status.padEnd(10)} (rerun alone) ${r.mutant.file}:${r.mutant.line}`);
      }
  } finally {
    restoreAll();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (sandboxBase) rmSync(sandboxBase, { recursive: true, force: true });
  }
  return { results, baselineMs };
}

/** A mutation-testing-report-schema v2 report of the results. */
export function toReport(results: readonly RunResult[], root: string): Record<string, unknown> {
  const files: Record<string, { language: string; source: string; mutants: unknown[] }> = {};
  for (const r of results) {
    const m = r.mutant;
    let entry = files[m.file];
    if (!entry) {
      entry = {
        language: /\.[cm]?tsx?$/.test(m.file) ? "typescript" : "javascript",
        source: existsSync(join(root, m.file)) ? readFileSync(join(root, m.file), "utf8") : "",
        mutants: [],
      };
      files[m.file] = entry;
    }
    entry.mutants.push({
      id: m.id,
      mutatorName: "Value",
      // The description, so a finding and an `@acceptFinding mutant-survived Value:"…"` quote it.
      replacement: m.description,
      description: m.description,
      location: { start: { line: m.line, column: m.column }, end: { line: m.endLine, column: m.endColumn } },
      status: r.status,
      ...(r.statusReason !== undefined ? { statusReason: r.statusReason } : {}),
      ...(r.coveredBy !== undefined ? { coveredBy: r.coveredBy } : {}),
      duration: r.durationMs,
    });
  }
  return { schemaVersion: "2", thresholds: { high: 80, low: 60 }, projectRoot: root, files };
}

export async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      mutants: { type: "string", default: ".specgate/mutants.json" },
      command: { type: "string" },
      stryker: { type: "string" },
      out: { type: "string", default: "reports/mutation/value.json" },
      root: { type: "string", default: "." },
      cwd: { type: "string", default: "." },
      concurrency: { type: "string", default: "1" },
      "timeout-ms": { type: "string" },
      only: { type: "string" },
    },
  });
  if (!values.command) {
    process.stderr.write("value-mutants: --command is required\n");
    return 2;
  }
  const root = resolve(values.root);
  const listPath = resolve(root, values.mutants);
  const list: unknown = JSON.parse(readFileSync(listPath, "utf8"));
  if (!isValueMutantList(list)) throw new Error(`${listPath} is not a specgate mutants list`);
  if (values.only) {
    const only = new Set(values.only.split(","));
    list.mutants = list.mutants.filter((m) => only.has(m.id));
  }
  const coverage = values.stryker ? readStrykerCoverage(resolve(root, values.stryker), root) : undefined;
  const t0 = Date.now();
  const { results, baselineMs } = await runValueMutants(list, {
    root,
    command: values.command,
    cwd: values.cwd,
    ...(coverage ? { coverage } : {}),
    concurrency: Number(values.concurrency),
    ...(values["timeout-ms"] ? { timeoutMs: Number(values["timeout-ms"]) } : {}),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const out = resolve(root, values.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(toReport(results, root), null, 2)}\n`);
  const counts = new Map<string, number>();
  for (const r of results) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  process.stdout.write(
    `value-mutants: ${results.length} mutant(s): ${[...counts].map(([s, n]) => `${n} ${s}`).join(", ")}; ` +
      `${Date.now() - t0} ms (baseline run ${baselineMs} ms)\nwrote ${out}\n`,
  );
  return 0;
}
