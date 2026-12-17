// Joins the reviewers' verdict files into data/verdicts.json and writes data/summary.json
// (protocol, Deliverables).
//
//   node summarize.mjs
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const bench = dirname(dirname(fileURLToPath(import.meta.url)));
const data = join(bench, "data");
const { counts, sample } = JSON.parse(readFileSync(join(data, "sample.json"), "utf8"));
const key = (v) => `${v.project}#${v.index}`;

const verdicts = [];
for (const name of readdirSync(data)
  .filter((n) => /^verdicts-.+\.json$/.test(n))
  .sort()) {
  verdicts.push(...JSON.parse(readFileSync(join(data, name), "utf8")).verdicts);
}
const byKey = new Map(verdicts.map((v) => [key(v), v]));
const missing = sample.filter((s) => !byKey.has(key(s)));
if (missing.length > 0) throw new Error(`${missing.length} sampled findings have no verdict, e.g. ${key(missing[0])}`);
const joined = sample.map((s) => ({ ...s, ...byKey.get(key(s)) }));
writeFileSync(join(data, "verdicts.json"), `${JSON.stringify(joined, null, 2)}\n`);

const rules = {};
for (const [rule, c] of Object.entries(counts)) {
  const mine = joined.filter((v) => v.rule === rule);
  const real = mine.filter((v) => v.verdict === "real").length;
  const fals = mine.filter((v) => v.verdict === "false").length;
  const config = mine.filter((v) => v.verdict === "config").length;
  rules[rule] = {
    ...c,
    real,
    false: fals,
    config,
    extraction: mine.filter((v) => v.extraction).length,
    precision: real + fals > 0 ? Number((real / (real + fals)).toFixed(2)) : null,
    proposal: fals > real ? "warn-or-remove" : "keep",
  };
}

const q2 = { mutants: 0, aligned: 0, byClass: {}, inCleanPure: 0, perProject: {} };
for (const project of readdirSync(data).sort()) {
  const path = join(data, project, "q2.json");
  if (!existsSync(path)) continue;
  const { rows, ...p } = JSON.parse(readFileSync(path, "utf8"));
  q2.perProject[project] = p;
  q2.mutants += p.mutants;
  q2.aligned += p.aligned;
  q2.inCleanPure += p.inCleanPure;
  for (const [k, n] of Object.entries(p.byClass)) q2.byClass[k] = (q2.byClass[k] ?? 0) + n;
}
const reasonsPath = join(data, "q2-reasons.json");
if (existsSync(reasonsPath)) {
  const { reasons } = JSON.parse(readFileSync(reasonsPath, "utf8"));
  q2.byMechanism = {};
  for (const r of reasons) q2.byMechanism[r.mechanism] = (q2.byMechanism[r.mechanism] ?? 0) + 1;
}

const timings = {};
for (const project of readdirSync(data).sort()) {
  const path = join(data, project, "timings.json");
  if (existsSync(path)) timings[project] = JSON.parse(readFileSync(path, "utf8")).checkMs;
}
writeFileSync(join(data, "summary.json"), `${JSON.stringify({ q1: rules, q2, timings }, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ q1: rules, q2: { ...q2, perProject: undefined } }, null, 1)}\n`);
