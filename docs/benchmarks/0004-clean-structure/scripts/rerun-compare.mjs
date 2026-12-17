// Matches the findings reviewed for Q1 against a re-run (protocol, Deviations 4 and 5).
//
//   node rerun-compare.mjs [<re-run dir> [<previous re-run dir>]]
//
// <re-run dir> is a directory under data/ and defaults to rerun (the re-run after PR #96). With
// <previous re-run dir>, the re-run is also matched against that earlier re-run, finding by
// finding with the same passes, and compare.json gets a "sincePrevious" section: per rule, the
// counts and the findings that are new or gone since the earlier re-run.
//
// Every finding of the original run is matched to at most one finding of the re-run, in four
// passes: "kept" (same rule, file, line, unit, test and message), then "moved" (the same but
// another line), then "reworded" (same rule, file, line, unit and test, another message: the claim
// may have changed, so these are listed apart), then "reattributed" (same rule, file, line and
// test, another unit).
// A finding with no match is "gone". The match is mechanical: no finding is judged again. Re-run
// findings left unmatched are counted per rule as "new". tsdoc-syntax findings caused by the
// guarantee patch's removed tags are dropped from both runs, as in sample.mjs. Writes
// data/<re-run dir>/compare.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const bench = dirname(dirname(fileURLToPath(import.meta.url)));
const data = join(bench, "data");
const rerun = join(data, process.argv[2] ?? "rerun");
const previous = process.argv[3] ? join(data, process.argv[3]) : undefined;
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

// Matches each finding of `from` to at most one unmatched finding of `to`; returns the pass
// name per `from` finding id and marks matched `to` findings.
const match = (from, to) => {
  const status = new Map();
  for (const [name, key, accepts] of PASSES) {
    const open = new Map();
    for (const f of to) {
      if (f.matched) continue;
      const k = [f.project, ...key(f)].join("\u0000");
      open.set(k, [...(open.get(k) ?? []), f]);
    }
    for (const f of from) {
      const id = `${f.project}#${f.index}`;
      if (status.has(id)) continue;
      const hit = open.get([f.project, ...key(f)].join("\u0000"))?.find((a) => !a.matched && accepts(f, a));
      if (hit) {
        hit.matched = true;
        status.set(id, name);
      }
    }
  }
  return status;
};

const projects = readdirSync(rerun)
  .sort()
  .filter((project) => existsSync(join(rerun, project, "report.json")));
const before = [];
const after = [];
for (const project of projects) {
  for (const f of load(join(data, project, "report.json"))) before.push({ project, ...f });
  for (const f of load(join(rerun, project, "report.json"))) after.push({ project, ...f, matched: false });
}
const status = match(before, after);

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
const result = { byRule: sorted, sample: rows, new: fresh.map(({ message, severity, matched, index, ...f }) => f) };

if (previous) {
  const earlier = [];
  const now = [];
  for (const project of projects) {
    for (const f of load(join(previous, project, "report.json"))) earlier.push({ project, ...f });
    for (const f of load(join(rerun, project, "report.json"))) now.push({ project, ...f, matched: false });
  }
  const since = match(earlier, now);
  const show = ({ project, rule, file, line, unit, test, message }) => ({
    project,
    rule,
    file,
    line,
    unit,
    test,
    message,
  });
  const counts = {};
  const count = (rule) => {
    counts[rule] ??= { previous: 0, now: 0, kept: 0, moved: 0, reworded: 0, reattributed: 0, gone: 0, new: 0 };
    return counts[rule];
  };
  for (const f of earlier) {
    const c = count(f.rule);
    c.previous++;
    c[since.get(`${f.project}#${f.index}`) ?? "gone"]++;
  }
  for (const f of now) {
    const c = count(f.rule);
    c.now++;
    if (!f.matched) c.new++;
  }
  result.sincePrevious = {
    previous: process.argv[3],
    byRule: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
    gone: earlier.filter((f) => !since.has(`${f.project}#${f.index}`)).map(show),
    changed: earlier
      .filter((f) => ["moved", "reworded", "reattributed"].includes(since.get(`${f.project}#${f.index}`)))
      .map((f) => ({ ...show(f), status: since.get(`${f.project}#${f.index}`) })),
    new: now.filter((f) => !f.matched).map(show),
  };
}
writeFileSync(join(rerun, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(sorted, null, 1)}\n`);
