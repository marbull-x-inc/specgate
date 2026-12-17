// Draws the findings reviewed for Q1 of benchmark 0004 (protocol, Oracle).
//
//   node sample.mjs
//
// Every finding of a rule with at most 40 findings over all projects; above that, 40 drawn with
// seed "0004", stratified by project in proportion to its count (largest remainder). tsdoc-syntax
// findings caused by the guarantee patch's removed tags are dropped first. Writes
// data/sample.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const bench = dirname(dirname(fileURLToPath(import.meta.url)));
const LIMIT = 40;
const REMOVED_TAG = /@(guarantee|uses|modifies|entity|invariant)\b/;

/** mulberry32 seeded from a string: the same seed gives the same draw on every machine. */
function rng(seed) {
  let h = 1779033703 ^ seed.length;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 3432918353);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const byRule = new Map();
for (const project of readdirSync(join(bench, "data")).sort()) {
  const path = join(bench, "data", project, "report.json");
  if (!existsSync(path)) continue;
  const report = JSON.parse(readFileSync(path, "utf8"));
  report.findings.forEach((f, index) => {
    if (f.rule === "tsdoc-syntax" && REMOVED_TAG.test(f.message)) return;
    const list = byRule.get(f.rule) ?? [];
    list.push({
      project,
      index,
      rule: f.rule,
      file: f.file,
      line: f.line,
      unit: f.unit,
      test: f.test,
      message: f.message,
    });
    byRule.set(f.rule, list);
  });
}

const sample = [];
const counts = {};
for (const [rule, all] of [...byRule].sort(([a], [b]) => a.localeCompare(b))) {
  counts[rule] = { findings: all.length, reviewed: Math.min(all.length, LIMIT) };
  if (all.length <= LIMIT) {
    sample.push(...all);
    continue;
  }
  const random = rng(`0004:${rule}`);
  const byProject = new Map();
  for (const f of all) byProject.set(f.project, [...(byProject.get(f.project) ?? []), f]);
  const quotas = [...byProject].map(([project, list]) => {
    const exact = (list.length * LIMIT) / all.length;
    return { project, list, take: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let left = LIMIT - quotas.reduce((n, q) => n + q.take, 0);
  for (const q of [...quotas].sort((a, b) => b.rest - a.rest || a.project.localeCompare(b.project))) {
    if (left === 0) break;
    q.take += 1;
    left -= 1;
  }
  for (const q of quotas) {
    const shuffled = q.list
      .map((f) => ({ f, k: random() }))
      .sort((a, b) => a.k - b.k)
      .map((x) => x.f);
    sample.push(...shuffled.slice(0, q.take));
  }
}
writeFileSync(join(bench, "data", "sample.json"), `${JSON.stringify({ counts, sample }, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(counts)}\n`);
process.stdout.write(`${`${sample.length} findings to review`}\n`);
