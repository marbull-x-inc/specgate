// Q2 of benchmark 0004: Timeout / RuntimeError mutants of the recorded Stryker runs, by file class
// and by whether the file has a finding of a section 2 rule.
//
//   node q2.mjs <work-dir>
//
// Reads data/<project>/report.json (this benchmark) and the Stryker summary that 0001 / 0003
// committed. Also checks that each mutant's `original` text is at its position in the patched
// clone, so that positions from the recorded runs still point at the same code.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = dirname(here);
const benchmarks = dirname(bench);
const work = process.argv[2];
if (!work) throw new Error("usage: node q2.mjs <work-dir>");

export const SECTION_2 = new Set([
  "pure-clock",
  "pure-locale",
  "pure-random",
  "pure-env",
  "pure-io-global",
  "pure-timer",
  "pure-log",
  "pure-module-state",
  "pure-hidden-injection",
  "throw-non-error",
  "pure-param-mutation",
  "pure-instance-mutation",
  "call-unresolved",
  "pure-imports-io",
  "imports-composition",
  "pure-package",
  "pure-io-module",
]);
const FROM_0001 = ["ms", "scule", "ufo", "zustand", "mantine-hooks", "ahooks", "hono"];
/** Where Stryker ran, relative to the project root: summary paths are relative to it. */
const STRYKER_CWD = { valibot: "library", "react-hotkeys-hook": "packages/react-hotkeys-hook" };

const total = { mutants: 0, aligned: 0, byClass: {}, inCleanPure: 0 };
const perProject = {};
for (const project of [
  ...FROM_0001,
  "es-toolkit",
  "defu",
  "valibot",
  "cron-parser",
  "neverthrow",
  "jotai",
  "react-hook-form",
  "react-hotkeys-hook",
  "express-rate-limit",
  "cac",
]) {
  const reportPath = join(bench, "data", project, "report.json");
  if (!existsSync(reportPath)) continue;
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const summary = JSON.parse(
    readFileSync(
      join(
        benchmarks,
        FROM_0001.includes(project) ? "0001-oss" : "0003-value-mutants",
        "data",
        project,
        "mutation-summary.json",
      ),
      "utf8",
    ),
  );
  const classOf = new Map(report.files.map((f) => [f.path, f.class]));
  const section2Files = new Set(report.findings.filter((f) => SECTION_2.has(f.rule) && f.file).map((f) => f.file));
  const lines = new Map();
  const textAt = (file, line, column, length) => {
    if (!lines.has(file)) {
      const path = join(work, project, file);
      lines.set(file, existsSync(path) ? readFileSync(path, "utf8").split("\n") : []);
    }
    const all = lines.get(file);
    return all
      .slice(line - 1)
      .join("\n")
      .slice(column - 1, column - 1 + length);
  };
  const rows = [];
  for (const raw of summary.mutants) {
    if (raw.status !== "Timeout" && raw.status !== "RuntimeError") continue;
    const m = STRYKER_CWD[project] ? { ...raw, file: `${STRYKER_CWD[project]}/${raw.file}` } : raw;
    const cls = classOf.get(m.file) ?? "outside-surface";
    const aligned =
      typeof m.original === "string" && textAt(m.file, m.line, m.column, m.original.length) === m.original;
    const clean = cls === "pure" && !section2Files.has(m.file);
    rows.push({
      id: m.id,
      file: m.file,
      line: m.line,
      mutator: m.mutator,
      status: m.status,
      class: cls,
      aligned,
      fileHasSection2Finding: section2Files.has(m.file),
      inCleanPure: clean,
    });
  }
  const p = {
    mutants: rows.length,
    aligned: rows.filter((r) => r.aligned).length,
    byClass: {},
    inCleanPure: rows.filter((r) => r.inCleanPure).length,
  };
  for (const r of rows) p.byClass[r.class] = (p.byClass[r.class] ?? 0) + 1;
  perProject[project] = p;
  total.mutants += p.mutants;
  total.aligned += p.aligned;
  total.inCleanPure += p.inCleanPure;
  for (const [k, v] of Object.entries(p.byClass)) total.byClass[k] = (total.byClass[k] ?? 0) + v;
  writeFileSync(join(bench, "data", project, "q2.json"), `${JSON.stringify({ ...p, rows }, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify({ total, perProject }, null, 2)}\n`);
