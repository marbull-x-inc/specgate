// Draws findings of one rule from a re-run for review (protocol, Deviations 5).
//
//   node sample-rerun.mjs <re-run dir> <rule> <limit>
//
// The same draw as sample.mjs: every finding when the rule has at most <limit>; above that,
// <limit> drawn with seed "0004:<rule>", stratified by project in proportion to its count
// (largest remainder). Writes data/<re-run dir>/sample-<rule>.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const bench = dirname(dirname(fileURLToPath(import.meta.url)));
const [dir, rule, limitText] = process.argv.slice(2);
const LIMIT = Number(limitText);
const root = join(bench, "data", dir);

/** mulberry32 seeded from a string, as in sample.mjs. */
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

const all = [];
for (const project of readdirSync(root).sort()) {
  const path = join(root, project, "report.json");
  if (!existsSync(path)) continue;
  JSON.parse(readFileSync(path, "utf8")).findings.forEach((f, index) => {
    if (f.rule !== rule) return;
    all.push({ project, index, rule, file: f.file, line: f.line, unit: f.unit, message: f.message });
  });
}

let sample = all;
if (all.length > LIMIT) {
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
  sample = [];
  for (const q of quotas) {
    const shuffled = q.list
      .map((f) => ({ f, k: random() }))
      .sort((a, b) => a.k - b.k)
      .map((x) => x.f);
    sample.push(...shuffled.slice(0, q.take));
  }
}
writeFileSync(
  join(root, `sample-${rule}.json`),
  `${JSON.stringify({ rule, findings: all.length, reviewed: sample.length, sample }, null, 2)}\n`,
);
process.stdout.write(`${rule}: ${sample.length} of ${all.length}\n`);
