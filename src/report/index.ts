import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding, Report, Severity } from "../ir/schema.ts";
import { mutationScore } from "../mutation/report.ts";
import { markdownTableCell } from "../util/markdown.ts";

/**
 * Reporters. The IR JSON is the primary output; Step Summary and SARIF are projections of it
 * for GitHub Actions and code-scanning, so a CI job needs no extra tooling to show results.
 */
export function writeReportFiles(report: Report, outDir: string): { json: string; summary: string; sarif: string } {
  mkdirSync(outDir, { recursive: true });
  const json = join(outDir, "report.json");
  const summary = join(outDir, "summary.md");
  const sarif = join(outDir, "report.sarif");
  writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(summary, renderStepSummary(report));
  writeFileSync(sarif, `${JSON.stringify(toSarif(report), null, 2)}\n`);
  return { json, summary, sarif };
}

/** Rows of the "Accepted in source" section; the rest are in report.json. */
const ACCEPTED_LIMIT = 100;

const ICON: Record<Severity, string> = { fail: "❌", warn: "⚠️", info: "ℹ️" };

export function renderStepSummary(report: Report): string {
  const s = report.summary;
  const lines: string[] = [];
  lines.push(`## specgate check (${report.mode})`, "");
  lines.push("| Units | Without guarantee | Guarantees | Without test | Tests | Orphan tests | Unlinked tests |");
  lines.push("|---:|---:|---:|---:|---:|---:|---:|");
  lines.push(
    `| ${s.units} | ${s.unitsWithoutGuarantee} | ${s.guarantees} | ${s.guaranteesWithoutTest} | ${s.tests} | ${s.orphanTests} | ${s.unlinkedTests} |`,
    "",
  );
  lines.push(
    `Findings: ${ICON.fail} ${s.findings.fail} fail · ${ICON.warn} ${s.findings.warn} warn · ${ICON.info} ${s.findings.info} info`,
    "",
  );
  if (report.findings.length > 0) {
    lines.push("| | Rule | Where | Message |", "|---|---|---|---|");
    for (const f of report.findings.slice(0, 200)) {
      const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "";
      const accepted = f.acceptedReason !== undefined ? ` (accepted: ${f.acceptedReason})` : "";
      lines.push(`| ${ICON[f.severity]} | \`${f.rule}\` | ${where} | ${escapeCell(`${f.message}${accepted}`)} |`);
    }
    if (report.findings.length > 200) lines.push("", `… ${report.findings.length - 200} more in report.json`);
    lines.push("");
  }
  // Tag-accepted findings are info and rarely make the capped table above, but a reviewer of the
  // pull request that adds a tag needs its reason (#48). The accepted-findings file stays out.
  const acceptedInSource = report.findings.filter((f) => f.acceptedReason !== undefined);
  if (acceptedInSource.length > 0) {
    lines.push("<details><summary>Accepted in source (<code>@acceptFinding</code>)</summary>", "");
    lines.push("| Rule | Where | Message | Reason |", "|---|---|---|---|");
    for (const f of acceptedInSource.slice(0, ACCEPTED_LIMIT)) {
      const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "";
      lines.push(`| \`${f.rule}\` | ${where} | ${escapeCell(f.message)} | ${escapeCell(f.acceptedReason ?? "")} |`);
    }
    if (acceptedInSource.length > ACCEPTED_LIMIT)
      lines.push("", `… ${acceptedInSource.length - ACCEPTED_LIMIT} more in report.json`);
    lines.push("", "</details>", "");
  }
  const mutated = report.units.flatMap((u) => (u.mutation ? [[u.id, u.mutation] as const] : []));
  if (mutated.length > 0) {
    // A mutant in a shared helper counts for every unit that reaches it, so there is no total row.
    lines.push("<details><summary>Mutants by unit</summary>", "");
    lines.push("| Unit | Killed | Survived | No coverage | Ignored | Score |", "|---|---:|---:|---:|---:|---:|");
    for (const [id, c] of mutated) {
      const score = mutationScore(c);
      lines.push(
        `| \`${id}\` | ${c.killed} | ${c.survived} | ${c.noCoverage} | ${c.ignored} | ${score === undefined ? "—" : `${score}%`} |`,
      );
    }
    if (report.summary.mutantsUnmapped)
      lines.push(
        "",
        `${report.summary.mutantsUnmapped} mutant(s) in the report map to no unit, so no rule reads them.`,
      );
    lines.push("", "</details>", "");
  }
  lines.push(...completenessTable(report));
  lines.push("<details><summary>Guarantee matrix</summary>", "");
  lines.push("| Unit | Guarantee | Kind | Tests |", "|---|---|---|---|");
  for (const unit of report.units) {
    if (unit.guarantees.length === 0) {
      lines.push(`| \`${unit.id}\` | _(none)_ | | |`);
      continue;
    }
    for (const g of unit.guarantees) {
      lines.push(
        `| \`${unit.id}\` | \`${g.id}\` ${escapeCell(g.text)} | ${g.kind} | ${g.tests.length === 0 ? "—" : g.tests.length} |`,
      );
    }
  }
  lines.push("", "</details>", "");
  return `${lines.join("\n")}\n`;
}

const escapeCell = markdownTableCell;

/**
 * Per unit, what design 0005 asks of its tests: linked tests and their outcomes, mutants killed,
 * surviving and accepted, whether a property test runs, and the bindings it changes. Only units
 * with at least one of these facts; nothing when no unit has any.
 */
function completenessTable(report: Report): string[] {
  const accepted = new Map<string, number>();
  for (const f of report.findings)
    if (f.rule === "mutant-survived" && f.accepted && f.unit !== undefined)
      accepted.set(f.unit, (accepted.get(f.unit) ?? 0) + 1);
  const shown = report.units.some(
    (u) =>
      u.mutation !== undefined || u.testOutcomes !== undefined || u.sideEffects !== undefined || u.property === true,
  );
  if (!shown) return [];
  const withMutants = report.units.some((u) => u.mutation !== undefined);
  const rows: string[] = [];
  for (const u of report.units) {
    if (u.tests === undefined && u.mutation === undefined && u.sideEffects === undefined) continue;
    const o = u.testOutcomes;
    const tests =
      u.tests === undefined
        ? "—"
        : o === undefined
          ? `${u.tests.length}`
          : [
              `${o.passed}/${u.tests.length} passed`,
              ...(o.failed > 0 ? [`${o.failed} failed`] : []),
              ...(o.skipped > 0 ? [`${o.skipped} skipped`] : []),
              ...(o.missing > 0 ? [`${o.missing} not in results`] : []),
            ].join(", ");
    const m = u.mutation;
    const mutants = m === undefined ? "—" : `${m.killed} / ${m.survived + m.noCoverage} / ${accepted.get(u.id) ?? 0}`;
    const property = u.property === undefined ? "—" : u.property ? "yes" : "no";
    const effects =
      u.sideEffects === undefined
        ? "—"
        : u.sideEffects.length === 0
          ? "none"
          : u.sideEffects.map((b) => `\`${b}\``).join(", ");
    rows.push(`| \`${u.id}\` | ${tests} |${withMutants ? ` ${mutants} |` : ""} ${property} | ${effects} |`);
  }
  if (rows.length === 0) return [];
  return [
    "<details><summary>Completeness by unit</summary>",
    "",
    `| Unit | Tests |${withMutants ? " Mutants killed / survived / accepted |" : ""} Property test | Side effects |`,
    `|---|---|${withMutants ? "---|" : ""}---|---|`,
    ...rows,
    "",
    "</details>",
    "",
  ];
}

const SARIF_LEVEL: Record<Severity, string> = { fail: "error", warn: "warning", info: "note" };

export function toSarif(report: Report): Record<string, unknown> {
  const ruleIds = [...new Set(report.findings.map((f) => f.rule))].sort();
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: report.tool.name,
            version: report.tool.version,
            informationUri: "https://github.com/marbull-x-inc/specgate",
            rules: ruleIds.map((id) => ({ id, name: id, shortDescription: { text: id } })),
          },
        },
        results: report.findings.map((f) => toSarifResult(f)),
      },
    ],
  };
}

function toSarifResult(f: Finding): Record<string, unknown> {
  return {
    ruleId: f.rule,
    level: SARIF_LEVEL[f.severity],
    message: { text: f.message },
    ...(f.file
      ? {
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.file, uriBaseId: "%SRCROOT%" },
                ...(f.line ? { region: { startLine: f.line } } : {}),
              },
            },
          ],
        }
      : {}),
    // SARIF's own field for an accepted result, so code scanning shows it as suppressed.
    ...(f.accepted
      ? {
          suppressions: [
            f.acceptedReason !== undefined
              ? { kind: "inSource", justification: f.acceptedReason }
              : { kind: "external", justification: "recorded in the accepted-findings file" },
          ],
        }
      : {}),
    ...(f.unit || f.guarantee || f.test
      ? {
          properties: {
            ...(f.unit ? { unit: f.unit } : {}),
            ...(f.guarantee ? { guarantee: f.guarantee } : {}),
            ...(f.test ? { test: f.test } : {}),
          },
        }
      : {}),
  };
}

export function renderConsole(report: Report): string {
  const s = report.summary;
  const lines = [
    `specgate check (${report.mode}): ${s.units} units, ${s.guarantees} guarantees, ${s.tests} linked tests`,
    `  fail ${s.findings.fail} · warn ${s.findings.warn} · info ${s.findings.info}`,
  ];
  for (const f of report.findings) {
    const where = f.file ? ` ${f.file}${f.line ? `:${f.line}` : ""}` : "";
    lines.push(`  ${ICON[f.severity]} [${f.rule}]${where} ${f.message}`);
  }
  return lines.join("\n");
}
