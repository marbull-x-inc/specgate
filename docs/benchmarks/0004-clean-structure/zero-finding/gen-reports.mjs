// Writes reports/mutation.json, reports/mutation-truncated.json and reports/vitest.json from the
// current sources: each mutant is placed on the line of a quoted code fragment. Run by run.sh.
import { readFileSync, writeFileSync } from "node:fs";
const lineOf = (file, needle) => {
  const lines = readFileSync(file, "utf8").split("\n");
  const i = lines.findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`${needle} not in ${file}`);
  return { line: i + 1, column: lines[i].indexOf(needle) + 1, len: needle.length };
};
let n = 0;
const m = (file, needle, mutatorName, replacement, status) => {
  const p = lineOf(file, needle);
  return { id: String(++n), mutatorName, replacement, status,
    location: { start: { line: p.line, column: p.column }, end: { line: p.line, column: p.column + p.len } } };
};
const files = {
  "src/domain/invoice.ts": [
    m("src/domain/invoice.ts", "{ ...invoice, paidAt }", "ObjectLiteral", "{}", "Killed"),
    m("src/domain/invoice.ts", 'invoice.paidAt !== undefined) return "paid"', "ConditionalExpression", "false", "Killed"),
    m("src/domain/invoice.ts", '"open"', "StringLiteral", '""', "Survived"),
  ],
  "src/domain/tax.ts": [
    m("src/domain/tax.ts", "amount * rate", "ArithmeticOperator", "amount / rate", "NoCoverage"),
    m("src/domain/tax.ts", "Math.floor(amount * rate)", "MethodExpression", "Math.ceil(amount * rate)", "NoCoverage"),
  ],
  "src/domain/format.ts": [
    m("src/domain/format.ts", '"UTC"', "StringLiteral", '""', "NoCoverage"),
  ],
  "src/domain/rounding.ts": [
    m("src/domain/rounding.ts", "Math.ceil(value / step)", "ArithmeticOperator", "Math.ceil(value * step)", "Timeout"),
  ],
  "src/application/issue-invoice.ts": [
    m("src/application/issue-invoice.ts", 'this.audit.append(id, "viewed")', "StringLiteral", '""', "RuntimeError"),
  ],
  "src/infra/http-rates.ts": [
    m("src/infra/http-rates.ts", "body.rate", "OptionalChaining", "body?.rate", "RuntimeError"),
  ],
};
const report = { schemaVersion: "1.0", thresholds: { high: 80, low: 60 }, projectRoot: ".",
  files: Object.fromEntries(Object.entries(files).map(([f, mutants]) => [f, { language: "typescript", source: "", mutants }])) };
writeFileSync("reports/mutation.json", JSON.stringify(report, null, 2) + "\n");
const text = JSON.stringify(report, null, 2);
writeFileSync("reports/mutation-truncated.json", text.slice(0, Math.floor(text.length / 2)));
const t = (ancestor, title, status) => ({ ancestorTitles: [ancestor], title, fullName: `${ancestor} ${title}`, status });
const vitest = { numTotalTests: 0, success: false, testResults: [
  { name: "tests/invoice.test.ts", status: "failed", assertionResults: [
    t("invoice", "adds a line", "passed"), t("invoice", "marks paid", "passed"), t("invoice", "is overdue after the due date", "passed"),
    t("invoice", "shows the status", "failed"), t("invoice", "finds a line", "passed"), t("invoice", "counts days left", "passed") ] },
  { name: "tests/format.test.ts", status: "passed", assertionResults: [
    t("format", "formats an amount", "passed"), t("format", "formats money", "passed"), t("format", "formats a due date", "passed"),
    t("format", "finds the billing month", "passed"), t("format", "sorts customers", "pending") ] },
  { name: "tests/billing.test.ts", status: "passed", assertionResults: [ t("billing", "adds tax", "passed"), t("billing", "converts at the fetched rate", "passed") ] },
] };
vitest.numTotalTests = vitest.testResults.reduce((s, f) => s + f.assertionResults.length, 0);
writeFileSync("reports/vitest.json", JSON.stringify(vitest, null, 2) + "\n");
