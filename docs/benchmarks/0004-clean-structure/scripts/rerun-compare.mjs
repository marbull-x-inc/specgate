// Matches the findings reviewed for Q1 against the re-run after PR #96 (protocol, Deviations 4).
//
//   node rerun-compare.mjs
//
// Every finding of the original run is matched to at most one finding of the re-run, in four
// passes: "kept" (same rule, file, line, unit, test and message), then "moved" (the same but
// another line), then "reworded" (same rule, file, line, unit and test, another message: the claim
// may have changed, so these are listed apart), then "reattributed" (same rule, file, line and
// test, another unit).
// A finding with no match is "gone". The match is mechanical: no finding is judged again. Re-run
// findings left unmatched are counted per rule as "new". tsdoc-syntax findings caused by the
// guarantee patch's removed tags are dropped from both runs, as in sample.mjs. Writes
// data/rerun/compare.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const bench = dirname(dirname(fileURLToPath(import.meta.url)));
const data = join(bench, "data");
const rerun = join(data, "rerun");
const REMOVED_TAG = /@(guarantee|uses|modifies|entity|invariant)\b/;

const load = (path) =>
  JSON.parse(readFileSync(path, "utf8"))
    .findings.map((f, index) => ({ ...f, index }))
    .filter((f) => !(f.rule === "tsdoc-syntax" && REMOVED_TAG.test(f.message)));
const PASSES = [
  ["kept", (f) => [f.rule, f.file, f.line, f.unit ?? "", f.test ?? "", f.message], () => true],
  ["moved", (f) => [f.rule, f.file, f.unit ?? "", f.test ?? "", f.message], () => true],
  ["reworded", (f) => [f.rule, f.file, f.line, f.unit ?? "", f.test ?? ""], () => true],
  ["reattributed", (f) => [f.rule, f.file, f.line, f.test ?? ""], (f, a) => (f.unit ?? "") !== (a.unit ?? "")],
];

const before = [];
const after = [];
for (const project of readdirSync(rerun).sort()) {
  const path = join(rerun, project, "report.json");
  if (!existsSync(path)) continue;
  for (const f of load(join(data, project, "report.json"))) before.push({ project, ...f });
  for (const f of load(path)) after.push({ project, ...f, matched: false });
}

const status = new Map();
for (const [name, key, accepts] of PASSES) {
  const open = new Map();
  for (const f of after) {
    if (f.matched) continue;
    const k = [f.project, ...key(f)].join("\u0000");
    open.set(k, [...(open.get(k) ?? []), f]);
  }
  for (const f of before) {
    const id = `${f.project}#${f.index}`;
    if (status.has(id)) continue;
    const hit = open.get([f.project, ...key(f)].join("\u0000"))?.find((a) => !a.matched && accepts(f, a));
    if (hit) {
      hit.matched = true;
      status.set(id, name);
    }
  }
}

const { sample } = JSON.parse(readFileSync(join(data, "sample.json"), "utf8"));
const verdicts = new Map(
  JSON.parse(readFileSync(join(data, "verdicts.json"), "utf8")).map((v) => [`${v.project}#${v.index}`, v]),
);
const rows = sample.map((s) => ({
  project: s.project,
  index: s.index,
  rule: s.rule,
  file: s.file,
  line: s.line,
  unit: s.unit,
  verdict: verdicts.get(`${s.project}#${s.index}`).verdict,
  status: status.get(`${s.project}#${s.index}`) ?? "gone",
}));

const byRule = {};
const row = (rule) => {
  byRule[rule] ??= {
    findingsBefore: 0,
    findingsAfter: 0,
    new: 0,
    real: { kept: 0, moved: 0, reworded: 0, reattributed: 0, gone: 0 },
    false: { kept: 0, moved: 0, reworded: 0, reattributed: 0, gone: 0 },
    config: { kept: 0, moved: 0, reworded: 0, reattributed: 0, gone: 0 },
  };
  return byRule[rule];
};
for (const f of before) row(f.rule).findingsBefore++;
for (const f of after) row(f.rule).findingsAfter++;
for (const r of rows) row(r.rule)[r.verdict][r.status]++;
const fresh = after.filter((f) => !f.matched);
for (const f of fresh) row(f.rule).new++;

const sorted = Object.fromEntries(Object.entries(byRule).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(
  join(rerun, "compare.json"),
  `${JSON.stringify({ byRule: sorted, sample: rows, new: fresh.map(({ message, severity, matched, index, ...f }) => f) }, null, 2)}\n`,
);
process.stdout.write(`${JSON.stringify(sorted, null, 1)}\n`);
