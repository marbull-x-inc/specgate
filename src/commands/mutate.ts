/**
 * `specgate mutate`: value mutants (docs/design/0004-value-mutants.md) as one command.
 *
 * Every other command is static: it reads the code, the tests and the reports, and runs no test.
 * This is the one command that runs the project's test command, and only when it is invoked: it
 * applies each value change, runs the tests and writes the report that `specgate check` reads.
 *
 *   specgate mutate [all]   specgate mutants → run → specgate check
 *   specgate mutate list    specgate mutants (writes .specgate/mutants.json)
 *   specgate mutate run     apply each listed change and run the tests (writes the value report)
 */
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { main as runRunner } from "../mutate/runner.ts";

export const MUTATE_USAGE = `specgate mutate [command] [options]

Commands
  all (default)  specgate mutants, then run, then specgate check
  list           specgate mutants: write the value changes to --mutants
  run            apply each change, run the tests, write the value report to --out

Options
  --command <cmd>      Test command (run, all). {files} is replaced by the selected test files,
                       else they are appended. Stop at the first failure (vitest --bail=1, jest --bail).
  --stryker <path>     Stryker report with coveredBy, for test selection
                       (default: reports/mutation/mutation.json when it exists)
  --out <path>         Value report (default: reports/mutation/value.json)
  --mutants <path>     Value-change list (default: .specgate/mutants.json)
  --cwd <dir>          Where the test command runs, relative to the root (a monorepo package)
  --concurrency <n>    Parallel runs in sandboxes (default: logical cores - 1)
  --timeout-ms <n>     Fixed timeout per run (default: as Stryker, from each selection's own time)
  --only <ids>         Comma-separated value-mutant ids (run)
  --config <path>      specgate config (list, all)
  --root <dir>         Project root (default: current directory)

specgate check reads the value report only when mutation.report lists it, for example
  mutation: { report: ["reports/mutation/mutation.json", "reports/mutation/value.json"] }
`;

/** The two static commands `mutate` runs around the runner, given their arguments after the name. */
export interface MutateSteps {
  mutants(args: string[]): Promise<number>;
  check(args: string[]): Promise<number>;
}

const write = (text: string): void => {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
};

export async function mutate(argv: string[], steps: MutateSteps): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      command: { type: "string" },
      stryker: { type: "string" },
      out: { type: "string", default: "reports/mutation/value.json" },
      mutants: { type: "string", default: ".specgate/mutants.json" },
      cwd: { type: "string", default: "." },
      concurrency: { type: "string" },
      "timeout-ms": { type: "string" },
      only: { type: "string" },
      config: { type: "string" },
      root: { type: "string", default: "." },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const command = positionals[0] ?? "all";
  if (values.help || !["all", "list", "run"].includes(command)) {
    write(MUTATE_USAGE);
    return values.help ? 0 : 2;
  }
  const root = resolve(values.root);
  const staticArgs = ["--cwd", root, ...(values.config ? ["--config", values.config] : [])];

  if (command === "list" || command === "all") {
    const code = await steps.mutants([...staticArgs, "--out", dirname(values.mutants)]);
    if (code !== 0) return code;
    if (command === "list") return 0;
  }

  if (!values.command) {
    process.stderr.write("specgate mutate: --command is required (the test command to run per change)\n");
    return 2;
  }
  const stryker =
    values.stryker ??
    (existsSync(join(root, "reports/mutation/mutation.json")) ? "reports/mutation/mutation.json" : undefined);
  const concurrency = values.concurrency ?? String(Math.max(1, availableParallelism() - 1));
  const runArgs = [
    "--root",
    root,
    "--mutants",
    values.mutants,
    "--command",
    values.command,
    "--out",
    values.out,
    "--cwd",
    values.cwd,
    "--concurrency",
    concurrency,
    ...(stryker ? ["--stryker", stryker] : []),
    ...(values["timeout-ms"] ? ["--timeout-ms", values["timeout-ms"]] : []),
    ...(values.only ? ["--only", values.only] : []),
  ];
  if (!stryker) process.stderr.write("specgate mutate: no Stryker report; every change runs the whole test command\n");
  const ran = await runRunner(runArgs);
  if (ran !== 0 || command === "run") return ran;

  write(`specgate mutate: specgate check (it reads ${values.out} when mutation.report lists it)`);
  return steps.check(staticArgs);
}
