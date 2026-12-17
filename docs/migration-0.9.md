# Migrating from 0.7 to 0.9

0.8 was not released: 0.7.0 is the last published version, so this note compares 0.9 with 0.7.

0.9 removes the natural-language contract layer. In 0.7 a unit promised things in
`@guarantee` statements, tests were linked to those statements by their titles, and `scaffold` /
`gen` wrote the skeletons. In 0.9 design 0005
(`docs/design/0005-clean-structure-for-mutation.md`) is the whole tool: what a comment must cover
is computed from the code, tests are linked by what they call, and whether a test would notice a
change comes from mutants. Nothing in a comment is interpreted as prose any more.

This note lists what was removed, what replaces it, and the order in which to upgrade.

## Upgrade in five steps

1. Upgrade the package. Your existing config and `tsdoc.json` keep working: unknown config keys
   are ignored, and `tsdoc.json` extends the shipped tag definitions, which change with the
   package. (`specgate init --force` would overwrite your config with the new skeleton.)
2. Set `mode: "advisory"` (the default) for the first runs. The design 0005 rules now always run
   and most default to `fail`; advisory mode keeps the exit code at 0 while you look at them.
3. Classify the files: `files.io` for port implementations, clients and React or Preact hooks,
   `files.composition` for the wiring (`src/main.ts`). Everything else on the surface is `pure`
   and gets every `pure` rule.
4. Remove the old tags. `tsdoc.json` no longer defines them, so each one is now a `tsdoc-syntax`
   finding; that is the list of places to edit (see [Tags](#tags)).
5. Run `specgate check --accept-baseline` once to record what is left, commit
   `specgate.accepted.json`, and switch to `mode: "blocking"` when you are ready. The first run
   after upgrading has no baseline (see [IR version 2](#ir-version-2)), so change detection and
   the completeness gate start from the second run.

## Tags

| 0.7                                      | 0.9                                                                                                                                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@guarantee <id> <statement>`            | The summary, `@returns` (with a code span for each variant of a union result), `@throws {@link X}` and `@sideEffect`, each checked against the code; tests that call the unit; mutants that show whether those tests notice a change. |
| `@throws {@link X} <id> <statement>`     | `@throws {@link X} <prose>`, no id. `doc-throws` checks that the tags name exactly the error types that can leave the unit.                                                                                                           |
| `@uses` / `@modifies`                    | `@sideEffect` naming in code spans the bindings the unit changes (`side-effect-undeclared`, `side-effect-extra`), and `@query` / `@command` on each `@port` method (`port-method-kind`). Reading a port needs no tag.                 |
| `@entity`, `@invariant`                  | Nothing. Value objects are ordinary types; an invariant is a property-based test (`pbt.require`, `pbt-missing`).                                                                                                                      |
| `@example` with `// =>`                  | Still valid TSDoc, but no longer run as a doctest. Write the case as a test that calls the unit.                                                                                                                                      |
| `@port`, `@supersedes`, `@acceptFinding` | Unchanged.                                                                                                                                                                                                                            |

`@guarantee`, `@uses`, `@modifies`, `@entity` and `@invariant` now each give a `tsdoc-syntax`
finding (`warn`). With `tsdoc.jsdoc: true` undefined tags are accepted silently, so search for
them instead: `grep -rnE '@(guarantee|uses|modifies|entity|invariant)\b' src`.

`doc-throws` reads the error type from `{@link X}`, from a JSDoc `{X}`, or from a first word that
ends in `Error` or `Exception` (`@throws Error if …`). A method that implements or overrides a
documented one, and the overloads of one function, are read as one comment, so the doc does not
have to be repeated on each.

Before:

```ts
/**
 * Places an order and notifies the account.
 * @throws {@link EmptyOrderError} err.empty items is empty; no state changes
 * @uses TransactionRunner, OrderRepository, NotificationGateway, Clock
 * @modifies OrderRepository, NotificationGateway
 * @guarantee ok.stored after the call OrderRepository holds an order with status PLACED
 */
```

After:

```ts
/**
 * Places an order and notifies the account.
 * @param accountId - Owner of the order.
 * @param items - At least one item.
 * @returns The id of the new order.
 * @throws {@link EmptyOrderError} When `items` is empty; nothing is stored.
 * @sideEffect Stores the order in `orders` and records a message in `notifications`, in one `tx`
 * transaction.
 */
```

## Tests

- **Title linking → call linking.** A test is linked to the units its body calls (directly,
  through a function of the test file, or from an `each` table), resolved by the type checker.
  Guarantee keys in titles (`Target#operation.ok.stored …`), `tests.prefixes` and
  `describe`-based completion are gone; titles can say anything. A test that only named a key
  and never called the unit is no longer linked to it.
- **`scaffold` and `gen` → write the tests yourself.** Both commands are removed. `unit-no-test`
  names every function and method of a `pure` file that no test calls, and `mutant-survived`
  names each change the tests let through, which together say what is missing. Generated files
  from `gen` (`*.doctest.test.ts`, `*.property.test.ts`, `*.types.test.ts`, `*.entry.test.ts`) are
  ordinary test files now: keep the ones that call the code, delete the rest.
- **Type and entry units are gone.** An exported type or a package entry is no longer a unit.

## Rules

Removed rules and what covers the same ground:

| Removed rule                                                              | In 0.9                                                                                                                                                |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operation-no-guarantee`                                                  | `doc-summary`, `doc-param`, `doc-returns`, `doc-returns-variant`, `doc-throws`, `side-effect-undeclared` for the comment; `unit-no-test` for the test |
| `guarantee-placeholder`, `guarantee-id-invalid`, `guarantee-id-duplicate` | None: there are no ids                                                                                                                                |
| `guarantee-no-test`                                                       | `unit-no-test` (by call)                                                                                                                              |
| `test-orphan`                                                             | None. `summary.testsWithoutUnit` counts the tests that call no unit                                                                                   |
| `test-todo`                                                               | None. A `test.todo` calls nothing, so `unit-no-test` reports the unit it was meant for                                                                |
| `identifier-unresolved`                                                   | None: prose is not interpreted. Code spans are matched only where a rule says so (`@returns` variants, `@sideEffect` bindings)                        |
| `guarantee-changed-test-unchanged`, `impl-changed-spec-unchanged`         | The completeness gate: a surviving mutant in a unit whose code changed since the baseline is a `fail`                                                 |
| `uses-mismatch`                                                           | `side-effect-undeclared`, `side-effect-extra`, `port-method-kind`                                                                                     |
| `env-input-direct`                                                        | `pure-clock`, `pure-random`, `pure-env`, `pure-io-global`, `pure-timer`, `pure-locale`, `pure-log`, in `pure` files                                   |
| `decision-unspecified`, `decision-untested`                               | Value mutants: `specgate mutants`, a runner (`specgate mutate` after 0.9.0), then `mutant-survived` on each value no test pins                        |
| `guarantee-on-non-unit`                                                   | `tsdoc-syntax` on the `@guarantee` tag                                                                                                                |
| `guarantee-known-violation`                                               | None                                                                                                                                                  |
| `entry-unmapped`                                                          | None: entry units are gone                                                                                                                            |

The design 0005 rules are new in 0.9: the file-class, anti-pattern, documented-contract,
side-effect and test rules (`pure-*`, `imports-composition`, `doc-*`, `port-method-kind`,
`side-effect-*`, `throw-non-error`, `call-unresolved`, `unit-no-test`, `test-*` except
`test-tautology`, `pbt-missing`, `mutation-design-leak`). `config.pure` always has a value, so
they run on every check. Most default to `fail`; `test-nondeterministic` and
`test-results-unreadable` default to `warn`. `mutant-survived` stays `warn`, and the completeness
gate makes it `fail` on changed units. Start in `mode: "advisory"`, which exits 0 whatever the
findings, and use `check --accept-baseline` to record the findings you will fix later. To keep a
rule quieter, set its severity in `rules`.

Two of the new rules need a word for 0.7 users:

- **`pure-react-hook` (`fail`).** A `pure` file that calls a hook of `react`, `react-dom` or
  `preact` (`useMemo` and `useCallback` included), or a project function outside `files.io` and
  `files.composition` that calls one, is reported. A hook file cannot be `pure`, because a hook
  runs only while a component renders and its tests cannot call it as a plain function. List hook
  files in `files.io` and keep the logic they compute in `pure` functions; or set
  `rules: { "pure-react-hook": "warn" }` while you move them. `react` in `pure.allow` lets a
  `pure` file import what is not a hook (`memo`, `createContext`).
- **`mutation-design-leak` (`fail`) reports only `RuntimeError` mutants** in `pure` files, usually
  a promise without a rejection handler (a `no-floating-promises` lint finds them). `Timeout`
  mutants are not reported: the default `mutation.detected` counts them as killed.

An `@acceptFinding` tag that names a removed rule is `accept-tag-invalid` (unknown rule); remove
it. The accepted-findings file (`specgate.accepted.json`) keeps working for findings of rules that
still exist; entries for removed rules simply match nothing, and the next
`check --accept-baseline` drops them.

## Config

Unknown keys are ignored without a message, so a 0.7 config still loads. These keys no longer do
anything; remove them when convenient:

| Removed key                                                                                                                                                     | Why                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `ids` (`pattern`, `placeholder`, `deriveThrows`)                                                                                                                | No guarantee ids                                                                         |
| `tests.mirror`, `tests.importExtension`, `tests.generatedSuffixes`, `tests.lineWidth`, `tests.quote`, `tests.titleLength`, `tests.prefixRules`, `tests.arrange` | `gen` is gone                                                                            |
| `tests.describeOperationPatterns`, `tests.prefixes`, `tests.titlePrefixes`                                                                                      | Title linking is gone                                                                    |
| `tests.literalLimit`, `decisions.ignore`                                                                                                                        | `decision-untested` and `decision-unspecified` are gone                                  |
| `envInputs`                                                                                                                                                     | `env-input-direct` is gone; the `pure-*` rules and `pure.random` / `pure.log` replace it |
| `resolve` (`ignore`, `allowProgramTypes`)                                                                                                                       | Identifier resolution is gone                                                            |
| `surface.entries`                                                                                                                                               | Entry units are gone                                                                     |

`rules` entries for removed rule ids are ignored too. The `dddTs` preset no longer mirrors tests
or extends `envInputs`. Every current key is in [config.md](config.md).

## IR version 2

`report.json` is now `version: "2"`, described by `schema/ir.schema.json` (types in
`src/ir/schema.ts`). `schema/ir.schema.v1.json`, the version 1 schema that 0.7 emitted, is still exported for one
release so that consumers can read old reports while they move. It has a few optional fields
more than the file 0.7 shipped (added while 0.9 was developed), so every 0.7 report still
validates against it.

- **Report:** `ports` replaces `vocabulary` and holds only `@port` interfaces (`name`, `file`,
  `line`, `members`, `description`). `files` (every surface file with its class) is required.
- **Unit:** `kind` is `"function"`, `"method"` or `"port"`. `guarantees`, `examples`, `uses`,
  `modifies`, `envInputs`, `typeText` and `entry` are gone. New or now always present:
  `fileClass`, `tests` (the `file:line` of each test that calls the unit), `throws` and
  `sideEffects` (computed from the code), `declaredSideEffects` (what `@sideEffect` names) and
  `provenance` (per unit, where 0.7 recorded it per guarantee).
- **TestCase:** `{ file, line, titles, status, bodyHash, calls, asserts, properties, iterates,
  requirementIds }`. `key`, `unitId`, `guaranteeId`, `title`, `literals`, `keys`, `lengths`,
  `builds` and `reads` are gone; `titles` holds the enclosing `describe` titles and the test
  title, `calls` the ids of the units the test calls.
- **Finding:** `guarantee` is gone; `test` is `file:line`.
- **Summary:** `{ units, unitsWithoutTest, tests, testsWithoutUnit, findings, mutantsUnmapped? }`.
  `unitsWithoutGuarantee`, `guarantees`, `guaranteesWithoutTest`, `orphanTests` and
  `unlinkedTests` are gone.

A version 1 report does not pass `isReport`. The default baseline (`.specgate/report.json`, or
`output.baseline`) written by 0.7 is therefore ignored and the first 0.9 run has no baseline:
`operation-removed` and the completeness gate start from the second run. Passing a 0.7 report
with `--baseline` is an error.

`specgate docs` writes `ports.md` instead of `vocabulary.md`; delete the old file from your docs
directory.
