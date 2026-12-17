// Per-rule precision of the original run and the latest re-run, for rule-review.md.
//
//   node rule-precision.mjs [<re-run dir>]
//
// <re-run dir> is a directory under data/ with a compare.json from rerun-compare.mjs; it defaults
// to rerun3. Nothing is judged again: the verdicts are those recorded in data/verdicts.json
// (through compare.json) and those of every verdicts-*.json in a re-run directory up to this one
// (data/rerun2/verdicts-pure-react-hook.json, data/rerun3/verdicts-new.json, ...). A re-run verdict
// counts when its finding is still reported: same project, rule, file, unit, test and message, on
// the same line or, failing that, another. A re-run verdict on a finding of the original sample
// that is still reported is left out, so the recorded original verdict is not counted twice.
//
// Per rule: findings in the original run and in the re-run, the reviewed sample, its real / false
// / config verdicts, how many of each are still reported in the re-run, and an estimate of the
// current precision, real / (real + false) over the reviewed findings that are still reported.
// The estimate comes with a 95% Wilson interval and the number of reviewed findings it rests on.
// Rule ids and default severities are read from src/config/schema.ts (DEFAULT_SEVERITIES), so a
// rule with no finding in either run is listed too. Writes data/<re-run dir>/rule-precision.json
// and prints a Markdown table.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const bench = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(dirname(dirname(bench)));
const data = join(bench, "data");
const dir = process.argv[2] ?? "rerun3";
const rerun = join(data, dir);
const compare = JSON.parse(readFileSync(join(rerun, "compare.json"), "utf8"));

const schema = readFileSync(join(repo, "src/config/schema.ts"), "utf8");
const block = schema.match(/DEFAULT_SEVERITIES[^{]*\{([^}]*)\}/)?.[1];
if (!block) throw new Error("DEFAULT_SEVERITIES not found in src/config/schema.ts");
const severities = Object.fromEntries([...block.matchAll(/"([a-z-]+)":\s*"([a-z]+)"/g)].map((m) => [m[1], m[2]]));

/** 95% Wilson score interval for k successes in n trials. */
function wilson(k, n) {
  if (n === 0) return undefined;
  const z = 1.96;
  const p = k / n;
  const denominator = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

const round = (x) => (x === undefined ? undefined : Math.round(x * 100) / 100);
const still = (counts) => counts.kept + counts.moved + counts.reworded + counts.reattributed;

// Findings of this re-run, by key, to find which re-run verdicts are still reported.
const exact = (f) => [f.project, f.rule, f.file, f.line, f.unit ?? "", f.test ?? "", f.message].join("\u0000");
const loose = (f) => [f.project, f.rule, f.file, f.unit ?? "", f.test ?? "", f.message].join("\u0000");
const current = { exact: new Set(), loose: new Set() };
for (const project of readdirSync(rerun)) {
  const path = join(rerun, project, "report.json");
  if (!existsSync(path)) continue;
  for (const f of JSON.parse(readFileSync(path, "utf8")).findings) {
    current.exact.add(exact({ project, ...f }));
    current.loose.add(loose({ project, ...f }));
  }
}
// Findings of the original sample that are still reported, by place, to leave out re-run
// verdicts on the same finding.
const place = (f) => [f.project, f.rule, f.file, f.line, f.unit ?? ""].join("\u0000");
const sampled = new Set(compare.sample.filter((r) => r.status !== "gone").map(place));

// Verdicts recorded in re-run directories up to this one (rerun, rerun2, ...), by rule.
const order = (name) => (name === "rerun" ? 1 : Number(name.slice("rerun".length)));
const extra = {};
const sources = {};
for (const run of readdirSync(data).filter((name) => /^rerun\d*$/.test(name) && order(name) <= order(dir))) {
  for (const name of readdirSync(join(data, run))) {
    const m = name.match(/^verdicts-(.+)\.json$/);
    if (!m) continue;
    for (const v of JSON.parse(readFileSync(join(data, run, name), "utf8"))) {
      const rule = v.rule ?? m[1];
      extra[rule] ??= {
        reviewed: 0,
        recorded: { real: 0, false: 0, config: 0 },
        stillReported: { real: 0, false: 0, config: 0 },
      };
      const e = extra[rule];
      if (sampled.has(place({ ...v, rule }))) continue;
      e.reviewed++;
      e.recorded[v.verdict]++;
      if (current.exact.has(exact({ ...v, rule })) || current.loose.has(loose({ ...v, rule })))
        e.stillReported[v.verdict]++;
      sources[rule] ??= new Set();
      sources[rule].add(`${run}/${name}`);
    }
  }
}

// Findings per project in the re-run, to say how spread a rule's findings are.
const projectsByRule = {};
for (const project of readdirSync(rerun).sort()) {
  const path = join(rerun, project, "report.json");
  if (!existsSync(path)) continue;
  for (const f of JSON.parse(readFileSync(path, "utf8")).findings) {
    projectsByRule[f.rule] ??= {};
    projectsByRule[f.rule][project] = (projectsByRule[f.rule][project] ?? 0) + 1;
  }
}

const rules = [];
for (const rule of Object.keys(severities)) {
  const c = compare.byRule[rule];
  const before = c?.findingsBefore ?? 0;
  const after = c?.findingsAfter ?? 0;
  const verdict = (v) => (c ? Object.values(c[v]).reduce((n, x) => n + x, 0) : 0);
  const sample = { real: verdict("real"), false: verdict("false"), config: verdict("config") };
  const sampleStill = c
    ? { real: still(c.real), false: still(c.false), config: still(c.config) }
    : { real: 0, false: 0, config: 0 };
  const e = extra[rule] ?? {
    reviewed: 0,
    recorded: { real: 0, false: 0, config: 0 },
    stillReported: { real: 0, false: 0, config: 0 },
  };
  const sum = (a, b) => ({ real: a.real + b.real, false: a.false + b.false, config: a.config + b.config });
  const row = {
    reviewed: sample.real + sample.false + sample.config + e.reviewed,
    original: sum(sample, e.recorded),
    stillReported: sum(sampleStill, e.stillReported),
    reviewedIn: [...(sample.real + sample.false + sample.config ? ["original"] : []), ...(sources[rule] ?? [])],
  };
  const { real, false: wrong } = row.stillReported;
  const n = real + wrong;
  const interval = wilson(real, n);
  const originalJudged = sample.real + sample.false;
  rules.push({
    rule,
    severity: severities[rule],
    findingsOriginal: before,
    findingsNow: after,
    newSinceOriginal: c?.new ?? 0,
    ...row,
    falseGone: row.original.false - row.stillReported.false,
    realGone: row.original.real - row.stillReported.real,
    precisionOriginal: originalJudged ? round(sample.real / originalJudged) : undefined,
    precisionNow: n ? round(real / n) : undefined,
    precisionNowInterval: interval?.map(round),
    judgedNow: n,
    projectsNow: projectsByRule[rule] ?? {},
  });
}

writeFileSync(join(rerun, "rule-precision.json"), `${JSON.stringify({ rerun: dir, rules }, null, 2)}\n`);

const fmt = (x) => (x === undefined ? "—" : x.toFixed(2));
const lines = [
  "| Rule | Severity | Findings (orig → now) | Reviewed | Real / False / Config | False gone | Real gone | Judged now | Precision orig | Precision now | 95% interval |",
  "| --- | --- | --: | --: | --- | --: | --: | --: | --: | --: | --- |",
];
for (const r of rules) {
  if (r.findingsOriginal === 0 && r.findingsNow === 0) continue;
  const o = r.original;
  const interval = r.precisionNowInterval ? `${fmt(r.precisionNowInterval[0])}–${fmt(r.precisionNowInterval[1])}` : "—";
  lines.push(
    `| ${r.rule} | ${r.severity} | ${r.findingsOriginal} → ${r.findingsNow} | ${r.reviewed} | ${o.real} / ${o.false} / ${o.config} | ${r.falseGone} | ${r.realGone} | ${r.judgedNow} | ${fmt(r.precisionOriginal)} | ${fmt(r.precisionNow)} | ${interval} |`,
  );
}
const silent = rules.filter((r) => r.findingsOriginal === 0 && r.findingsNow === 0).map((r) => r.rule);
lines.push("", `No finding in either run: ${silent.join(", ")}`);
process.stdout.write(`${lines.join("\n")}\n`);
