---
name: specgate
description: Use when working in a TypeScript repository that runs specgate (a specgate.config.{ts,js,json} file, @marbull-x-inc/specgate in package.json, or a .specgate/ directory) — writing or changing exported functions, public methods, @port interfaces or their TSDoc comments and tests, resolving specgate check findings, configuring specgate, or accepting a finding with @acceptFinding.
---

# specgate

specgate is a gate between **TSDoc comments**, **tests** and **implementation**. It extracts the
public units of a repository (exported functions, public methods of exported classes, `@port`
interfaces, and types or package entries that carry guarantees), links tests to them and reports
findings. It never runs tests and never interprets prose: it compares exact tokens (parameter
names, guarantee ids in test titles, code spans, `{@link X}` targets, tags) with lists built from
the code and the types.

## Tools to use

When the `specgate` MCP server is connected (tools `check`, `unit`, `units`, `rules`), prefer it
over the CLI: it returns JSON and filters for you.

| Need                                                    | MCP tool                           | CLI                                          |
| ------------------------------------------------------- | ---------------------------------- | -------------------------------------------- |
| Findings after a change                                 | `check` with `file` or `unit`      | `npx specgate check --no-provenance`         |
| What one unit's comment must cover, and its findings    | `unit` with `id`                   | read `.specgate/report.json` after `check`   |
| Find a unit id                                          | `units` with `query` or `file`     | —                                            |
| What a rule means and how to fix it; configured severity | `rules` with `rule`                | README "Rules" table                         |

Unit ids: `Target#operation` for a method, `operation` for a function, the interface name for a
port. A test is linked to a guarantee by its key `Unit#operation.<guarantee-id>` in the test title.

Other commands: `specgate init` (tsdoc.json, config; `--ci` workflow; `--claude` this skill and
`.mcp.json`), `scaffold` (TSDoc skeletons for operations without guarantees), `gen` (test
skeletons from guarantees), `docs` (Markdown from the IR), `mutants` (value mutants for a mutation
runner). `check` writes `.specgate/report.json` (the IR), `summary.md` and `report.sarif`.

## Working loop

1. Before editing a unit, call `unit` (or `check` with `unit`) to see its current findings and
   what its comment must cover.
2. Edit the comment, the code and the tests together. The comment states the contract; the
   test pins it; specgate checks that the three agree.
3. Call `check` with `file` set to the files you touched. Resolve every `fail`, then the `warn`
   findings that your change introduced. Leave findings on code you did not touch alone unless
   asked.
4. When a finding is unclear, call `rules` with its rule id before changing anything.
5. Never silence a finding by deleting a test, weakening an assertion, or making the comment
   vaguer. Fix the cause, or accept the finding with a reason (below) when it is a false positive
   the user agrees with.

## Writing comments that pass

- A summary sentence, then one `@param name - …` per parameter (names exactly as in the
  signature), `@returns …` unless the result is `void` / `Promise<void>`, and one
  `@throws {@link ErrorType} …` per error that can leave the unit.
- `@guarantee <id> <statement>`: one checkable statement per tag; the id matches `ids.pattern`
  (by default `ok`, `err`, `atomic`, `frame` or `idempotent`, then optional `.kebab-case` segments, as in `ok.stored`). Tests name the key
  `Unit#operation.<id>` in their title. Words in code style must be parameters, declared ports,
  entities or public operations (`identifier-unresolved`).
- `@uses` / `@modifies` list the ports the body actually calls / changes (`uses-mismatch`).
- Environment inputs (`Date.now`, `new Date()`, `Math.random`, `fetch`, `process.env`) go
  through a port, not directly (`env-input-direct`).
- TSDoc treats `@word` anywhere as a tag and `{` as an inline tag: put tag names and object
  literals in backticks, and code in fenced blocks.

## Design 0005: file classes and the documented contract

specgate is moving to design 0005 (`docs/design/0005-clean-structure-for-mutation.md` in the
specgate repository): comments stay natural language; the items a comment must cover are built
from the code and the types and matched only by exact tokens. The rules below (file classes and
the anti-patterns, the documented contract and the test rules, phases 1, 2, 3 and 6) are on specgate's `main` and ship in the first release
after 0.7.0, as `warn`; they only run when the config sets `pure` (even to `{}`). Later phases add
more. **An older installed version may lack them:** the `rules` tool (or
`node_modules/@marbull-x-inc/specgate/tsdoc.json` for tags) lists only what is there.

- **File classes** (`files.io`, `files.composition` globs; every other surface file is `pure`).
  A `pure` file holds logic and `@port` interfaces and must not import values from `io` or
  `composition` files (`import type` of a port is fine), I/O built-ins (`node:fs`, …) or packages
  outside `pure.allow`. Rules: `pure-imports-io`, `imports-composition`, `pure-io-module`,
  `pure-package`.
- **Anti-patterns in `pure` files** (`pure-clock`, `pure-locale`, `pure-random`, `pure-env`,
  `pure-io-global`, `pure-timer`, `pure-log`, `pure-module-state`, `pure-hidden-injection`,
  `pure-param-mutation`, `pure-instance-mutation`, `throw-non-error`, `call-unresolved`). A `pure`
  file reads no clock, random source, environment, I/O global or timer, does not log, keeps no
  module-level state, does not build its own port implementations, changes neither its
  arguments nor `this` outside a constructor (return new values), calls nothing typed `any` and
  throws only `Error` subclasses. Take each of these from a port passed as a parameter, or
  move the code to an `io` file. With `pure` set, these replace `env-input-direct` in `pure` files.
- **Documented contract** (`doc-summary`, `doc-param`, `doc-returns`,
  `doc-returns-variant`, `doc-type-property`, `port-method-kind`, `doc-io-file`, `doc-throws`). For a unit in a
  `pure` file: a summary; `@param` for exactly the parameters; `@returns` unless void; in
  `@returns`, a code span for every value of a literal-union or enum result, every discriminant
  of a discriminated-union result, and `undefined` / `null` when the result can be one; a doc
  comment on every property of an exported object type the unit takes or returns; a
  `@packageDocumentation` comment on every `io` file. A code span names a value when it is
  exactly one of its spellings: `"ok"`, `'ok'` or `ok` for the string `"ok"`; `Color.Red`, `Red`
  or the member's value for an enum member; `true`, `0`, `undefined`, `null` as written; for a
  discriminant also `kind: "ok"`. Destructured parameters need no `@param`.
  `doc-throws`: one `@throws {@link X}` per error type that can leave the unit, no more. specgate
  computes the set from `throw`, calls into `pure` functions, `@throws` of ports, built-ins such
  as `JSON.parse`, and `pure.allow` throws, less what `catch` handles; check its message for the
  exact names.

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

- **Port method kinds and side effects** (`port-method-kind`; the tags are in `tsdoc.json`). Each method
  of a `@port` interface carries exactly one modifier: `@query` (reads only) or `@command`
  (changes the state behind the port). A unit that reaches `@command` methods names those port
  parameters (or injected fields) in code spans in a `@sideEffect` block:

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
  binding is written as at the call, without `this.`: `orders`, `deps.orders`; through a
  helper, the caller's argument. `side-effect-partial` reports a path where a command runs and
  then an error can leave the unit: put the commands last, run them in a method listed in
  `sideEffects.transactions`, or return the failure as a value.

- **Completeness** (`pbt-missing`, `mutation-design-leak`, the gate on `mutant-survived`). With
  a baseline, every surviving mutant in a unit you added or changed is a `fail`: kill it with a
  test, or accept an equivalent mutant with `@acceptFinding mutant-survived <Mutator> <reason>`.
  Files in `pbt.require` need a property test (`fc.assert`) for each function. Run
  `specgate scope --since origin/main` to see which units and lines a change puts in scope.

- **Tests** (`unit-no-test`, `test-failed`, `test-results-unreadable`, `test-expected-from-impl`,
  `test-mocks-pure`, `test-nondeterministic`, `test-no-assertion`). A test is linked to the units
  it calls, not only by its title. Every function and method of a `pure` file needs a test that
  calls it. Write expected values as literals, not with the module's own constants or functions;
  call the real `pure` code and fake only ports; pass fixed times and random values in; assert on
  the result. With `tests.results` set to the runner's JUnit XML or Vitest / Jest JSON, a failed
  or skipped linked test is `test-failed`.

## Accepting a finding

Only for a finding that is wrong for this code, with the user's agreement. Put the tag on the
unit's comment, next to the code:

```ts
/**
 * @acceptFinding <rule-id> <value> <reason>
 * @acceptFinding decision-untested "iss" the test sets `iss` as an object key; swapping the claims fails it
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
and `tests.adapter` (`bun`, `vitest`, `jest`, `playwright`), `mode` (`advisory` exits 0;
`blocking` exits 1 on any `fail`), `rules` (severity per rule id: `fail`, `warn`, `info`, `off`),
`files` and `pure` (design 0005), `mutation.report` (a Stryker-format report to read). Every
option is in `docs/config.md` of the specgate package. Change severities or `mode` only when the
user asks.
