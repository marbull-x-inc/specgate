import { analyze } from "../src/analyze.ts";
import { loadConfig } from "../src/config/load.ts";

const dir = process.argv[2] ?? ".";
const { config } = await loadConfig(dir);
const t0 = performance.now();
const { report } = await analyze(config, { provenance: false, baseline: null });
process.stdout.write(
  `${JSON.stringify(
    {
      ms: Math.round(performance.now() - t0),
      summary: report.summary,
      units: report.units.map((u) => ({
        id: u.id,
        tests: u.tests ?? [],
        ref: u.referencedBy,
        ports: u.portCalls,
        calls: u.operationCalls,
      })),
      ports: report.ports,
      tests: report.tests.map((t) => [t.titles.join(" > "), t.status, t.calls]),
      findings: report.findings.map((f) => `${f.severity} ${f.rule} ${f.message}`),
    },
    null,
    1,
  )}\n`,
);
