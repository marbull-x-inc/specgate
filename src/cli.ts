import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeAccepted } from "./accepted.ts";
import { analyze, exitCodeFor, TOOL } from "./analyze.ts";
import { initRepo } from "./commands/init.ts";
import { mutate } from "./commands/mutate.ts";
import { changedLinesSince, renderScope, scopeOf } from "./commands/scope.ts";
import { loadConfig } from "./config/load.ts";
import { renderDocs, writeDocs } from "./docs/index.ts";
import { serveStdio, specgateServer } from "./mcp/server.ts";
import { listValueMutants, writeValueMutants } from "./mutants/index.ts";
import { renderConsole, writeReportFiles } from "./report/index.ts";
import { relativeTo } from "./util/paths.ts";

const USAGE = `specgate <command> [options]

Commands
  init       Write tsdoc.json and specgate.config.ts (and a CI workflow with --ci)
  check      Check file classes, comments, tests and mutants; write IR JSON, Step Summary, SARIF
  docs       Render code-derived Markdown from the IR
  mutants    List value changes for a mutation runner (.specgate/mutants.json); runs no test
  scope      Units changed since --since <ref>, as Stryker --mutate ranges and value-mutant ids
  mutate     Run the value mutants: mutants, then your --command per change, then check.
             The only command that runs tests (specgate mutate --help for its options)
  mcp        Serve the Model Context Protocol on stdin / stdout (tools: check, unit, units, rules)

Options
  --cwd <dir>        Repository root (default: current directory)
  --config <path>    Config file (default: specgate.config.{ts,js,json} in cwd)
  --strict           check: exit 1 on fail findings even in advisory mode
  --accept-baseline  check: record the current fail / warn findings in output.accepted
                     (default specgate.accepted.json); later runs report them as info
  --no-provenance    check: skip git blame / log
  --baseline <path>  check: previous report.json for change detection (default: <out>/report.json)
  --since <ref>      scope: the git ref to compare the working tree with (e.g. origin/main)
  --json             scope: print JSON instead of text
  --out <dir>        check / mutants: output directory (default: .specgate); docs: docs directory
  --ci               init: also write .github/workflows/specgate.yml
  --claude           init: also write the Claude Code skill (.claude/skills/specgate/SKILL.md)
                     and add the specgate MCP server to .mcp.json
  --lint             init: also write specgate.biome.json and specgate.eslint.mjs, linter
                     fragments for the design 0005 single-file checks, to extend from your config
  --force            init: overwrite existing files
  --adapter <name>   init: bun | vitest | jest | playwright
  --format <ts|json> init: config file format (default: ts when the package is installed, else json)
  --no-preset        init: do not extend preset-ddd-ts
`;

export async function main(argv: string[]): Promise<number> {
  // mutate has its own options; it runs the two static commands in process around the runner.
  if (argv[0] === "mutate") {
    return mutate(argv.slice(1), {
      mutants: (args) => main(["mutants", ...args]),
      check: (args) => main(["check", ...args]),
    });
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      cwd: { type: "string" },
      config: { type: "string" },
      strict: { type: "boolean", default: false },
      "accept-baseline": { type: "boolean", default: false },
      "no-provenance": { type: "boolean", default: false },
      baseline: { type: "string" },
      out: { type: "string" },
      since: { type: "string" },
      json: { type: "boolean", default: false },
      ci: { type: "boolean", default: false },
      claude: { type: "boolean", default: false },
      lint: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      adapter: { type: "string" },
      format: { type: "string" },
      "no-preset": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const command = positionals[0];
  if (!command || values.help) {
    console.log(USAGE);
    return command ? 0 : 1;
  }
  const cwd = resolve(values.cwd ?? process.cwd());

  if (command === "init") {
    const adapter = values.adapter;
    const format = values.format;
    if (format !== undefined && format !== "ts" && format !== "json") {
      console.error(`specgate: --format must be "ts" or "json", got "${format}"`);
      return 1;
    }
    const result = initRepo(cwd, {
      ...(format !== undefined ? { format } : {}),
      ci: values.ci,
      claude: values.claude,
      lint: values.lint,
      force: values.force,
      preset: values["no-preset"] ? "none" : "ddd-ts",
      ...(adapter === "bun" || adapter === "vitest" || adapter === "jest" || adapter === "playwright"
        ? { adapter }
        : {}),
    });
    for (const f of result.written) console.log(`wrote   ${f}`);
    for (const f of result.skipped) console.log(`skipped ${f}${f.includes(" (") ? "" : " (exists; use --force)"}`);
    for (const f of result.merged) console.log(`merged  ${f}`);
    return 0;
  }

  if (command === "mcp") {
    // stdout carries the protocol; every message for people goes to stderr.
    await serveStdio(specgateServer(cwd), process.stdin, process.stdout);
    return 0;
  }

  const { config, path, ignored } = await loadConfig(cwd, values.config);
  if (!path) console.error("specgate: no config file found, using defaults (run `specgate init`)");
  else if (ignored.length > 0)
    console.error(`specgate: using ${path}; ignoring ${ignored.join(", ")} (remove it, or pass --config)`);

  if (command === "check") {
    const baselineOption = values.baseline ? await readBaseline(resolve(cwd, values.baseline)) : undefined;
    const analyzeOptions = {
      provenance: !values["no-provenance"],
      ...(baselineOption !== undefined ? { baseline: baselineOption } : {}),
      // The default baseline is the report the previous run wrote, wherever --out put it.
      ...(values.out !== undefined ? { outDir: values.out } : {}),
    };
    let { report } = await analyze(config, analyzeOptions);
    if (values["accept-baseline"]) {
      const { path: acceptedFile, count } = writeAccepted(config, report.findings);
      console.error(`specgate: accepted ${count} finding(s) in ${acceptedFile}; commit it`);
      ({ report } = await analyze(config, analyzeOptions));
    }
    const outDir = resolve(config.root, values.out ?? config.output.dir);
    const files = writeReportFiles(report, outDir);
    console.log(renderConsole(report));
    console.log(`\nwrote ${files.json}\n      ${files.summary}\n      ${files.sarif}`);
    return exitCodeFor(report, values.strict);
  }

  if (command === "mutants") {
    const { report, host, testFiles } = await analyze(config, { provenance: false, baseline: null, accepted: false });
    const list = listValueMutants(
      report.units,
      host,
      config.root,
      TOOL,
      testFiles.map((f) => relativeTo(config.root, f)),
    );
    const written = writeValueMutants(list, resolve(config.root, values.out ?? config.output.dir));
    const byKind = new Map<string, number>();
    for (const m of list.mutants) byKind.set(m.kind, (byKind.get(m.kind) ?? 0) + 1);
    const kinds = [...byKind].map(([k, n]) => `${n} ${k}`).join(", ");
    console.log(
      `mutants: ${list.mutants.length} value change(s) in ${Object.keys(list.files).length} file(s)${kinds ? ` (${kinds})` : ""}`,
    );
    console.log(`wrote ${written}`);
    return 0;
  }

  if (command === "scope") {
    if (!values.since) {
      console.error("specgate scope: --since <ref> is required");
      return 1;
    }
    const { report, host, testFiles } = await analyze(config, { provenance: false, baseline: null, accepted: false });
    const list = listValueMutants(
      report.units,
      host,
      config.root,
      TOOL,
      testFiles.map((f) => relativeTo(config.root, f)),
    );
    const scope = scopeOf(report.units, changedLinesSince(config.root, values.since), list.mutants);
    process.stdout.write(values.json ? `${JSON.stringify(scope, null, 2)}\n` : renderScope(scope, values.since));
    return 0;
  }

  if (command === "docs") {
    const { report } = await analyze(config, { provenance: true, baseline: null });
    const outDir = resolve(config.root, values.out ?? config.output.docsDir);
    const paths = writeDocs(renderDocs(report), outDir);
    for (const p of paths) console.log(`wrote ${p}`);
    return 0;
  }

  console.error(`specgate: unknown command "${command}"\n`);
  console.log(USAGE);
  return 1;
}

async function readBaseline(path: string) {
  const { readFileSync } = await import("node:fs");
  const { isReport } = await import("./ir/schema.ts");
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isReport(parsed)) throw new Error(`${path} is not a specgate report`);
  return parsed;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
