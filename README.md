# specgate

[![ci](https://github.com/marbull-x-inc/specgate/actions/workflows/ci.yml/badge.svg)](https://github.com/marbull-x-inc/specgate/actions/workflows/ci.yml)
[![release](https://github.com/marbull-x-inc/specgate/actions/workflows/release.yml/badge.svg)](https://github.com/marbull-x-inc/specgate/actions/workflows/release.yml)
[![npm](https://img.shields.io/npm/v/%40marbull-x-inc%2Fspecgate)](https://www.npmjs.com/package/@marbull-x-inc/specgate)
[![license](https://img.shields.io/github/license/marbull-x-inc/specgate)](LICENSE)

A consistency gate between **TSDoc comments**, **tests** and **implementation** for TypeScript
codebases. It answers three questions in CI: is the logic kept apart from I/O, does every unit's
comment cover what its code determines, and would the tests notice if the code changed?

specgate never interprets prose. The items a comment must cover (each parameter, each value of a
union result, each error type that can leave the unit, each port it changes) are built from the
code and the type checker, and the comment is matched against them only by exact tokens. Its
checks never run tests or mutants either: they read the results and mutation reports other tools
wrote. Only `specgate mutate`, when you invoke it, runs your test command.

specgate is deliberately ignorant of your company. It does not know your issue tracker, your
layer names, your test-title conventions or your runner. Those come from a preset and a small
config. Its product is an **IR** (`schema/ir.schema.json`): a language-neutral JSON document
that dashboards and spec indexes consume without reading your sources.

Upgrading from 0.7? See [docs/migration-0.9.md](docs/migration-0.9.md).

## How it works

```ts
/**
 * Places an order for the given items and notifies the account.
 *
 * @remarks
 * The order is stored and the notification recorded in one transaction, so a failed store
 * never produces a message.
 * @param accountId - Owner of the order.
 * @param items - At least one item; all prices share one currency.
 * @returns The id of the new order.
 * @throws {@link EmptyOrderError} When `items` is empty; nothing is stored.
 * @throws {@link RangeError} When the prices mix currencies; nothing is stored.
 * @sideEffect Stores the order in `orders` and records a message in `notifications`, in one `tx`
 * transaction.
 */
async placeOrder(accountId: string, items: OrderItem[]): Promise<string>
```

```ts
test("stores a PLACED order with the summed total and notifies once", async () => {
  const { useCase, saved, sent } = setup(); // fakes for the four ports
  expect(await useCase.placeOrder("acc_1", twoJpyItems)).toBe("ord_1000");
  expect(saved).toEqual([{ orderId: "ord_1000", accountId: "acc_1", total: jpy(350), status: "PLACED" }]);
  expect(sent).toEqual([["acc_1", "ord_1000"]]);
});
```

- A **unit** is an operation another module can call: an exported function, a public method of
  an exported class, or an interface marked `@port`. Private helpers are part of the operation
  that reaches them and never become units. With `surface.mode: "referenced"` (default) an
  export must also be imported by a non-test module to count.
- Every surface file has a **class**: `io` (performs I/O: port implementations, clients),
  `composition` (wires `io` implementations into the rest, such as `src/main.ts`), or `pure`
  (everything else). Classes come from `files.io` and `files.composition` globs. A `pure` file
  imports no value from `io` or `composition` files, no I/O built-in and no package outside
  `pure.allow`, and reads no clock, random source, environment or global I/O: it takes those
  from ports passed in as parameters.
- The **comment** of a unit in a `pure` file must cover what the code determines: a summary, one
  `@param` per parameter, `@returns` unless the result is `void`, a code span in `@returns` for
  each value of a literal-union, enum or discriminated-union result, one `@throws {@link X}` per
  error type that can leave the unit (computed from `throw`, calls and `catch`), and a
  `@sideEffect` naming each port binding the unit changes through a `@command` method. Each
  method of a `@port` interface is marked `@query` or `@command`.
- A **test** is linked to the units its body **calls**, resolved by the type checker: directly,
  through a function of the test file, or from an `each` table. Titles carry nothing. Every
  function and method of a `pure` file needs a test that calls it.
- Whether a linked test would notice a change comes from a **mutation report** another tool
  wrote (Stryker's `mutation.json`), and from **value mutants** that `specgate mutants` lists
  for a runner: a surviving mutant is a change no test fails on. With a baseline, a survivor in
  a unit that is new or changed is a `fail` (the completeness gate).
- **Provenance** is recorded per unit from git: the commit that introduced it, the one that last
  changed it, and the PR number parsed from the squash-merge subject. That is how requirements
  are joined to code **without writing tracker ids into sources**; the join PR → ticket → frozen
  requirement lives in whatever consumes the IR.

The design is `docs/design/0005-clean-structure-for-mutation.md`.

## Install

```bash
bun add -d @marbull-x-inc/specgate
bunx specgate init --adapter vitest --ci
```

`init` writes `tsdoc.json` (extending `@marbull-x-inc/specgate/tsdoc.json`, which defines
`@port`, `@query`, `@command`, `@sideEffect`, `@acceptFinding` and `@supersedes`), a config and,
with `--ci`, a GitHub Actions workflow that publishes the Step Summary and SARIF (every action
pinned by SHA). With `--claude` it also sets up Claude Code (see [Claude Code: MCP server and
skill](#claude-code-mcp-server-and-skill)). With `--lint` it writes `specgate.biome.json` and
`specgate.eslint.mjs`: linter settings for the design 0005 checks one file shows (promises
nobody awaits, empty `catch`, constant conditions, cognitive complexity over 15; ESLint's
`no-constant-condition` also reports `while (true)`, which Biome's rule allows).
Extend one from your own config (`"extends": ["./specgate.biome.json"]`, or spread the ESLint
array); `init` never edits an existing linter config. The config is `specgate.config.ts` when the package
is installed and `specgate.config.json` otherwise, so that trying specgate through `bunx` /
`npx` before adding it works; `--format ts|json` chooses explicitly. When several config files exist, the first of
`specgate.config.{ts,mts,js,mjs,json}` is used and the others are named on stderr.

```ts
// specgate.config.ts
import { dddTs, defineConfig } from "@marbull-x-inc/specgate";

export default defineConfig({
  presets: [dddTs],
  surface: { include: ["src/application/**/*.ts", "src/domain/**/*.ts", "src/infra/**/*.ts"] },
  tests: { include: ["tests/**/*.test.ts"], adapter: "vitest" },
  // Every surface file is pure unless listed here.
  files: { io: ["src/infra/**"], composition: ["src/main.ts"] },
  pure: { allow: { zod: { throws: { "ZodType.parse": "ZodError" } } } },
  mode: "advisory", // "blocking" once the baseline is clean
});
```

## Commands

| Command            | Does                                                                                                                                                                                                                                                                                                                                                    | Deterministic |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `specgate init`    | `tsdoc.json` and a config skeleton; `--ci` a GitHub Actions workflow, `--claude` the Claude Code skill and `.mcp.json` entry, `--lint` Biome and ESLint fragments. `--adapter`, `--format ts\|json`, `--no-preset` (do not extend `ddd-ts`), `--force` (overwrite).                                                                                     | yes           |
| `specgate check`   | File classes, comments, tests and mutants: the rules below. Writes `.specgate/report.json` (IR), `summary.md` (GitHub Step Summary) and `report.sarif`. `--strict`, `--accept-baseline`, `--baseline <path>`, `--no-provenance`, `--out <dir>` (the next run with the same `--out` reads its baseline there).                                           | yes           |
| `specgate docs`    | Markdown per source file, from the IR: what (summary, parameters, `@throws` and side effects as computed from the code), why (`@remarks`), how (ports and operations actually called), the tests that call each unit and its mutant counts, plus `index.md` and `ports.md`. `--out <dir>`.                                                              | yes           |
| `specgate mutants` | Value changes Stryker never makes, in the code that units with a linked test own: a number `n` → `n + 1`, a string with a suffix, one element of a literal list, one entry of a module-level object, one word of a regex group removed. Writes `.specgate/mutants.json` for a runner; runs no test. `--out <dir>`. See [Value mutants](#value-mutants). | yes           |
| `specgate scope`   | `--since <ref>`: the functions and methods whose lines, helpers or read constants changed since the ref, with their owned line ranges as Stryker `--mutate` ranges and the ids of their value mutants for `specgate mutate run --only`. `--json` for scripts. See [The completeness gate](#the-completeness-gate).                                      | yes           |
| `specgate mutate`  | Runs the value mutants: `specgate mutants`, then `--command` once per change (only the test files that cover it, with a Stryker report), writing `reports/mutation/value.json`, then `specgate check`. The one command that runs your tests. `list` / `run` do the first two steps alone. See [Value mutants](#value-mutants).                          | no            |
| `specgate mcp`     | Serves the Model Context Protocol on stdin / stdout for coding agents: tools `check` (findings, filtered), `unit` (what a unit's comment must cover, its tests and its findings), `units` and `rules`. See [Claude Code: MCP server and skill](#claude-code-mcp-server-and-skill).                                                                      | yes           |

Every command takes `--cwd <dir>` (repository root) and, except `init` and `mcp`, `--config <path>`.
`mutate` takes `--root <dir>` for the repository root instead, since its `--cwd` is where the test
command runs. `specgate --help` prints the full list, `specgate mutate --help` the options of `mutate`.

### Rules

| Rule                              | Default | Meaning                                                                                                                                                                                                                                                                                                             |
| --------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **File classes**                  |         |                                                                                                                                                                                                                                                                                                                     |
| `pure-imports-io`                 | fail    | A `pure` file imports a value from an `io` file. Import only the port type (`import type`) and receive the implementation as a parameter.                                                                                                                                                                           |
| `imports-composition`             | fail    | A `pure` or `io` file imports a `composition` file, even only its types. Only composition files wire others together.                                                                                                                                                                                               |
| `pure-package`                    | fail    | A `pure` file imports a value from a package or built-in that `pure.allow` does not list. Allow the package, or move the code to an `io` file.                                                                                                                                                                      |
| `pure-io-module`                  | fail    | A `pure` file imports a built-in that performs I/O (`node:fs`, `node:net`, `node:http`, `node:child_process`, …). Move the code to an `io` file behind a port.                                                                                                                                                      |
| **Anti-patterns in `pure` files** |         |                                                                                                                                                                                                                                                                                                                     |
| `pure-clock`                      | fail    | A `pure` file reads the clock (`Date.now`, `new Date()`, `Date()`, `performance.now`, `process.hrtime`, `Temporal.Now`). Take the time from a clock port passed as a parameter.                                                                                                                                     |
| `pure-locale`                     | fail    | A `pure` file depends on the machine's time zone or locale (local `Date` getters and setters, `toLocale*` and `Intl` without a locale or `timeZone`, `localeCompare` without a locale, `new Date(y, m, …)`, date strings without an offset). Use UTC methods and an explicit locale and time zone.                  |
| `pure-random`                     | fail    | A `pure` file reads a random source (`Math.random`, `crypto.randomUUID`, random exports of `node:crypto`, modules in `pure.random`). Take ids and random values from a port.                                                                                                                                        |
| `pure-env`                        | fail    | A `pure` file reads the process environment (`process.env`, `process.argv`, `process.cwd`, `import.meta.env`, `Bun.env`, `Deno.env`). Pass the values in as parameters.                                                                                                                                             |
| `pure-io-global`                  | fail    | A `pure` file uses an I/O global (`fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `document`, `window`, …). Reach it through a port implemented in an `io` file.                                                                                                                                            |
| `pure-timer`                      | fail    | A `pure` file schedules work (`setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`, `requestAnimationFrame`). Use a scheduler port.                                                                                                                                                                        |
| `pure-log`                        | fail    | A `pure` file uses `console` or imports a module in `pure.log`. Return the information as a value and log it in an `io` file.                                                                                                                                                                                       |
| `pure-module-state`               | fail    | A `pure` file has a module-level `let` / `var`, a top-level statement that runs on import, or changes a module-level value. Keep state in parameters and return values.                                                                                                                                             |
| `pure-hidden-injection`           | fail    | A parameter's default builds a `@port` implementation, or a call in `pure.locators` fetches one. Make the caller pass the implementation.                                                                                                                                                                           |
| `pure-param-mutation`             | fail    | A `pure` file changes a value reached from a parameter (assignment, `++`, `delete`, `push` / `set` / …, `Object.assign`). Return a new value instead.                                                                                                                                                               |
| `pure-instance-mutation`          | fail    | A method in a `pure` file changes `this` outside the constructor. Return a new instance or value instead.                                                                                                                                                                                                           |
| `pure-react-hook`                 | fail    | A `pure` file calls a React or Preact hook (`useState`, `useEffect`, `useMemo`, …), or a project function outside `files.io` and `files.composition` that calls one. A hook runs only while a component renders; list the file in `files.io` and keep the logic in pure functions.                                  |
| `throw-non-error`                 | fail    | A `pure` file throws a value whose type is not an `Error`. Throw an `Error` subclass.                                                                                                                                                                                                                               |
| `call-unresolved`                 | fail    | A call in a `pure` file goes through `any`, so what it does and throws cannot be checked. Give the callee a type.                                                                                                                                                                                                   |
| **Documented contract**           |         |                                                                                                                                                                                                                                                                                                                     |
| `doc-summary`                     | fail    | A unit in a `pure` file (exported function, public method, `@port` interface) has no doc comment, or one without a summary. Write a summary sentence.                                                                                                                                                               |
| `doc-param`                       | fail    | A parameter of a `pure` unit has no `@param`, or a `@param` names no parameter (names compared exactly). Write one `@param` per parameter, named as in the signature.                                                                                                                                               |
| `doc-returns`                     | fail    | A `pure` unit returns something other than `void` / `Promise<void>` and has no `@returns`. Add `@returns`.                                                                                                                                                                                                          |
| `doc-returns-variant`             | fail    | `@returns` does not name in a code span a value of the literal-union or enum result, a discriminant of the discriminated-union result, or `undefined` / `null`. Name each value the message quotes in backticks.                                                                                                    |
| `doc-type-property`               | fail    | A property of an exported interface or object type alias that a `pure` unit takes or returns has no doc comment. Document the property on the type.                                                                                                                                                                 |
| `port-method-kind`                | fail    | A `@port` method carries neither `@query` nor `@command`, or both. Mark it `@query` (reads only) or `@command` (changes the state behind the port).                                                                                                                                                                 |
| `doc-io-file`                     | fail    | An `io` file has no `@packageDocumentation` comment. Add one saying what the file talks to.                                                                                                                                                                                                                         |
| `doc-throws`                      | fail    | The `@throws {@link X}` tags of a unit in a `pure` file do not name exactly the error types that can leave it (throws in its body, calls into `pure` functions, `@throws` of ports and other declarations, built-ins, `pure.allow` throws, less what `catch` handles). Add the missing tags, remove the extra ones. |
| `side-effect-undeclared`          | fail    | A unit in a `pure` file reaches a `@command` method of a `@port` on a binding (`orders`, `deps.orders`) that no code span of its `@sideEffect` names, or has no `@sideEffect` at all. Name each changed port in `@sideEffect`.                                                                                      |
| `side-effect-extra`               | fail    | `@sideEffect` names a binding in a code span on which the unit reaches no `@command` method. Remove it, or mark the port method `@command`.                                                                                                                                                                         |
| `side-effect-partial`             | fail    | On some path a `@command` call runs and then an error can leave the unit, so the change stays half done. Run the steps in a transaction listed in `sideEffects.transactions`, do the commands last, or return the failure as a value.                                                                               |
| **Tests**                         |         |                                                                                                                                                                                                                                                                                                                     |
| `unit-no-test`                    | fail    | No test calls a function or method of a `pure` file, directly, through a function of the test file or an `each` table. Write a test that calls it.                                                                                                                                                                  |
| `test-failed`                     | fail    | With `tests.results`: a test linked by call failed, or did not run, in the runner's JUnit XML or Vitest / Jest JSON. Fix the code or the test, and run the suite before `check`.                                                                                                                                    |
| `test-results-unreadable`         | warn    | An input of `tests.results` is missing or not a JUnit XML or Jest / Vitest JSON report, so `test-failed` did not run. Point `tests.results` at the file the runner writes in the same job.                                                                                                                          |
| `test-expected-from-impl`         | fail    | A test compares a unit's result with a constant or function of the unit's own module, so the expected value moves with the implementation. Write the expected value as a literal in the test.                                                                                                                       |
| `test-mocks-pure`                 | fail    | A test mocks a `pure` module (`vi.mock`, `jest.mock`, `mock.module`). Call the real code; fake only ports, passed in as parameters.                                                                                                                                                                                 |
| `test-nondeterministic`           | warn    | A test reads the clock, a random source, a timer or the network (`Date.now`, `Math.random`, `setTimeout`, `fetch`, …). Pass fixed values or fake ports instead.                                                                                                                                                     |
| `test-no-assertion`               | fail    | A test calls no `expect`, `assert` or `fc.assert`, and no Testing Library `getBy*` or `findBy*` query (one throws when nothing matches), in its body or in a function of the test file it calls. Assert on the result.                                                                                              |
| `test-tautology`                  | warn    | A linked test takes its cases from the collection the unit checks membership in, so removing an element cannot fail it. Write the expected values in the test.                                                                                                                                                      |
| `pbt-missing`                     | fail    | A function or method in a file that `pbt.require` matches is called by no test that runs a property (`fc.assert` or `fc.check`). Add a property-based test for it.                                                                                                                                                  |
| **Mutants**                       |         |                                                                                                                                                                                                                                                                                                                     |
| `mutant-survived`                 | warn    | With `mutation.report`: a mutant no linked test failed on (Survived), or one no test ran (NoCoverage). Add an assertion that fails on the change, or accept it with `@acceptFinding mutant-survived Mutator <reason>`.                                                                                              |
| `unit-not-executed`               | warn    | With `mutation.report`: the unit has linked tests, yet every mutant in it is NoCoverage. The tests stub the unit or call another implementation.                                                                                                                                                                    |
| `mutation-design-leak`            | fail    | With `mutation.report`: a mutant in a `pure` file ended in RuntimeError, usually a promise with no rejection handler (use a floating-promise lint), else I/O or a timer the rules missed. Timeouts count as detected.                                                                                               |
| `mutation-report-unreadable`      | warn    | `mutation.report` is missing, not JSON, or not a mutation-testing-report-schema report; the mutation rules did not run. Fix the path or rerun the mutation tool.                                                                                                                                                    |
| `decision-collection-truncated`   | info    | A collection holds more elements than `decisions.collectionLimit`; value mutants change only the first ones. Raise the limit if the rest matter.                                                                                                                                                                    |
| **Housekeeping**                  |         |                                                                                                                                                                                                                                                                                                                     |
| `tsdoc-syntax`                    | warn    | Undefined tags or malformed TSDoc. Put tag names and object literals in backticks or fenced code; `tsdoc.jsdoc: true` accepts JSDoc conventions.                                                                                                                                                                    |
| `surface-empty`                   | warn    | No unit was extracted. Check `surface.include` / `surface.exclude`, `surface.mode` and the tsconfig the config points to.                                                                                                                                                                                           |
| `operation-removed`               | fail    | An operation of the previous report is gone and nothing `@supersedes` it. Add `@supersedes` on the replacement, or accept the removal.                                                                                                                                                                              |
| `accept-tag-invalid`              | fail    | An `@acceptFinding` tag names an unknown rule, or gives no value or no reason. Write `@acceptFinding <rule-id> <value> <reason>`.                                                                                                                                                                                   |
| `accept-tag-unused`               | warn    | An `@acceptFinding` tag no longer matches a finding on its unit. Remove it.                                                                                                                                                                                                                                         |
| `baseline-stale`                  | info    | The default baseline (`.specgate/report.json`, or `<out>/report.json` with `--out`) was written on another revision or config, so change-detection findings are one step lower. Pass `--baseline` to compare on purpose.                                                                                            |

Severity per rule is configuration (`fail` / `warn` / `info` / `off`). In `mode: "advisory"` (the
default) the exit code is always 0; `--strict` or `mode: "blocking"` exits 1 on any `fail`. Every
rule runs on every check: the rules about `pure` files apply to whatever the config classifies as
`pure`, the mutation rules need `mutation.report`, `test-failed` needs `tests.results`,
`pbt-missing` needs `pbt.require`, and `operation-removed` and the completeness gate need a
baseline report. `specgate mcp`'s `rules` tool returns the same table with the
severity your config sets.

`test-nondeterministic` defaults to `warn`. In benchmark 0004 all 40 reviewed findings were real
reads of the clock, a random source, a timer or the network, but in 37 of them the assertion did
not depend on the value read, so the test could not fail because of it. Set it to `fail` in
`rules` if your tests should never read them.

### Adopting in a repository with history

On code that was not written for specgate, `check` starts with many findings. These settings
make the first run useful instead of red:

- Keep `mode: "advisory"` (the default): every finding is reported, the exit code stays 0.
- Classify the files first. List port implementations, database and HTTP clients in
  `files.io` and the wiring in `files.composition`; a file left unlisted is `pure` and gets every
  `pure` rule. The `pure-*` findings on a file that really performs I/O mean it belongs in
  `files.io`.
- `tsdoc: { jsdoc: true }` accepts JSDoc conventions (`@name`, `@category`, `@param {type}`, `{`
  in examples) without messages; `tsdoc-syntax` is `warn` by default anyway.
- `specgate check --accept-baseline` records the current `fail` / `warn` findings in
  `specgate.accepted.json` (commit it). Later runs report those as `info` with `accepted: true`
  and fail only on new ones, so `mode: "blocking"` can be switched on the same day. Findings are
  matched by rule, file, unit, test and message, not by line; rerun `--accept-baseline` after
  fixing some to shrink the file.
- For a single finding you have reviewed and know to be wrong, prefer a tag on the unit, next to
  the code and with the reason:

  ```ts
  /**
   * Counts the words of a text.
   * @acceptFinding mutant-survived ConditionalExpression the branch only skips work the loop would do anyway
   * @acceptFinding pure-clock "Date.now" the value is only logged in development builds
   */
  ```

  `@acceptFinding <rule-id> <value> <reason>`: the value as the finding quotes it (for the doc
  rules, the item the message quotes; a trailing `()` may be written or left out, so
  `"Date.now()"` and `"Date.now"` both match), `Mutator` or `Mutator:"replacement"` for
  `mutant-survived`, or `*` for every finding of the rule on the unit. The matching finding
  becomes `info` with `accepted: true` and `acceptedReason` (in SARIF, an in-source
  suppression). A tag with an unknown rule or no reason is `accept-tag-invalid`; one that no
  longer matches a finding is `accept-tag-unused`. `--accept-baseline` does not record findings a
  tag accepts. The Step Summary lists every finding a tag accepted, with its reason, in its own
  section.

### Linked is not the same as tested

A test is linked to a unit when its body calls it. `unit-no-test` asks that every function and
method of a `pure` file has one; the other test rules check that the link means something: the
test asserts (`test-no-assertion`), compares with a literal rather than the unit's own constants
(`test-expected-from-impl`), calls the real `pure` code instead of a mock (`test-mocks-pure`),
does not read the clock or the network (`test-nondeterministic`), does not take its cases from
the collection the unit checks (`test-tautology`) and, with `tests.results`, passed in the run
(`test-failed`).

None of that shows whether the test pins down what the implementation decided: a test can call
`toWeeks(14)` and assert that the result is a number, and pass whether the code divides by 7 or
by 8. Only a change to the code tells. That is what the mutation report and value mutants below
are for.

### Reading a mutation report

A mutation tool changes the code (a flipped condition, a removed call, a changed operator) and
runs the tests; a change no test fails on survives. `specgate check` never runs mutants itself. Set
`mutation.report` to the JSON report another tool wrote in the same CI job (Stryker's
`mutation.json`, or any tool that writes the
[mutation-testing-report-schema](https://github.com/stryker-mutator/mutation-testing-elements/tree/master/packages/report-schema)),
and run it before `check`:

```bash
npx stryker run --reporters json   # writes reports/mutation/mutation.json
npx specgate check                 # with mutation: { report: "reports/mutation/mutation.json" }
```

Each mutant is mapped to the unit whose lines it changed, to every unit that reaches it through a
private helper or same-module function, and to every unit that reads the module-level constant
(a regex, a schema, an object, a collection) it changed. Mutants that map to no unit are counted
in the Step Summary. `units[].mutation` holds the counts; the Step Summary shows them per unit
with a score (killed over killed, survived and not covered), and `specgate docs` adds them to
each unit's page and a score column to the index. `mutant-survived` reports each mutant
the linked tests let through, `unit-not-executed` a unit that its tests never run, and
`mutation-design-leak` a mutant in a `pure` file that ended in RuntimeError (a `Timeout` counts as
detected and is not reported). An
equivalent mutant (one no test can tell apart) is accepted next to the code with
`@acceptFinding mutant-survived EqualityOperator:"age > 18" <reason>`, or with
`check --accept-baseline`: the fingerprint holds the unit, the mutator and the replacement but not
the line, so it stays accepted when code moves. `mutation.findings: "unit"` gives one finding per unit instead of one per
mutant, and `mutation.exclude` keeps code tested outside this config out of the findings. specgate
does not check that the report is newer than the sources.
Design: `docs/design/0003-mutation-report.md`.

### The completeness gate

With a baseline report from the same revision line, `mutant-survived` becomes a `fail`, whatever
its configured severity, for a unit that is new or whose code changed since the baseline (its
body, the helpers it reaches and the module-level constants it reads: `units[].codeHash`), until
a test kills the mutant or `@acceptFinding` accepts it. Any other unit fails only when it has
more survivors (Survived plus NoCoverage) than in the baseline. The gate counts survivors, not a
score. A stale baseline (`baseline-stale`) turns it off. A pull request can mutate only what it
touched:

```bash
npx specgate scope --since origin/main          # units, Stryker ranges, value-mutant ids
npx stryker run --mutate "$(npx specgate scope --since origin/main --json | jq -r '.ranges | join(",")')"
npx specgate check
```

A scheduled run mutates everything and refreshes the baseline. The Step Summary adds a
"Completeness by unit" table: linked tests and their outcomes in `tests.results`, mutants
killed / surviving / accepted, whether a property test runs, and the bindings the unit changes.
Files matched by `pbt.require` also need a linked test that runs a property (`fc.assert` or
`fc.check`); `pbt-missing` reports the functions and methods without one.

### Value mutants

Stryker never changes a number literal, never changes a non-empty string into another non-empty
string, and never removes one element of a list, one entry of an object or one word of a regex
group. Those are often the values that matter most (a default of `0`, a status `413`, a deny
list). `specgate mutants` lists one such change per value site in the code that units with a
linked test own (their lines, the helpers they reach, the constants and collections they read),
skipping type positions, imports, `typeof` checks, thrown messages and property keys
(`decisions.widen` adds parameter defaults, offsets from a parameter and more; see
[docs/config.md](docs/config.md#decisions)). `specgate mutants` runs no test: `specgate mutate`,
the one command that runs your test command, applies each change, runs the tests and writes a
mutation-testing-report-schema report with `mutatorName: "Value"`. With Stryker's report it runs only the test files that cover the
changed line (`coveredBy`), or, for a module-level constant, the code that reads it (`readers` in
`mutants.json`); when nothing tells which tests run a site, it runs the whole command.

```bash
npx stryker run --reporters json                       # reports/mutation/mutation.json
npx specgate mutate --command "npx vitest run --bail=1 {files}"
# = specgate mutants, the runner, then specgate check with
#   mutation: { report: ["reports/mutation/mutation.json", "reports/mutation/value.json"] }
```

`specgate mutate list` and `specgate mutate run` run the first two steps on their own
(`specgate mutate --help` lists the options).

`mutant-survived` names a value change in plain terms (``useCounter: the default
`initialValue` 0 → 1 survived``), and an equivalent one is accepted with
`@acceptFinding mutant-survived Value:"the default \`initialValue\` 0 → 1" <reason>`. A test that
iterates the collection the unit checks (`it.each(DENIED)`) passes whatever the collection holds,
so removing an element never fails it; `test-tautology`reports such a test.
Design:`docs/design/0004-value-mutants.md`.

## The coding procedure specgate assumes

1. **Read the ticket.** Requirements (acceptance criteria) and design decisions live in your
   tracker; nothing from there is copied into code.
2. **Ports first.** Everything the logic needs from outside (storage, messages, the clock, ids)
   is an interface marked `@port`, each method `@query` (reads only) or `@command` (changes the
   state behind the port). Implementations go in `io` files. `specgate docs` lists the ports that
   already exist (`ports.md`).
3. **Write the public signature** in a `pure` file, taking the ports as parameters or
   constructor fields. The body throws `not implemented`.
4. **Write the comment.** Summary, `@remarks` (why), `@param` for each parameter, `@returns`
   (with a code span for each variant of a union result), one `@throws {@link X}` per error type,
   `@sideEffect` naming the port bindings it changes. The MCP `unit` tool lists what the
   signature requires.
5. **Write the tests (red).** Call the unit with fakes for its ports, assert on the result and on
   the fakes' state, with expected values written as literals.
6. **Implement (green).** Split the body however you like; private helpers are invisible to the
   gate, and `doc-throws` and `side-effect-*` follow them.
7. **`specgate check`.** No `fail`; the IR is updated.
8. **Mutate what changed.** `specgate scope --since origin/main`, a mutation run on those ranges
   (and value mutants), then `check` again: every survivor in a unit you touched is a `fail`
   until a test kills it or `@acceptFinding` explains why it cannot.
9. **Pull request.** The Step Summary lists the findings and the completeness of each unit.

Changing an existing operation starts at step 4: edit the comment first. `check` reports the
items the new code adds (a parameter, a result variant, an error, a changed port) until the
comment names them. Removing an operation is `operation-removed` unless the replacement carries
`@supersedes`.

## Side effects are state, not calls

A side effect is a call to a `@command` method of a `@port`. specgate computes, for each
function and method of a `pure` file, the bindings those calls go through (`orders`,
`deps.orders`), through private helpers and callbacks, and compares them with the code spans of
`@sideEffect` (`side-effect-undeclared`, `side-effect-extra`). `side-effect-partial` reports a
path on which a command runs and then an error can leave the unit, so the change stays half
done; methods listed in `sideEffects.transactions` (`TransactionRunner.run`) run their callback
as one step. Tests assert on the state of the port fakes after the call, never on which methods
were invoked.

## Claude Code: MCP server and skill

The package ships a local MCP server and a Claude Code skill, so that an agent editing a
repository runs the gate while it works instead of after the pull request.

```bash
bunx specgate init --claude   # or: npx specgate init --claude
```

writes `.claude/skills/specgate/SKILL.md` (copied from `skills/specgate/SKILL.md` in the package)
and adds the server to `.mcp.json`, keeping any servers already there (an existing `specgate`
entry is kept unless `--force`):

```json
{
  "mcpServers": {
    "specgate": { "command": "npx", "args": ["@marbull-x-inc/specgate", "mcp"] }
  }
}
```

Use `"command": "bunx"` with the same arguments in a Bun-only setup. To install by hand, copy
`node_modules/@marbull-x-inc/specgate/skills/specgate/SKILL.md` to `.claude/skills/specgate/` (or
`~/.claude/skills/specgate/` for every repository) and add the entry above.

`specgate mcp` serves on stdin / stdout in the directory it is started in (`--cwd` to change it).
Every tool takes optional `cwd` (relative to that directory) and `config`, runs the same analysis
as `check` without git provenance, and returns JSON. Importing a config runs it, so both must stay
inside the directory the server was started in (symlinks are followed) and `config` must be named
`specgate.config.{ts,mts,js,mjs,json}`:

| Tool    | Arguments                                                                    | Returns                                                                                                                                                                                                                                                    |
| ------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check` | `file`, `unit`, `rule`, `severity`, `includeAccepted`, `limit` (50), `write` | mode, exit code, summary and the matching findings (accepted ones only with `includeAccepted`); with `write: true` also the report files `check` writes                                                                                                    |
| `unit`  | `id` (required)                                                              | signature, `mustDocument` (summary, each `@param`, whether `@returns` is needed), the comment's summary and remarks, the tests that call it and their outcomes, the error types and port bindings it reaches, port calls, mutant counts, accepts, findings |
| `units` | `file`, `query`, `withFindings`, `limit` (200)                               | unit ids with file, line, kind, file class, linked test count and unaccepted finding counts                                                                                                                                                                |
| `rules` | `rule`                                                                       | every rule (or one) with its default severity, the severity the config sets and what a finding means                                                                                                                                                       |

The skill tells the agent how to use those tools, the working loop (comment, tests and code
together, then `check`, then mutants), how to write comments that pass, design 0005's file
classes and tags (`@port`, `@query`, `@command`, `@sideEffect`) and when `@acceptFinding` is
appropriate.

The server is part of the package and adds no dependency: it implements the JSON-RPC framing of
the MCP stdio transport itself (protocol versions 2024-11-05 to 2025-11-25 with the `initialize`
handshake, and 2026-07-28 without it). A config written in TypeScript or JavaScript is imported
once per server process under Bun; restart the server after changing it.

## Writing TSDoc that parses

TSDoc treats `@word` anywhere as a tag and `{` as the start of an inline tag. Put tag names and
code in backticks (`` `@sideEffect` ``), and use fenced code blocks for longer code. `<` and `>` in
prose are fine. A tag that neither TSDoc nor the shipped `tsdoc.json` defines is `tsdoc-syntax`.

## Configuration

Every option, with defaults, is in [docs/config.md](docs/config.md). Keys a config sets that
specgate does not know are ignored, so a config written for 0.7 still loads.

## Example

[`examples/shop`](examples/shop) is a small order-taking domain (flat `src/`, jest, English
prose): ports, use cases and domain functions, most documented and tested, one use case neither.
[`examples/shop-expected`](examples/shop-expected) is what `check` and `docs` produce from it:
the Step Summary with its findings and the docs. The integration tests regenerate it on every
run, so it never drifts from the code.

## Known limitations

- `surface.mode: "referenced"` sees named, namespace and re-exported imports. A class resolved
  only by a DI container through a string token, or loaded only by `import()`, is not counted as
  referenced; use `mode: "exported"` or `classPattern` for such modules.
- A test is linked through its own body, the functions of its own file and `each` tables. A call
  made in a helper module shared by several test files, or through a container, does not link
  the test to the unit.
- TSDoc parses `@word` anywhere as a tag and `{` as an inline tag. Put tag names and object
  literals in backticks or fenced code.
- specgate does not check that a mutation report or test results are newer than the sources;
  run them in the same CI job, before `check`.
- Windows paths are normalised to POSIX in the IR but the tool has only been exercised on
  macOS and Linux.
- Performance has been measured on single files (a 967-line use case in a 1,200-file monorepo
  checks in under 3 seconds). Whole-repository runs on large monorepos are not yet measured.

## IR

`schema/ir.schema.json` is the contract for consumers (regenerate with `bun run schema:emit`).
Version 2 carries the surface files with their class, units (file class, the tests that call
them, the error types and port bindings computed from the code, mutant counts, provenance),
ports, tests (with the units each one calls), findings and a summary. Nothing in it refers to
TypeScript syntax or to a tracker. `schema/ir.schema.v1.json`, the version 1
schema that 0.7 emitted, is still exported for one release; see [docs/migration-0.9.md](docs/migration-0.9.md#ir-version-2).

## Development

```bash
bun install
bun run verify          # lint + typecheck + test + build (what CI runs)
bun run example:refresh # regenerate examples/shop-expected after changing check / docs output
bun run schema:emit     # regenerate schema/ir.schema.json after changing src/ir/schema.ts
```

The example is a flat `src/` + jest project with English prose so that assumptions from any one
company cannot hide in the core. See [CONTRIBUTING.md](CONTRIBUTING.md).

Requires Node 24+ (Node 26 is used in CI) or Bun 1.2+.

## Status

0.9: design 0005 is the whole tool (upgrading from 0.7: see
[docs/migration-0.9.md](docs/migration-0.9.md)). The public API (`analyze`, `defineConfig`,
`dddTs`) and the IR are expected to change before 1.0.

## Releasing

Releases are cut from `main` by a version tag; `.github/workflows/release.yml` verifies, builds,
publishes to npm with provenance (npm Trusted Publishing, no stored token) and creates the GitHub
Release.

```bash
bun run version:patch   # or version:minor / version:major — bumps package.json and tags vX.Y.Z
git push --follow-tags
```

The package ships `dist/` (ESM + `.d.ts`, built by `tsc`) so that Node runs it without a
TypeScript loader; under Bun the `bun` export condition points at `src/`.
