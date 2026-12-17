# Configuration reference

`specgate.config.ts` default-exports `defineConfig({...})`. Presets are partial configs merged
first; the repo's own values win. Objects are merged, arrays are replaced. Every option below is
validated at load time with a clear error naming the offending path (`src/config/schema.ts` is the
source of truth).

```ts
import { dddTs, defineConfig } from "@marbull-x-inc/specgate";
export default defineConfig({ presets: [dddTs] /* overrides */ });
```

`specgate.config.json` takes the same shape; a built-in preset is named by string:

```json
{ "presets": ["ddd-ts"], "surface": { "include": ["src/**/*.ts"] } }
```

Keys specgate does not know are ignored without a message, so a config written for 0.7 still
loads; [migration-0.9.md](migration-0.9.md#config) lists the keys that no longer do anything. A
key it knows with a value of the wrong shape is an error.

## Top level

| Option     | Default           | Meaning                                                                                                                                                                       |
| ---------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root`     | `"."`             | Repository root, relative to the config file.                                                                                                                                 |
| `tsconfig` | `"tsconfig.json"` | Program options come from here. Surface and test files are added as root files even when the tsconfig does not include them. Without a tsconfig a permissive default is used. |
| `mode`     | `"advisory"`      | `"advisory"` always exits 0; `"blocking"` exits 1 on any `fail` finding. `check --strict` behaves like blocking for one run.                                                  |
| `rules`    | `{}`              | Severity per rule id: `"fail"`, `"warn"`, `"info"`, `"off"`. Unlisted rules keep their default (see the README's rule table).                                                 |
| `presets`  | unset             | Partial configs applied first, in order: preset objects, or in JSON the name of a built-in preset (`"ddd-ts"`). See [Presets](#presets).                                      |

Most rules default to `fail`. `test-nondeterministic` defaults to `warn`: benchmark 0004 found all
40 reviewed reads of the clock, a random source, a timer or the network real, but in 37 the
assertion did not depend on the value read. Set `rules: { "test-nondeterministic": "fail" }` to
make every such read fail.

## `surface`

| Option             | Default                                         | Meaning                                                                                                                                                                                                                                                                                    |
| ------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `include`          | `["src/**/*.ts"]`                               | Globs of files whose exports may be units. Every file they match gets a class (see [`files` and `pure`](#files-and-pure)).                                                                                                                                                                 |
| `exclude`          | `["**/*.test.ts", "**/*.spec.ts", "**/*.d.ts"]` | Globs removed from `include`.                                                                                                                                                                                                                                                              |
| `mode`             | `"referenced"`                                  | `"referenced"`: an export is a unit only when a non-test module imports it (named import, namespace import, re-export). A module is a test when it is in `tests.include` or is shaped like one (`*.test.*`, `*.spec.*`, `__tests__/`, `__mocks__/`). `"exported"`: every export is a unit. |
| `classPattern`     | unset                                           | Regular expression; only classes whose name matches contribute methods (for example `"UseCase$\|Service$"`). Unset means every exported class.                                                                                                                                             |
| `operationPattern` | unset                                           | Regular expression on the operation name (method or function). Lets a repository adopt one operation at a time, even with `mode: "blocking"`.                                                                                                                                              |

Units are: exported functions (declarations, arrow/function expressions, and constants whose
value is callable, such as `export const defu = createDefu()`; when such a constant only renames a
function of the same module, `export const persist = persistImpl as unknown as Persist`, that
function's body is the unit's for value mutants; a declaration exported only as the module's
default, `const useCounter = …; export default useCounter` or `export default function
useBoolean`, is a unit under its declared name), public methods of exported classes (static or
instance; `private` / `protected` / `#name` excluded), and exported interfaces marked `@port`.
Overload signatures and their implementation are one unit. Unit ids are `Target#operation` for
a method, `operation` for a function and the interface name for a port.

## `tests`

| Option    | Default                                                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `include` | `["tests/**/*.test.ts", "**/*.test.ts", "**/*.spec.ts"]` | Test files to read. Also excluded from counting as referrers in `surface.mode: "referenced"`.                                                                                                                                                                                                                                                                                                  |
| `adapter` | `"vitest"`                                               | `"bun"`, `"vitest"`, `"jest"` or `"playwright"`. All share the `describe` / `test` / `it` shape; `"playwright"` also recognises `test.describe`.                                                                                                                                                                                                                                               |
| `results` | unset                                                    | Test results another tool wrote in the same CI job, relative to `root`, or a list of them: JUnit XML (Vitest, `bun test --reporter=junit`, jest-junit) or the JSON of `vitest --reporter=json` / `jest --json`. Turns `test-failed` on and fills `units[].testOutcomes`; each input that cannot be read gives its own `test-results-unreadable`. How results join to tests is described below. |

A test is linked to a unit when its body, a function of the test file the body calls
(transitively), or the `each` table of the test or an enclosing `describe` reaches the unit's
declaration, resolved by the type checker. Titles carry nothing. The report lists the linked
tests of each function and method in `units[].tests` (`file:line`) and the units each test calls
in `tests[].calls`.

A result is joined to a test by file (equal, or one path a suffix of the other; a JUnit test case
without a file matches any) and by full title: the `describe` titles and the test title joined
with one space, as Jest and Vitest write `fullName`. An `each` title's placeholders (`%s`, `%i`,
`$name`, `${…}`) match any text, and the test counts as failed when any of its rows failed.

## `tsdoc`

| Option  | Default | Meaning                                                                                                                                                                                                      |
| ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `jsdoc` | `false` | Accept JSDoc conventions silently: undefined block tags (`@name`, `@category`, `@summary`), `{type}` and `[optional]` in `@param`, a missing hyphen, `{` in prose and examples. The content is still parsed. |

## `output`

| Option     | Default                    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dir`      | `".specgate"`              | Where `check` writes `report.json`, `summary.md`, `report.sarif`, and `mutants` writes `mutants.json`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `docsDir`  | `"docs/spec"`              | Where `docs` writes Markdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `baseline` | `<dir>/report.json`        | Previous report used for change detection (`operation-removed`) and the [completeness gate](#completeness-gate). The default follows `check --out`: with `--out build/sg` it is `build/sg/report.json`, the report the previous run with the same `--out` wrote. Each report records the commit `.git` points to (`revision`) and a hash of the resolved config (`configHash`). When the default `<dir>/report.json` was written on another revision or under another config, it may come from another branch: `operation-removed` is one step lower, the gate is off and `baseline-stale` (info) names both. A baseline set here or passed with `--baseline` is compared as is. A file here that is not a version 2 report (one written by 0.7, say) is ignored and the run has no baseline; the same file passed with `--baseline` is an error. |
| `accepted` | `"specgate.accepted.json"` | Findings accepted at adoption, written by `check --accept-baseline` and meant to be committed. Matching findings are reported as `info` with `accepted: true`. For one reviewed finding, prefer an `@acceptFinding <rule-id> <value> <reason>` tag on the unit (see the README); `--accept-baseline` does not record findings a tag accepts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## `provenance`

| Option      | Default                | Meaning                                                                                                          |
| ----------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `enabled`   | `true`                 | Record per unit the introducing commit (`git log -S`) and last change (`git blame`). Off outside a git checkout. |
| `prPattern` | `"\\(#(\\d+)\\)\\s*$"` | Regular expression applied to the commit subject; group 1 is the PR id (opaque to the tool).                     |

`check --no-provenance` skips git for one run; the MCP server never reads it.

## `requirementHeader`

| Option    | Default                                        | Meaning                                                                                                                                          |
| --------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled` | `false`                                        | Read opaque frozen-requirement ids from the first 2000 characters of each test file into `tests[].requirementIds`. Nothing else interprets them. |
| `pattern` | `"^\\s*(?:\\*\|//)\\s*@requirement\\s+(\\S+)"` | Line pattern; group 1 is the id.                                                                                                                 |

## `files` and `pure`

File classes of design 0005 (`docs/design/0005-clean-structure-for-mutation.md`). Every surface
file is `pure` unless a glob of `files` matches it, and every rule about `pure` files runs on
every check; the report lists each surface file with its class in `files`.

| Option                | Default | Meaning                                                                                                                                                                           |
| --------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files.io`            | `[]`    | Globs of surface files that perform I/O: port implementations, database and HTTP clients. They may import anything except `composition` files.                                    |
| `files.composition`   | `[]`    | Globs of the files that wire `io` implementations into `pure` code (`src/main.ts`). They may import anything; nothing else may import them. `io` wins when both match.            |
| `pure.allow`          | `{}`    | Packages a `pure` file may import values from, keyed by package name (`"zod"`, `"@scope/name"`; a built-in with or without `node:`). Presets' entries are merged with the repo's. |
| `pure.allow.*.throws` | `{}`    | Error types the package's calls throw, keyed by `Class.method` or function name (`{ "ZodType.parse": "ZodError" }`); `doc-throws` reads them.                                     |
| `pure.random`         | `[]`    | Modules whose value imports generate ids or random values (`"uuid"`, `"nanoid"`); a `pure` file that imports one gets `pure-random`.                                              |
| `pure.log`            | `[]`    | Modules whose value imports log (`"pino"`, `"./logger"`, as written in the import); a `pure` file that imports one gets `pure-log`.                                               |
| `pure.locators`       | `[]`    | Calls that fetch an implementation from a container, by callee text or method name (`"container.get"`, `"getInstance"`); `pure-hidden-injection`.                                 |

Globs are relative to `root`. Every `pure` key may be left out; `pure: {}` and no `pure` at all
mean the same.

An import counts as a value import unless it is `import type`, `export type`, or names only
`type` specifiers. A side-effect import (`import "x"`), `import()`, `require()` and
`export * from` are value imports. Specifiers resolve with the program's compiler options, so
`paths` aliases and workspace packages inside `root` lead to their source file and its class;
anything under `node_modules` or outside `root` is a package. The I/O built-ins are
`child_process`, `cluster`, `dgram`, `dns`, `fs`, `http`, `http2`, `https`, `net`, `readline`,
`tls` and `worker_threads`, with their subpaths (`fs/promises`).

```ts
files: { io: ["src/infra/**", "**/*.io.ts"], composition: ["src/main.ts"] },
pure: { allow: { zod: { throws: { "ZodType.parse": "ZodError" } } } },
```

The test rules that depend on classes: `unit-no-test` (a function or method of a `pure` file
that no test calls) and `test-mocks-pure` (a test mocks a `pure` module).

### Anti-patterns

The `pure-*` rules, `throw-non-error` and `call-unresolved` check every node of a `pure` file, module level
included, not only unit bodies. A global counts only when no binding of the project shadows it:
a parameter named `fetch` or a local `Date` is an injected value. Files of other classes are not
checked.

| Rule                     | Reported                                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pure-clock`             | `Date.now`, `new Date()`, `Date()`, `performance.now`, `process.hrtime`, `Temporal.Now`                                                                                                                       |
| `pure-locale`            | local `Date` getters and setters, `toString`; `toLocale*` and `Intl.*` without a locale (and `timeZone` for dates); `localeCompare` without a locale; `new Date(y, m, …)`; date strings without an offset     |
| `pure-random`            | `Math.random`, `crypto.randomUUID`, `crypto.getRandomValues`, random exports of `node:crypto`, value imports of `pure.random` modules                                                                         |
| `pure-env`               | `process.env`, `process.argv`, `process.cwd`, `import.meta.env`, `Bun.env`, `Deno.env`                                                                                                                        |
| `pure-io-global`         | `fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `sessionStorage`, `indexedDB`, `document`, `window`, `navigator`                                                                                      |
| `pure-timer`             | `setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`, `requestAnimationFrame`                                                                                                                        |
| `pure-log`               | `console`, value imports of `pure.log` modules                                                                                                                                                                |
| `pure-module-state`      | module-level `let` / `var`; top-level statements other than declarations; assignment, `++`, `delete`, mutating array or collection methods and `Object.assign` on a module-level binding                      |
| `pure-hidden-injection`  | a parameter default that builds a `@port` type; calls listed in `pure.locators`                                                                                                                               |
| `throw-non-error`        | `throw` of a value whose type lacks `name` and `message` (a string, a plain object); `unknown` and `any` are not reported                                                                                     |
| `pure-param-mutation`    | assignment, `++`, `delete`, mutating array or collection methods and `Object.assign` on a value reached from a parameter (destructured ones included); rebinding the parameter itself is not reported         |
| `pure-instance-mutation` | the same changes on `this` in a method, outside the constructor and property initializers                                                                                                                     |
| `pure-react-hook`        | a call the checker resolves to a `use*` export of `react`, `react-dom` or `preact` (`useMemo` and `useCallback` included), or to a project function outside `files.io` and `files.composition` that calls one |
| `call-unresolved`        | a call or `new` the checker resolves to no declared signature (a call through `any`, an untyped package); `super()` and `import()` are not reported                                                           |

For dates, a `timeZone` counts when the options always carry it: written in the call, spread
from options that carry it, held by a `const` whose initializer carries it, or required by the
options' type (a `reduce` seed, a `{ timeZone: string }` parameter). An optional `timeZone?:
string`, or one typed `string | undefined`, is still reported: the zone may be the machine's.

Each finding quotes the expression as written; `@acceptFinding pure-clock "Date.now" <reason>` on
the enclosing unit accepts it. A trailing `()` in the tag may be written or left out:
`"Date.now()"` matches the finding that quotes `"Date.now"`. Single-file checks that need no type information (floating
promises, swallowed `catch`, unbounded loops, complexity) are left to Biome or ESLint
(`specgate init --lint` writes the settings).

### Documented contract

The contract rules check units in `pure` files (exported functions, public methods of exported
classes, `@port` interfaces) and the `io` files themselves. The list of items a comment must
cover comes from the signature and the type checker; the comment is matched against it only by
exact tokens, never by the meaning of its prose.

| Rule                  | Items, from the code                                                                                                      | Matched against                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `doc-summary`         | the unit                                                                                                                  | a non-empty summary                                  |
| `doc-param`           | parameter names (destructured parameters need none, and then an extra `@param` is not reported)                           | `@param` names, both ways                            |
| `doc-returns`         | a result other than `void`, `Promise<void>` or `never`                                                                    | a `@returns` block                                   |
| `doc-returns-variant` | the awaited result: literal-union values, enum members, discriminant values of a discriminated union, `undefined`, `null` | code spans of `@returns`                             |
| `doc-type-property`   | properties of exported interfaces and object type aliases the unit takes or returns (through unions, arrays, `Promise`)   | a doc comment on each property                       |
| `port-method-kind`    | methods of a `@port` interface                                                                                            | exactly one of the `@query` and `@command` modifiers |
| `doc-io-file`         | `io` files                                                                                                                | a `@packageDocumentation` comment                    |
| `doc-throws`          | error types that can leave the unit (see [Exception flow](#exception-flow))                                               | `@throws {@link X}` tags, both ways                  |

A code span names a value when it is exactly one of its spellings: `"ok"`, `'ok'` or `ok` for the
string `"ok"`; `Color.Red`, `Red` or the member's value for an enum member; `true`, `0`, `undefined`,
`null` as written; and for a discriminant also `kind: "ok"`. A plain `boolean` result names
nothing. To accept one finding, write `@acceptFinding <rule> <item> <reason>`
on the unit, with the item the message quotes (`@acceptFinding doc-param id the type says it`).

### Side effects

A side effect is a call to a `@command` method of a `@port` interface. For each function and
method of a `pure` file, specgate computes the bindings those calls go through, as written at the
call without `this.` (`orders`, `deps.orders`), directly, in callbacks passed to calls, or through
functions of `pure` files (a parameter of the helper maps to the caller's argument; a field
reached through `this.helper()` stays as it is). The report keeps them in `units[].sideEffects`,
and the bindings `@sideEffect` names in `units[].declaredSideEffects`.

| Rule                     | Reported                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `side-effect-undeclared` | a computed binding no code span of `@sideEffect` names, or a non-empty set with no `@sideEffect`                              |
| `side-effect-extra`      | a code span of `@sideEffect` naming a binding the unit reaches no `@command` on                                               |
| `side-effect-partial`    | a path on which a command runs, then an error can leave the unit (a point of the exception flow below), outside a transaction |

The path walk follows evaluation order, both branches of `if`, `?:` and `&&` / `||` / `??`, loop
bodies twice, `catch` after any prefix of its `try`, and `finally` on every path. A call to a
method in `sideEffects.transactions` is a transaction: commands and errors inside its callback
are not reported, and once it returns, its commands count as done.

| Option                     | Default | Meaning                                                                                                      |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `sideEffects.transactions` | `[]`    | Methods that run their callback as one transaction, as `Interface.method` (`"Tx.run"`) or a bare method name |

### Exception flow

`doc-throws` compares the `@throws {@link X}` tags of each function and method in a `pure` file
with the error types that can leave it, by name (the last segment of `X`); both missing and
extra tags are reported. The set, kept in `units[].throws`, is computed from the code:

- `throw` of a value whose type is an `Error`: its class name.
- A call or `new` into a function, method or constructor of a `pure` file: that function's set,
  transitively; recursion is followed to a fixed point. A function expression counts where it is
  passed to a call (`items.map((x) => parse(x))`), since the callee may run it; one stored or
  returned counts when it is called. A higher-order function that only stores its callback is
  therefore over-reported: accept that finding.
- A call to anything else (a `@port` method, an `io` function, a declaration file): the
  `@throws` tags on its declaration. For an overloaded function or method with an
  implementation, the tags on every signature and on the implementation count, whichever
  signature the call resolves to. In a `pure` file the implementation's body is scanned instead.
- A call into a package: the `throws` that `pure.allow` declares for it, keyed by
  `Class.method` or the function name.
- Built-ins: `JSON.parse` (`SyntaxError`), `new URL` (`TypeError`), `encodeURI*` / `decodeURI*`
  (`URIError`), `BigInt` (`RangeError`, `SyntaxError`), `structuredClone` (`DOMException`),
  `repeat` on a string, `toFixed` / `toPrecision` on a number and `new Array(n)` (`RangeError`).
- `Promise.reject(new X())`: `X`.
- `try` / `catch`: a clause that never rethrows its binding removes everything from the `try`
  block; one that rethrows keeps it, less the classes of branches `if (e instanceof X)` that do
  not rethrow (`X` and its subclasses by `extends`, nominally; `Error` handles everything).
  What the `catch` and `finally` blocks throw themselves is added.

A call the checker cannot resolve adds nothing; `call-unresolved` reports it.

## `pbt`

| Option    | Default | Meaning                                                                                                                                                                                     |
| --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `require` | `[]`    | File globs whose functions and methods need a linked test that runs a property (`fc.assert` or `fc.check`, in the test or a test-file function it calls). `pbt-missing` reports the others. |

## `mutation`

| Option      | Default                                                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `report`    | unset                                                   | Mutation-testing-report-schema JSON (versions 1–3, Stryker's `mutation.json`) another tool wrote, relative to `root`, or a list of them read together (Stryker's report and a value-mutant report). Each path that cannot be used gives its own `mutation-report-unreadable`. Unset turns `mutant-survived`, `unit-not-executed`, `mutation-design-leak` and `mutation-report-unreadable` off. Paths in the report resolve against its `projectRoot`, else `root`. |
| `detected`  | `["Killed", "Timeout", "RuntimeError", "CompileError"]` | Statuses that count as caught by the tests (`units[].mutation.killed`). `Survived` and `NoCoverage` count as such; every other status is `ignored`.                                                                                                                                                                                                                                                                                                                |
| `findings`  | `"mutant"`                                              | `"mutant"`: one `mutant-survived` per mutant the tests let through. `"unit"`: one per unit, with the counts and up to `listLimit` survivors by line, each with the decision it changed.                                                                                                                                                                                                                                                                            |
| `listLimit` | `5`                                                     | Survivors listed in a per-unit finding (`findings: "unit"`).                                                                                                                                                                                                                                                                                                                                                                                                       |
| `exclude`   | `[]`                                                    | Unit ids or file globs whose mutants are counted in `units[].mutation` but give no `mutant-survived` / `unit-not-executed`. Use it for code that tests outside this config exercise.                                                                                                                                                                                                                                                                               |

A mutant in a `pure` file that ends in `RuntimeError` gives `mutation-design-leak`. The usual cause
is a promise with no rejection handler, which a floating-promise lint (`no-floating-promises`)
catches; it can also be I/O, a timer or module state that the `pure-*` rules missed. A `Timeout`
mutant is not reported: by default `detected` counts it as caught, because mutated loop bounds and
the test runner's own limits time out without any gap in the rules (benchmark 0004, Q2).

## `decisions`

A decision is a value the implementation commits to: a `boundary` it compares against, a
`constant` it computes with, an `output` string it returns, a value it `match`es its input to, or a
`member` of a module-level collection it tests membership in. Decisions are the sites of the
value mutants `specgate mutants` lists, and `units[].decisions` in the report. `0`, `1`, `-1`,
empty strings, `typeof` checks, thrown error messages, strings in type positions, the replacement
pattern of `replace` / `replaceAll`, and arithmetic that only computes an array index
(`out[i * 2 + 2]`) are never decisions.

| Option            | Default | Meaning                                                                                                                                                                    |
| ----------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collectionLimit` | `500`   | Most `member` decisions recorded per collection. Beyond it, `decision-collection-truncated` reports the collection once, and value mutants remove only the first elements. |
| `widen`           | `false` | Record the decisions listed under "Widened walk" below as well, so that `specgate mutants` changes them too.                                                               |

A `member` decision is one element of a module-level collection the unit tests membership in
(`includes`, `has`, `in`, `some((p) => v.startsWith(p))`, …), or of an array literal probed in
place (`["self", "src"].includes(item)`, collection `inline list at line N`).

**Widened walk (`widen: true`, #61).** These sites also become decisions:

- the default of a parameter or of a destructured parameter (`initialValue = 0`,
  `{ delta = 1 }`): `constant`, `0`, `1` and `-1` included
- a number added to or subtracted from a parameter of the unit or of a helper it reaches
  (`boundaries + 1`), and a number passed to `Math.max` / `Math.min` (`Math.max(0, …)`):
  `boundary`, `0`, `1` and `-1` included. A callback's parameter does not count, and arithmetic
  that only computes an array index is still skipped.
- a local `const` or a parameter default that holds a module collection
  (`const s = separators ?? STR_SPLITTERS; s.includes(c)`): probed as that collection, one
  `member` per element
- each word of a regex group of plain words (`/^(a|an|the)$/i`, inline or in a module `const`):
  one `member` per word, probe `exact`, collection `regex at line N` or the constant's name
- a literal argument of `new X(…)` (`new Uint8Array(16)`) or a literal property of an object
  passed to it (`new Response(msg, { status: 413 })`), and a literal argument of a call on a
  parameter or an injected port (`c.res.headers.delete("Content-Length")`,
  `this.store.save("entry", 3600)`): `output`. Error and exception constructors are skipped.

Elsewhere `0`, `1` and `-1` stay excluded.

## Completeness gate

With `mutation.report` and a baseline report (the default `<out>/report.json`, which is
`.specgate/report.json` without `--out`, or `--baseline`), `mutant-survived` is a `fail` for a unit
that is new or whose `codeHash` (its body, the helpers it reaches and the module-level constants it
reads) changed since the baseline (`implHash` when the baseline has no `codeHash`), and for any unit
with more survivors (`survived` plus `noCoverage`) than the baseline had. Other survivors keep the
configured severity. A stale baseline (`baseline-stale`) turns the gate off. An accepted finding
(`@acceptFinding`, `--accept-baseline`) stays accepted.

`specgate scope --since <ref>` prints the functions and methods whose own lines, helper lines or
read module-level constants changed since `ref` (`git diff`, plus untracked files), their owned
line ranges merged per file as Stryker `--mutate` ranges, and the ids of their value mutants for
`specgate mutate run --only`. `--json` prints `{ units, ranges, valueMutants }`.

## Presets

`dddTs` (`import { dddTs } from "@marbull-x-inc/specgate"`, or `"ddd-ts"` in a JSON config):

- `surface.include`: `src/application/**/*.ts`, `src/domain/**/*.ts`,
  `packages/application/src/**/*.ts`, `packages/domain/src/**/*.ts`
- `surface.exclude`: tests, `*.d.ts`, `index.ts` barrels, `*.generated.ts` and `dtos/`
- `surface.mode`: `"referenced"`
- `tests.include`: `tests/**/*.test.ts`, `test/**/*.test.ts`, `packages/*/test/**/*.test.ts`

It sets no `files`, so every application and domain file is `pure`. A preset is just an object;
write your own and pass it in `presets`.
