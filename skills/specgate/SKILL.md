---
name: specgate
description: Use when working in a TypeScript repository that runs specgate (a specgate.config.{ts,js,json} file, @marbull-x-inc/specgate in package.json, or a .specgate/ directory) — writing or changing exported functions, public methods, @port interfaces or their TSDoc comments and tests, resolving specgate check findings, killing surviving mutants, configuring specgate, or accepting a finding with @acceptFinding.
---

# specgate

specgate is a gate between **TSDoc comments**, **tests** and **implementation**. It extracts the
public units of a repository (exported functions, public methods of exported classes, `@port`
interfaces), classifies every surface file as `pure`, `io` or `composition`, links each test to
the units it calls, and reports findings. Its checks never run tests or mutants (only
`specgate mutate`, when invoked, runs the test command) and never interpret prose: it builds the list of what a comment must cover from the code and the types, and compares
exact tokens (parameter names, code spans, `{@link X}` targets, tags) with that list. Whether a
test would notice a change comes from a mutation report another tool wrote.

## Tools to use

When the `specgate` MCP server is connected (tools `check`, `unit`, `units`, `rules`), prefer it
over the CLI: it returns JSON and filters for you.

| Need                                                     | MCP tool                       | CLI                                        |
| -------------------------------------------------------- | ------------------------------ | ------------------------------------------ |
| Findings after a change                                  | `check` with `file` or `unit`  | `npx specgate check --no-provenance`       |
| What one unit's comment must cover, its tests, findings  | `unit` with `id`               | read `.specgate/report.json` after `check` |
| Find a unit id                                           | `units` with `query` or `file` | —                                          |
| What a rule means and how to fix it; configured severity | `rules` with `rule`            | README "Rules" table                       |

Unit ids: `Target#operation` for a method, `operation` for a function, the interface name for a
port. `unit` also returns the tests that call the unit, the error types (`throws`) and port
bindings (`sideEffects`) computed from its code, and its mutant counts.

Other commands: `specgate init` (tsdoc.json, config; `--ci` workflow; `--claude` this skill and
`.mcp.json`; `--lint` linter fragments), `docs` (Markdown from the IR), `mutants` (value mutants
for a mutation runner), `scope --since <ref>` (the units and line ranges a change touches, for a
mutation run). `check` writes `.specgate/report.json` (the IR), `summary.md` and `report.sarif`.
There is no command that writes comments or tests for you.

## Working loop

1. Before editing a unit, call `unit` (or `check` with `unit`) to see its current findings, what
   its comment must cover and which tests call it.
2. Edit the comment, the code and the tests together. The comment states what the code does;
   the test calls the unit and asserts on the result; specgate checks that they agree.
3. Call `check` with `file` set to the files you touched. Resolve every `fail`, then the `warn`
   findings that your change introduced. Leave findings on code you did not touch alone unless
   asked.
4. When a finding is unclear, call `rules` with its rule id before changing anything.
5. When the repository runs mutation testing, mutate what you changed:
   `npx specgate scope --since origin/main` lists the units and the Stryker `--mutate` ranges;
   run the mutation tool the repository uses on them, then `check` again. Every surviving
   mutant in a unit you added or changed is a `fail` (the completeness gate): add an assertion
   that fails on the change.
6. Never silence a finding by deleting a test, weakening an assertion, or making the comment
   vaguer. Fix the cause, or accept the finding with a reason (below) when it is a false positive
   the user agrees with.

## File classes

`files.io` and `files.composition` (globs) classify the surface; every other surface file is
`pure`. A `pure` file holds logic and `@port` interfaces. It must not import values from `io` or
`composition` files (`import type` of a port is fine), I/O built-ins (`node:fs`, …) or packages
outside `pure.allow` (`pure-imports-io`, `imports-composition`, `pure-io-module`,
`pure-package`). An `io` file implements ports and starts with a `@packageDocumentation`
comment (`doc-io-file`). A `composition` file wires `io` implementations into `pure` code; nothing
else imports it.

A `pure` file reads no clock, random source, environment, I/O global or timer, does not log,
keeps no module-level state, does not build its own port implementations, changes neither its
arguments nor `this` outside a constructor (return new values), calls nothing typed `any` and
throws only `Error` subclasses (`pure-clock`, `pure-locale`, `pure-random`, `pure-env`,
`pure-io-global`, `pure-timer`, `pure-log`, `pure-module-state`, `pure-hidden-injection`,
`pure-param-mutation`, `pure-instance-mutation`, `throw-non-error`, `call-unresolved`), and
calls no React hook (`pure-react-hook`: a hook file belongs in `files.io`). Take
each of these from a port passed as a parameter, or move the code to an `io` file. If a file
flagged this way really performs I/O, it belongs in `files.io`: tell the user rather than
changing the config yourself.

## Writing comments that pass

For each unit in a `pure` file:

- A summary sentence (`doc-summary`).
- One `@param name - …` per parameter, named exactly as in the signature; destructured
  parameters need none (`doc-param`).
- `@returns …` unless the result is `void` / `Promise<void>` / `never` (`doc-returns`). When the
  result is a literal union, an enum or a discriminated union, or can be `undefined` / `null`,
  name each value in a code span (`doc-returns-variant`). A code span names a value when it is
  exactly one of its spellings: `"ok"`, `'ok'` or `ok` for the string `"ok"`; `Color.Red`, `Red`
  or the member's value for an enum member; `true`, `0`, `undefined`, `null` as written; for a
  discriminant also `kind: "ok"`.
- One `@throws {@link ErrorType} …` per error type that can leave the unit, no more
  (`doc-throws`). specgate computes the set from `throw`, calls into `pure` functions, `@throws`
  of ports and other declarations, built-ins such as `JSON.parse`, and `pure.allow` throws, less
  what `catch` handles; its message names the exact types.
- A doc comment on every property of an exported object type the unit takes or returns
  (`doc-type-property`).
- `@sideEffect` naming in code spans each port binding the unit changes (below).
- TSDoc treats `@word` anywhere as a tag and `{` as an inline tag: put tag names and object
  literals in backticks, and code in fenced blocks. A tag that neither TSDoc nor specgate's
  `tsdoc.json` defines is `tsdoc-syntax`.

```ts
/**
 * Places an order.
 * @param order - the order to place
 * @param clock - where the current time comes from
 * @returns `placed` when stock covers every line, `backordered` otherwise
 * @throws {@link EmptyOrderError} when the order has no lines
 */
export function placeOrder(order: Readonly<Order>, clock: Clock): "placed" | "backordered";
```

## Ports and side effects

Each method of a `@port` interface carries exactly one modifier: `@query` (reads only) or
`@command` (changes the state behind the port) (`port-method-kind`). A unit that reaches
`@command` methods names those bindings in code spans in a `@sideEffect` block:

```ts
/**
 * Orders as stored.
 * @port
 */
export interface OrderRepository {
  /**
   * Finds an order.
   * @param id - the order id
   * @returns the order, or `undefined` when there is none
   * @query
   */
  find(id: string): Promise<Order | undefined>;
  /**
   * Stores an order.
   * @param order - the order to store
   * @command
   */
  save(order: Order): Promise<void>;
}

/**
 * Places an order and notifies the account.
 * @sideEffect stores the order in `orders` and queues one message in `notifier`
 */
```

`side-effect-undeclared` reports a binding the unit changes that no code span names (or a
missing `@sideEffect`), `side-effect-extra` a code span naming a binding it never changes. A
binding is written as at the call, without `this.`: `orders`, `deps.orders`; through a helper,
the caller's argument. `side-effect-partial` reports a path where a command runs and then an
error can leave the unit: put the commands last, run them in a method listed in
`sideEffects.transactions`, or return the failure as a value.

## Writing tests that pass

A test is linked to the units its body calls: directly, through a function of the same test
file, or from an `each` table. Titles carry nothing, so name tests for people.

- Every function and method of a `pure` file needs a test that calls it (`unit-no-test`). A call
  made only in a helper module shared by several test files does not link.
- Assert on the result (`test-no-assertion`), with expected values written as literals, not with
  the module's own constants or functions (`test-expected-from-impl`).
- Call the real `pure` code; fake only ports, passed in as parameters (`test-mocks-pure`).
- Pass fixed times and random values in; do not read the clock, timers or the network
  (`test-nondeterministic`).
- Write the cases out instead of iterating the collection the unit checks (`test-tautology`).
- Files in `pbt.require` need a property-based test (`fc.assert` / `fc.check`) for each function
  (`pbt-missing`).
- With `tests.results` set to the runner's JUnit XML or Vitest / Jest JSON, a failed or skipped
  linked test is `test-failed`.

## Mutants

With `mutation.report` set (Stryker's `mutation.json`, and optionally a value-mutant report from
`specgate mutants` and `specgate mutate`), `mutant-survived` reports each change
the linked tests let through, `unit-not-executed` a unit whose tests never run its code, and
`mutation-design-leak` a mutant in a `pure` file that ended in Timeout or RuntimeError (an
unbounded loop, recursion, a timer or I/O). To kill a survivor, add a test or an assertion that
fails on exactly that change; for a value mutant (`the default \`initialValue\` 0 → 1`) that
usually means asserting on the value itself. An equivalent mutant, one no test can tell apart,
is accepted with `@acceptFinding mutant-survived <Mutator> <reason>`, with the user's agreement.

## Accepting a finding

Only for a finding that is wrong for this code, with the user's agreement. Put the tag on the
unit's comment, next to the code:

```ts
/**
 * @acceptFinding <rule-id> <value> <reason>
 * @acceptFinding pure-clock "Date.now" the value is only logged in development builds
 * @acceptFinding mutant-survived ConditionalExpression the branch only changes a log message
 */
```

- `<value>` is the value the finding quotes (for doc rules, the item the message quotes),
  `Mutator` or `Mutator:"replacement"` for `mutant-survived`, or `*` for every finding of that
  rule on the unit. The reason is required.
- The finding becomes `info` with `accepted: true`. A tag with an unknown rule or no reason is
  `accept-tag-invalid`; one that no longer matches is `accept-tag-unused` (remove it).
- For adopting specgate on existing code, `specgate check --accept-baseline` records every current
  `fail` / `warn` finding in `specgate.accepted.json` (commit it); later runs fail only on new
  findings. Do not run it to hide findings you introduced.

## Configuration

`specgate.config.ts` (`defineConfig` from `@marbull-x-inc/specgate`) or `specgate.config.json`.
The main keys: `surface.include` / `exclude` (which files form the public surface), `tests.include`
and `tests.adapter` (`bun`, `vitest`, `jest`, `playwright`), `files.io` / `files.composition`
(file classes), `pure` (`allow`, `random`, `log`, `locators`), `sideEffects.transactions`,
`pbt.require`, `tests.results` and `mutation.report` (reports other tools wrote), `mode`
(`advisory` exits 0; `blocking` exits 1 on any `fail`) and `rules` (severity per rule id: `fail`,
`warn`, `info`, `off`). Every option is in `docs/config.md` of the specgate package. Change
severities, `mode` or file classes only when the user asks.
