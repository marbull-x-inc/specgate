# 0005 — Clean structure for mutation, documented contracts and side effects

Status: proposed · Supersedes: the prose rules of 0002, `mutant-contradicts-guarantee` (#62) ·
Keeps: 0003 (reading a mutation report), 0004 (value mutants)

## Problem

specgate reads the prose of `@guarantee` statements. `decision-unspecified`,
`decision-untested` and `mutant-contradicts-guarantee` match values in that prose against the
implementation, the tests and surviving mutants. The README calls the match "a hint, not a
proof" (`100` as an example result also counts as `100` the length limit), yet #62 (merged in #80) puts a `fail`
on it. Prose is for people. A machine cannot tell whether a test does what a sentence says, and
the structured grammar that would let it (`ok.*` ids, `@uses`, `@example // =>`) is too heavy to
write for every operation.

Mutation testing is the deterministic measure of whether tests detect changes, but only on code
that it can run reliably. A clock read, a random number, a network call, module-level state or a
swallowed exception makes mutants flaky, slow (`Timeout`) or impossible to kill. Today nothing
stops such code from entering the scope that mutation is supposed to measure.

## Principle

Two pillars, in this order:

1. **Enforce a clean structure** so that mutation testing cannot fail for reasons other than the
   tests: every input from the environment is injected, files that perform I/O are declared, and
   the public contract (parameters, results, errors, side effects) is documented.
2. **Raise test completeness** with mutation testing and property-based testing on that
   structure, one surviving mutant at a time.

Code that violates pillar 1 is reported and kept out of pillar 2's scores.

Comments are natural language. specgate never interprets their meaning and never generates code
or tests from them. It builds the list of items a comment must cover **from the code and the
types**, and matches the comment against that list only by exact tokens: parameter names,
`{@link X}` targets, code spans (backticks) and four tags (`@query`, `@command`, `@sideEffect`,
`@acceptFinding`).

## Decision

### 1. File classes

Every file in the surface belongs to one class. The class is configuration, so the core does not
learn any layer name.

| Class         | Config                               | Holds                                        | Mutation                |
| ------------- | ------------------------------------ | -------------------------------------------- | ----------------------- |
| `pure`        | default: in the surface, in no other | logic, `@port` interfaces                    | in scope                |
| `io`          | `files.io` (globs)                   | port implementations, I/O libraries          | out (integration tests) |
| `composition` | `files.composition` (globs)          | wiring `io` implementations into `pure` code | out                     |

Imports between classes:

| From → to              | Value import                  | `import type`    |
| ---------------------- | ----------------------------- | ---------------- |
| pure → pure            | yes                           | yes              |
| pure → io              | **no**                        | yes (port types) |
| pure → package         | only packages in `pure.allow` | yes              |
| io → pure              | yes                           | yes              |
| composition → any      | yes                           | yes              |
| pure, io → composition | no (`imports-composition`)    | no               |

Classifying files makes "a pure function never reaches I/O" decidable from the import graph
alone, with no call-graph precision needed. Packages are an allow-list because specgate cannot
see what an unknown package does.

```ts
files: { io: ["src/infra/**", "**/*.io.ts"], composition: ["src/main.ts"] },
pure: {
  allow: {
    zod: { throws: { "ZodType.parse": "ZodError" } },
    "date-fns": {},
  },
},
```

### 2. Anti-patterns in `pure` files

Each is a rule, `fail` by default, reported only in `pure` files.

| Rule                     | Detects                                                                                                                                                                                                                                                                                                           | Instead                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `pure-clock`             | `Date.now()`, `new Date()` without arguments, `Date()` called, `performance.now()`, `process.hrtime`, `Temporal.Now.*`                                                                                                                                                                                            | a clock port as a parameter   |
| `pure-locale`            | local-time `Date` getters and setters (`getHours`, …), `toLocale*String` / `Intl.DateTimeFormat` without explicit `locale` and `timeZone`, `new Date(<literal>)` with a date-time string that has no offset                                                                                                       | UTC methods, explicit zone    |
| `pure-random`            | `Math.random`, `crypto.randomUUID`, `crypto.getRandomValues`, `randomBytes`, imports listed in `pure.random` (id generators)                                                                                                                                                                                      | an id or random port          |
| `pure-env`               | `process.env`, `process.argv`, `process.cwd()`, `import.meta.env`, `Bun.env`, `Deno.env`                                                                                                                                                                                                                          | values as parameters          |
| `pure-io-module`         | imports of `child_process`, `cluster`, `dgram`, `dns`, `fs`, `http`, `http2`, `https`, `net`, `readline`, `tls`, `worker_threads` and their subpaths (with and without `node:`)                                                                                                                                   | move to an `io` file          |
| `pure-io-global`         | `fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `sessionStorage`, `indexedDB`, `document`, `window`, `navigator`                                                                                                                                                                                          | a port                        |
| `pure-timer`             | `setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`, `requestAnimationFrame`                                                                                                                                                                                                                            | a scheduler port              |
| `pure-log`               | `console.*`, calls into modules listed in `pure.log`                                                                                                                                                                                                                                                              | return values, log in `io`    |
| `pure-module-state`      | top-level `let` / `var`; assignment to, or a mutating method call on, a top-level binding; a top-level statement that is not a declaration                                                                                                                                                                        | state through parameters      |
| `pure-hidden-injection`  | a default parameter value that constructs or imports an implementation of a port type; calls named in `pure.locators` (`getInstance`, a container's `get`)                                                                                                                                                        | the caller passes it          |
| `pure-imports-io`        | a value import from an `io` or `composition` file                                                                                                                                                                                                                                                                 | `import type` of the port     |
| `pure-package`           | a value import from a package not in `pure.allow`                                                                                                                                                                                                                                                                 | allow it, or move to `io`     |
| `pure-param-mutation`    | an array or object parameter whose type is not `readonly` (`readonly T[]`, `ReadonlyArray`, `Readonly<T>`, `ReadonlyMap`, `ReadonlySet`); a mutating call (`push`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`, `set`, `delete`, `clear`, `Object.assign` as target) on a value not created in the function | readonly types, return a copy |
| `pure-instance-mutation` | a class field that is not `readonly`; an assignment to `this.*` outside the constructor                                                                                                                                                                                                                           | return a new instance         |
| `pure-react-hook`        | a call the checker resolves to a `use*` export of `react`, `react-dom` or `preact` (`useState`, `useEffect`, `useMemo`, …); a call to a project function outside `files.io` and `files.composition` that calls one                                                                                                | list the file in `files.io`   |
| `throw-non-error`        | `throw` of something whose type is not assignable to `Error`                                                                                                                                                                                                                                                      | throw an `Error` subclass     |
| `call-unresolved`        | a call whose target the checker cannot resolve to a declaration (`obj[name]()`, a parameter of a function type without a `@throws` on that type)                                                                                                                                                                  | a declared function type      |

`env-input-direct` and `envInputs.forbid` become `pure-clock`, `pure-random`, `pure-env` and
`pure-io-global`; the old names stay as aliases for one release.

Not checked by specgate, because one file is enough to decide them: floating promises, catch
blocks that neither rethrow nor return, unbounded loops, function complexity. `specgate init`
writes the recommended Biome or ESLint settings for them, scoped to `pure` files.

Exceptions use the existing `@acceptFinding <rule> <value> <reason>` next to the code.

#### React hooks

A hook (`useState`, `useEffect`, `useRef`, `useContext`, `useSyncExternalStore`, …) runs only
while React renders a component: called from a test, it throws "Invalid hook call". A function
that calls one cannot be called and compared as a plain function; its tests render it
(`renderHook`) and wait for effects, and its mutants end in Timeout instead of being killed or
kept. Benchmark 0004 (Q2, issue candidate 18) found 366 such mutants in one project whose hook
files were `pure` only because `react` was in `pure.allow`. `pure-react-hook` reports them:

- **What counts.** A call the checker resolves to an export named `use` or `use<Upper>` of a
  declaration file of `react`, `react-dom` or `preact` (`@types/react` counts as `react`), and a
  call to a function that calls one, directly or through other such functions (custom hooks
  built on hooks). The name alone decides nothing: a local `useX` that calls no hook, or a `useX`
  of another package, is not reported.
- **Which functions are followed.** Those of project files in class `pure` by the globs, whether
  or not they are in the surface: a `pure` file may value-import any of them without a finding,
  so a hook behind one (jotai's `useResetAtom` calling `useSetAtom` from a file outside the
  surface, in benchmark 0004's re-run) would otherwise go unreported. Functions of `io` and
  `composition` files are not followed, because the import that reaches them is already
  `pure-imports-io` or `imports-composition`; nor are those of packages, as below. A call to an
  overload signature is followed into the implementation (`useSetAtom` has three). The walk reads
  only the files reached from `pure` files, not the whole program.
- **`useMemo` and `useCallback` too.** They keep no state the result depends on, but they need the
  renderer just as `useState` does, so a function that uses only them is still not callable as a
  plain function. Every hook is reported alike; there is no list of state and effect hooks to
  keep up to date.
- **Preact.** `preact/hooks` and `preact/compat` follow React's model and fail the same way.
  Hooks of other packages (`useQuery` of a data library, hooks of a router) are built on React's
  and are not seen through: specgate cannot look inside a package, so such packages stay out of
  `pure.allow`, as section 1 already requires for packages whose behaviour is unknown.
- **`pure.allow`.** Allowing `react` lets a `pure` file import what is not a hook (`memo`,
  `forwardRef`, `createContext`, `createElement`); it never makes a hook call `pure`. When `react`
  is not allowed, the import is also `pure-package`; both findings point the same way.
- **Instead.** A hook is framework wiring, like an `io` file: list hook files in `files.io`
  (`src/hooks/**`, `**/use*.ts`), test them with `renderHook` as integration tests, and keep the
  logic they compute (reducers, validation, formatting) in `pure` functions the hook calls, where
  mutation testing reaches it.
- **Linters.** `react-hooks/rules-of-hooks` (ESLint) and `useHookAtTopLevel` (Biome) check that
  hooks are called correctly; they do not keep hooks out of a class of files, and the transitive
  case needs the checker. `specgate init --lint` adds nothing for this rule.

### 3. Documented contract

The unit stays as today: an exported function, a public method of an exported class, a `@port`
interface. A unit in a `pure` file must document:

| Rule                  | The comment must                                                                                                                                                           | List built from        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `doc-summary`         | have a non-empty summary                                                                                                                                                   | —                      |
| `doc-param`           | have one `@param` per parameter, and none for a parameter that does not exist                                                                                              | signature              |
| `doc-type-property`   | (on the type) document every property of an exported object type used as a parameter or result                                                                             | type declaration       |
| `doc-returns`         | have `@returns` unless the result is `void` / `Promise<void>`                                                                                                              | signature              |
| `doc-returns-variant` | name in a code span every value of a literal union or enum result, every discriminant of a discriminated union result, and `undefined` / `null` when the result can be one | result type            |
| `doc-throws`          | have exactly one `@throws {@link X}` per error type that can leave the unit (missing and extra both reported)                                                              | exception flow (below) |
| `port-method-kind`    | (on a `@port` method) carry `@query` or `@command`                                                                                                                         | port interface         |
| `doc-io-file`         | (on an `io` file) have a `@packageDocumentation` comment                                                                                                                   | file class             |

#### Exception flow

The error types that can leave a unit are computed, not read from prose:

- `throw new X(…)` in the body: `X`, resolved by the checker to its declaration.
- A call to a function in a `pure` file: that function's computed set, transitively, with cycles
  cut by a fixed point.
- A call to a port method: the `@throws` on the port interface's method.
- A call to a built-in that throws: a table in the core (`JSON.parse` → `SyntaxError`,
  `new URL` → `TypeError`, `decodeURIComponent` / `encodeURIComponent` → `URIError`, `BigInt()`,
  `String.prototype.repeat`, `Number.prototype.toFixed`, `new Array(n)` → `RangeError`,
  `structuredClone` → `DOMException`).
- A call into an allowed package: the `throws` declared for it in `pure.allow`.
- A rejected promise counts as a throw.
- `try` / `catch`: a catch clause that narrows with `instanceof X` removes `X` and its subclasses
  on the branch that does not rethrow; a catch clause that does not narrow removes everything,
  unless it rethrows the caught value. `finally` removes nothing.

Anything the analysis cannot follow is already a `call-unresolved` finding, so the computed set
is exact on code that passes the anti-pattern rules.

```ts
/**
 * Places an order.
 * @param order - the order to place
 * @param clock - where the current time comes from
 * @returns `placed` when stock covers every line, `backordered` otherwise
 * @throws {@link EmptyOrderError} when the order has no lines
 * @throws {@link ZodError} when a line is malformed
 */
export function placeOrder(order: Readonly<Order>, clock: Clock): "placed" | "backordered";
```

Checked: the two parameter names, `placed` and `backordered`, `EmptyOrderError` (from the
body), `ZodError` (from `OrderSchema.parse` and `pure.allow`). Not checked: what the words say.

### 4. Side effects

| Kind                  | Kept out by                |
| --------------------- | -------------------------- |
| environment I/O       | file classes and section 2 |
| mutating inputs       | `pure-param-mutation`      |
| mutating the instance | `pure-instance-mutation`   |
| state behind a port   | the tags below             |

Three tags, defined in `tsdoc.json`:

- `@query` (modifier, on a port method): reads only.
- `@command` (modifier, on a port method): changes the state behind the port.
- `@sideEffect` (block, on a unit): names in code spans each port parameter (or injected field)
  whose `@command` methods the unit reaches; free prose around them.

For every unit, specgate computes the set of port bindings on which a `@command` method is
reached, directly or through functions of `pure` files. Rules:

| Rule                     | Reports                                                                                                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `side-effect-undeclared` | a port in the computed set that `@sideEffect` does not name, or a unit with a non-empty set and no `@sideEffect`                                                                                            |
| `side-effect-extra`      | a port named in `@sideEffect` that the unit never changes                                                                                                                                                   |
| `side-effect-partial`    | a path on which a `@command` call is followed by a point where an error can leave the unit (section 3), and the command is not inside a call listed in `sideEffects.transactions` (`TransactionRunner.run`) |

```ts
/**
 * Places an order and notifies the account.
 * @sideEffect stores the order in `orders` and queues one message in `notifier`
 * @throws {@link NotificationError} when the message cannot be queued
 */
```

If `orders.save` runs before `notifier.send` can throw, `side-effect-partial` reports it: either
run both inside the transaction, or return the notification failure as a value.

The computed set, per unit, also goes into the IR and the Step Summary, so a pull request that
adds a side effect shows it even when the comment was updated.

### 5. Test completeness

The static commands still run no tests (0002, 0003): `check` reads reports written in the same
CI job. Only `specgate mutate` (0004), invoked on purpose, runs the user's test command.

**Linking.** A test is linked to a unit when its body calls the unit, directly or through a
function of the test file, resolved by the checker. Titles no longer carry ids.

| Rule                      | Reports                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `unit-no-test`            | a unit in a `pure` file that no test calls                                                                           |
| `test-failed`             | a linked test that failed or was skipped in `tests.results` (JUnit XML, or the JSON reporter of Vitest, Jest or Bun) |
| `test-expected-from-impl` | a linked test builds the value it compares against with a constant or function of the unit's own module              |
| `test-tautology`          | (kept) a linked test takes its cases from the collection the unit checks membership in                               |
| `test-mocks-pure`         | a test mocks a `pure` module (`vi.mock`, `jest.mock`, `mock.module`); only ports are faked                           |
| `test-nondeterministic`   | a test uses the section 2 sources (a fast-check seed and an injected fake are fine)                                  |
| `test-no-assertion`       | a test with no `expect`, `assert`, `fc.assert`, or Testing Library `getBy*` / `findBy*` query (they throw)           |
| `mutant-survived`         | (kept) a mutant that the linked tests let through, or that no test ran                                               |
| `mutation-design-leak`    | a `RuntimeError` mutant in a `pure` file: likely a floating promise, possibly a gap in the section 2 rules           |
| `pbt-missing`             | a unit in `pbt.require` globs with no linked test that calls `fc.assert`                                             |

`test-nondeterministic` defaults to `warn`, the other rules of this table to `fail` except
`test-tautology` and `mutant-survived` (`warn`). Benchmark 0004
(`docs/benchmarks/0004-clean-structure/rule-review.md`) found all 40 reviewed
`test-nondeterministic` reads real, but in 37 the assertion does not depend on the value read.

`mutation-design-leak` first reported `Timeout` mutants too, on the claim that pure code can only
kill or keep a mutant. Benchmark 0004 (Q2, `docs/benchmarks/0004-clean-structure/report.md`)
found 400 such mutants in `pure` files with no section 2 finding, and none came from a gap in
section 2: 379 were test-runner or test-wait time-outs of code that finishes, 17 a mutated loop
bound or removed size guard, and 4 `RuntimeError`s from promises with no rejection handler. So a
`Timeout` now counts as detected (as in Stryker and the default `mutation.detected`) and is not
reported; a `RuntimeError` is, with the floating-promise lint named as the likely cause.

**Gate.** A ratio target makes tests that pin implementation details, so the gate counts
survivors, not scores:

- A unit added or changed in the pull request (implementation hash differs from the baseline):
  every `Survived` and `NoCoverage` mutant is a `fail` until a test kills it or
  `@acceptFinding mutant-survived …` accepts it with a reason.
- Any other unit: a `fail` only if it has more survivors than in the baseline (ratchet).

**Scope.** `specgate scope --since <ref>` prints the lines owned by changed units in the forms
that Stryker's `--mutate` and `specgate mutate run --only` take. Pull requests mutate that scope; a
scheduled run mutates everything and refreshes the baseline.

Value mutants (0004) change code, not prose, and stay. Their findings name the value and the
unit, not a guarantee.

### 6. Removed

| Removed                                                                                            | Because                                                                                    |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `@guarantee`, guarantee ids, title linking, `guarantee-*`, `test-orphan`, `operation-no-guarantee` | prose and ids replaced by the documented contract and call linking                         |
| `scaffold`, `gen`, `@example` doctests, `@entity` / `@invariant` property files                    | nothing is generated from comments                                                         |
| `identifier-unresolved`, `uses-mismatch`, `@uses`, `@modifies`                                     | replaced by section 4                                                                      |
| `decision-unspecified`, `decision-untested`, `mutant-contradicts-guarantee`                        | prose matching; the literal part of `decision-untested` moves to `test-expected-from-impl` |

Kept: surface extraction, `@port`, `@acceptFinding`, `--accept-baseline`, provenance, the
mutation report path (0003), value mutants (0004), `unit-not-executed`, `docs`, SARIF and the Step
Summary.

### IR

`units[]` gains `fileClass`, `throws` (computed), `sideEffects` (computed and declared) and
`tests` (linked by call) and loses `guarantees`. The IR version goes to 2; `schema/ir.schema.json`
keeps a v1 file for one release.

## Not covered

- Whether a comment's words match what the code does. Mutation, property tests and review cover
  that.
- Whether a value is the right one for the business.
- What happens inside `io` files, and whether a port implementation keeps its `@query` /
  `@command` kind. Integration and port contract tests cover those.

## Implementation plan

Each phase is one or a few pull requests, releasable on its own. New rules ship as `warn` and
become `fail` in the phase that removes the old path (phase 8), so existing users can adopt
them gradually.

| Phase | Content                                        | Depends on | Size |
| ----- | ---------------------------------------------- | ---------- | ---- |
| 0     | Lower `mutant-contradicts-guarantee` to `warn` | —          | S    |
| 1     | File classes and import rules                  | —          | M    |
| 2     | Anti-patterns in `pure` files                  | 1          | L    |
| 3     | Documented parameters, results and port kinds  | 1          | M    |
| 4     | Exception flow and `doc-throws`                | 1, 2       | L    |
| 5     | Side effects                                   | 3, 4       | L    |
| 6     | Call linking, test results, test anti-patterns | 1          | L    |
| 7     | Completeness gate, scope, ratchet, PBT         | 6          | M    |
| 8     | Removal, IR v2, docs, example, init            | 2–7        | L    |
| 9     | Benchmark on public projects                   | 8          | M    |

Phases 2, 3 and 6 can run in parallel after phase 1; they touch different modules.

### Phase 0 — lower `mutant-contradicts-guarantee`

`mutant-contradicts-guarantee` (#62, merged in #80) puts a `fail` on top of prose matching, which
this design drops. Lower its default to `warn` now and remove it in phase 8. Keep the matching of
value mutants to sites, which phase 7 reuses.

### Phase 1 — file classes and import rules

- `src/config/schema.ts`: `files.io`, `files.composition`, `pure.allow`, `pure.random`,
  `pure.log`, `pure.locators`; defaults empty.
- New `src/extract/classes.ts`: class per source file; value and type imports per file from
  `ts.ImportDeclaration` (`isTypeOnly` on the clause and on each specifier), resolved through the
  program's module resolution (paths aliases and workspaces as today).
- Rules `pure-imports-io`, `imports-composition`, `pure-package`, `pure-io-module`, on only when
  `pure` is set.
- IR: `files[]` with `class`.
- Done: unit tests per import form (default, named, namespace, side-effect import, re-export,
  `import()`), an integration fixture with the three classes.

### Phase 2 — anti-patterns in `pure` files

- Replace `envInputOf` (`src/extract/surface.ts:170`) with a table of detectors keyed by rule,
  each a predicate on a node and the checker, applied to every node of a `pure` file (not only to
  unit bodies, so module-level code is covered).
- `pure-locale`: resolve the receiver type to `Date` / `Intl.DateTimeFormat` with the checker,
  not by name.
- `pure-module-state`, `pure-hidden-injection`, `pure-param-mutation` (type check for readonly
  and an escape analysis limited to "created in this function"), `pure-instance-mutation`,
  `throw-non-error`, `call-unresolved`.
- `env-input-direct` becomes an alias.
- `specgate init` writes the Biome / ESLint settings for the single-file checks.
- Done: one fixture per detector with a positive and a negative case; `examples/shop` passes or
  carries reasoned `@acceptFinding` tags.

### Phase 3 — documented parameters, results and port kinds

- `tsdoc.json`: `@query`, `@command` (modifier), `@sideEffect` (block). The tag parser
  (`src/extract/tsdoc-parser.ts`) reads them; nothing else reads prose.
- `paramsOf` / `returnsOf` (`src/extract/surface.ts:403`, `:418`) already compare `@param` with
  the signature; turn that into `doc-param`, add `doc-summary`, `doc-returns`,
  `doc-returns-variant` (literal unions, enums, discriminated unions, `undefined` / `null`
  through the checker), `doc-type-property`, `port-method-kind`, `doc-io-file`.
- Done: unit tests per result-type shape; `docs` shows the documented contract.

### Phase 4 — exception flow

- New `src/extract/exceptions.ts`: per unit and per reachable function, the set of error
  declarations; built-in table; `pure.allow` declarations; `try` / `catch` narrowing; fixed point
  over the call graph of `pure` files. Builds on `scanBody`'s traversal of helpers
  (`src/extract/surface.ts:234`), which today keeps only local class names.
- Rule `doc-throws` (missing and extra).
- Done: tests for each source and for narrowing, rethrow, nested `try`, async rejection,
  recursion.

### Phase 5 — side effects

- Per unit, the set of port bindings with a reached `@command`, from the port calls `scanBody`
  already collects (`portCalls`), extended through `pure` functions.
- Rules `side-effect-undeclared`, `side-effect-extra`.
- `side-effect-partial`: a control-flow walk over the unit body (statements in order, branches,
  loops, `try`), marking `@command` calls and throw points from phase 4; calls inside the
  callback of a `sideEffects.transactions` method are exempt.
- IR and Step Summary: computed side effects per unit, and the difference from the baseline.
- Done: fixtures for direct and indirect commands, a command in a transaction callback, a throw
  before and after a command, a command in a `finally`.

### Phase 6 — call linking, test results, test anti-patterns

- `src/extract/tests/index.ts`: link a test to the units its body calls (checker-resolved
  through the test file's own functions and `each` tables). Keep title linking until phase 8.
- New `src/tests-report/`: JUnit XML and the JSON reporters of Vitest, Jest and Bun into
  `{ file, title, status }`, joined to tests by file and full title. Unreadable input gives one
  `test-results-unreadable` finding, like 0003.
- Rules `unit-no-test`, `test-failed`, `test-expected-from-impl` (from the module-constant and
  same-module-function detection of `decision-untested`), `test-mocks-pure`,
  `test-nondeterministic`, `test-no-assertion`.
- Done: a fixture per reporter format, captured from real runs and committed.

### Phase 7 — completeness gate

- "Changed unit" from the implementation hash against the baseline (already computed for
  `impl-changed-spec-unchanged`).
- `mutant-survived` severity by changed / unchanged unit; survivor count per unit in the
  baseline for the ratchet.
- `mutation-design-leak`, `pbt-missing` (`pbt.require`).
- `specgate scope --since <ref>`: owned line ranges of changed units, printed for Stryker and
  `specgate mutate run --only` (then the separate `specgate-mutate` package).
- Step Summary: per unit, tests passed, mutants killed / survived / accepted, property tests yes
  or no, side effects.
- Done: an integration test that runs `scope → specgate mutate → check` on the example.

### Phase 8 — removal and IR v2

- Remove the section 6 features; delete `src/gen`, `src/commands/scaffold.ts`,
  `src/resolve/identifiers.ts`, the prose parts of `src/rules/decisions.ts` and
  `src/extract/decisions.ts`.
- IR v2 (`bun run schema:emit`), v1 schema kept for one release.
- New rules from `warn` to their defaults.
- README rewrite (the coding procedure becomes: classify files, define ports, write the
  function with its comment, test, mutate), `docs/config.md`, `examples/shop` and
  `examples/shop-expected`, `init`.
- Release as 0.9.0 with a migration note.

### Phase 9 — benchmark

Run the rules on the public projects of benchmarks 0001 and 0003 with a fixed protocol, as 0003
did. Measure, per rule, the findings and how many are real; and, for projects that pass section
2, how many `Timeout` / `RuntimeError` mutants remain (the claim of this design was zero; see
benchmark 0004, Q2, and section 5 for how `mutation-design-leak` changed). Rules
with more noise than signal are lowered or dropped before 1.0.

## Open questions

- Whether `pure-param-mutation` should require readonly types on every array and object
  parameter, or only report mutating calls. Readonly types are exact but touch many signatures in
  existing code.
- The exact built-in throw table; it starts small and grows from phase 9.
- Whether classes in `pure` files should be allowed at all, or only functions and readonly
  records.
