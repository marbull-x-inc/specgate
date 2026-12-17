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

## Top level

| Option     | Default           | Meaning                                                                                                                                                                       |
| ---------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root`     | `"."`             | Repository root, relative to the config file.                                                                                                                                 |
| `tsconfig` | `"tsconfig.json"` | Program options come from here. Surface and test files are added as root files even when the tsconfig does not include them. Without a tsconfig a permissive default is used. |
| `mode`     | `"advisory"`      | `"advisory"` always exits 0; `"blocking"` exits 1 on any `fail` finding. `check --strict` behaves like blocking for one run.                                                  |
| `rules`    | `{}`              | Severity per rule id: `"fail"`, `"warn"`, `"info"`, `"off"`. Unlisted rules keep their default (see README).                                                                  |

## `surface`

| Option             | Default                                         | Meaning                                                                                                                                                                                                                                                                                    |
| ------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `include`          | `["src/**/*.ts"]`                               | Globs of files whose exports may be units.                                                                                                                                                                                                                                                 |
| `exclude`          | `["**/*.test.ts", "**/*.spec.ts", "**/*.d.ts"]` | Globs removed from `include`.                                                                                                                                                                                                                                                              |
| `mode`             | `"referenced"`                                  | `"referenced"`: an export is a unit only when a non-test module imports it (named import, namespace import, re-export). A module is a test when it is in `tests.include` or is shaped like one (`*.test.*`, `*.spec.*`, `__tests__/`, `__mocks__/`). `"exported"`: every export is a unit. |
| `classPattern`     | unset                                           | Regular expression; only classes whose name matches contribute methods (for example `"UseCase$                                                                                                                                                                                             | Service$"`). Unset means every exported class. |
| `operationPattern` | unset                                           | Regular expression on the operation name (method or function). Lets a repository adopt one operation at a time, even with `mode: "blocking"`.                                                                                                                                              |
| `entries`          | `{}`                                            | `package.json#exports` subpath → source module (`{ "./runtime": "src/runtime/index.ts" }`), for entries whose targets are build output only. Mapped subpaths are read from a condition that points to a `.ts` source under `root` without this.                                            |

Units are also: exported type aliases and non-`@port` interfaces whose doc has `@guarantee` (`type`), and the `@packageDocumentation` comment of each `package.json#exports` entry module (`entry`, id `entry#main` / `entry#<subpath>`); see the README section on types and package entries.

Units are: exported functions (declarations, arrow/function expressions, and constants whose
value is callable, such as `export const defu = createDefu()`; when such a constant only renames a
function of the same module, `export const persist = persistImpl as unknown as Persist`, that
function's body is the unit's for decisions and mutants; a declaration exported only as the
module's default, `const useCounter = …; export default useCounter` or `export default function
useBoolean`, is a unit under its declared name), public methods of exported
classes (static or instance; `private` / `protected` / `#name` excluded), and exported
interfaces marked `@port`. Overload signatures and their implementation are one unit; a
`@guarantee` on any of the signatures belongs to it. Classes marked `@entity` become vocabulary
instead. A `@guarantee` anywhere else is reported by `guarantee-on-non-unit`.

## `tests`

| Option                                        | Default                                                   | Meaning                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `include`                                     | `["tests/**/*.test.ts", "**/*.test.ts", "**/*.spec.ts"]`  | Test files to read. Also excluded from counting as referrers in `surface.mode: "referenced"`.                                                                                                                                                                                                                                                                                                         |
| `adapter`                                     | `"vitest"`                                                | `"bun"`, `"vitest"`, `"jest"` or `"playwright"`. Affects what `gen` emits (imports, `test.describe`, `fixme`) and `test.describe` recognition.                                                                                                                                                                                                                                                        |
| `mirror.from` / `mirror.to` / `mirror.suffix` | `"src"` / `"tests"` / `".test.ts"`                        | `src/a/b.ts` → `tests/a/b.test.ts`. Files outside `from` keep their full path under `to`.                                                                                                                                                                                                                                                                                                             |
| `describeOperationPatterns`                   | `["^method (\\w+)\\(\\)$", "^(\\w+)\\(\\)$", "^(\\w+)$"]` | Regular expressions whose first group names the operation when a `describe` title is used to complete a bare `<id>` title. The target (class) is the first `describe` title that is a plain identifier; when the test title names its operation (`isPosition.ok.x`), that title is the target only if the surface has such a target (a class or port).                                                |
| `prefixes`                                    | `{}`                                                      | Category prefix per guarantee kind, e.g. `{ ok: "正常系:", err: "異常系:" }`. `gen` writes it **before** the key (`正常系: Quest#create.ok.recorded …`) and linking strips any configured prefix before reading the key, so a repository rule that wants the prefix first keeps working.                                                                                                              |
| `importExtension`                             | `""`                                                      | Extension `gen` writes on relative imports: `""`, `".ts"` (Bun, `allowImportingTsExtensions`) or `".js"` (NodeNext).                                                                                                                                                                                                                                                                                  |
| `generatedSuffixes`                           | `[".doctest.test.ts", ".property.test.ts"]`               | Files `gen` owns completely. They are rewritten every run and never linked to guarantees.                                                                                                                                                                                                                                                                                                             |
| `lineWidth`                                   | `120`                                                     | `gen` wraps a `test.todo(...)` line that would exceed this width the way common formatters do. Other generated lines may still need the project formatter.                                                                                                                                                                                                                                            |
| `quote`                                       | `"auto"`                                                  | Quote style of generated string literals: `"double"`, `"single"`, or `"auto"`, which reads Biome `javascript.formatter.quoteStyle` (`biome.json` / `biome.jsonc`) or Prettier `singleQuote` (`.prettierrc`, `.prettierrc.json`, `package.json#prettier`) in `root` and falls back to double. Only generated text is re-quoted.                                                                        |
| `titleLength`                                 | `100`                                                     | Longest generated test title. The prefix and key stay whole; the statement is cut at a word with "…" and written in full as a comment above the test. `0` never cuts. Linking reads only the key.                                                                                                                                                                                                     |
| `titlePrefixes`                               | `[]`                                                      | More prefixes stripped from a title before the key is read, for categories `gen` should not write (for example `["異常系:"]` when `prefixes.err` is `"準正常系:"`). Matching only.                                                                                                                                                                                                                    |
| `prefixRules`                                 | `[]`                                                      | `[{ id, throws?, prefix }]`, tried in order before `prefixes[kind]` when `gen` writes a title: the first rule whose `id` regular expression matches the guarantee id (and `throws`, if given, its error type) gives the prefix. Use it when a kind splits into categories, such as 4xx and 5xx errors.                                                                                                |
| `arrange`                                     | unset                                                     | `{ sut?, port?, imports? }` templates for projects whose tests take the unit and its dependencies from a container. `sut` replaces `new Target(ports…)`; `port` replaces each port's stub; placeholders `{Target}`, `{operation}`, `{Port}`, `{member}`; `imports` are added as written. With `port` set, the frame, atomic and idempotent skeletons (which need recording stubs) become `test.todo`. |
| `literalLimit`                                | `1000`                                                    | Most literal values recorded per test (`TestCase.literals`), which `decision-untested` and the `decision-unspecified` downgrade read.                                                                                                                                                                                                                                                                 |
| `results`                                     | unset                                                     | Test results another tool wrote in the same CI job, relative to `root`, or a list of them: JUnit XML (Vitest, `bun test --reporter=junit`, jest-junit) or the JSON of `vitest --reporter=json` / `jest --json`. Turns `test-failed` on; each input that cannot be read gives its own `test-results-unreadable`. How results join to tests is described below.                                         |

A result is joined to a test by file (equal, or one path a suffix of the other; a JUnit test case
without a file matches any) and by full title: the `describe` titles and the test title joined
with one space, as Jest and Vitest write `fullName`. An `each` title's placeholders (`%s`, `%i`,
`$name`, `${…}`) match any text, and the test counts as failed when any of its rows failed.

## `ids`

| Option         | Default                                                               | Meaning                                                                                                                                                                                                                                                                                              |
| -------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pattern`      | `^(ok\|err\|atomic\|frame\|idempotent)(\.[a-z0-9]+(?:-[a-z0-9]+)*)*$` | What a guarantee id may look like. The first segment is the _kind_ and drives `prefixes` and `gen`'s automatic branches. Use `^G[1-9]\d*$` for numbered ids.                                                                                                                                         |
| `placeholder`  | `"TODO"`                                                              | The id `scaffold` writes; `check` reports it with `guarantee-placeholder`.                                                                                                                                                                                                                           |
| `deriveThrows` | `true`                                                                | Give `@throws` written without an id one: `err.<error type in kebab case>` (`-2`, `-3`, … when repeated). The type is the leading `{@link X}`, a leading error-shaped word or code span, else `Error`. Off, or when the derived id does not match `pattern`, the old `guarantee-id-invalid` applies. |

## `tsdoc`

| Option  | Default | Meaning                                                                                                                                                                                                      |
| ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `jsdoc` | `false` | Accept JSDoc conventions silently: undefined block tags (`@name`, `@category`, `@summary`), `{type}` and `[optional]` in `@param`, a missing hyphen, `{` in prose and examples. The content is still parsed. |

## `output`

| Option     | Default                    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dir`      | `".specgate"`              | Where `check` writes `report.json`, `summary.md`, `report.sarif`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `docsDir`  | `"docs/spec"`              | Where `docs` writes Markdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `baseline` | `<dir>/report.json`        | Previous report used for change detection (`guarantee-changed-test-unchanged`, `impl-changed-spec-unchanged`, `operation-removed`). Each report records the commit `.git` points to (`revision`) and a hash of the resolved config (`configHash`). When the default `<dir>/report.json` was written on another revision or under another config, it may come from another branch: the change-detection findings are one step lower and `baseline-stale` (info) names both. A baseline set here or passed with `--baseline` is compared as is. |
| `accepted` | `"specgate.accepted.json"` | Findings accepted at adoption, written by `check --accept-baseline` and meant to be committed. Matching findings are reported as `info` with `accepted: true`. For one reviewed finding, prefer an `@acceptFinding <rule-id> <value> <reason>` tag on the unit (see the README); `--accept-baseline` does not record findings a tag accepts.                                                                                                                                                                                                  |

## `provenance`

| Option      | Default                | Meaning                                                                                                               |
| ----------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `enabled`   | `true`                 | Record per guarantee the introducing commit (`git log -S`) and last change (`git blame`). Off outside a git checkout. |
| `prPattern` | `"\\(#(\\d+)\\)\\s*$"` | Regular expression applied to the commit subject; group 1 is the PR id (opaque to the tool).                          |

## `requirementHeader`

| Option    | Default                                        | Meaning                                                                                                                                          |
| --------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled` | `false`                                        | Read opaque frozen-requirement ids from the first 2000 characters of each test file into `tests[].requirementIds`. Nothing else interprets them. |
| `pattern` | `"^\\s*(?:\\*\|//)\\s*@requirement\\s+(\\S+)"` | Line pattern; group 1 is the id.                                                                                                                 |

## `envInputs`

| Option   | Default                                                           | Meaning                                                                                                                   |
| -------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `forbid` | `["Date.now", "new Date", "Math.random", "fetch", "process.env"]` | Expressions reported by `env-input-direct` when they appear in a unit's body (including private helpers reached from it). |

## `decisions`

| Option            | Default | Meaning                                                                                                                                                                                                                            |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ignore`          | `[]`    | Values (`"1000"`, `"__proto__"`) or constant names (`"RETRY_LIMIT"`) that `decision-unspecified` treats as named and `decision-untested` does not ask the tests for. Use it for values you deliberately leave out of the contract. |
| `collectionLimit` | `500`   | Most `member` decisions recorded per collection. Beyond it, `decision-collection-truncated` reports the collection once. A collection name in `ignore` skips it entirely (generated route manifests, for example).                 |
| `widen`           | `false` | Record the decisions listed under "Widened walk" below as well. It raises the static `decision-*` count; with a value-mutant report loaded, the decisions it measured are not reported (see `mutation`).                           |

A decision counts as named when a guarantee or `@example` of the unit, or of a surface unit that
calls it, contains one of its values (numbers compared by value, so `86_400_000` and `8.64e7`
count; strings with no letter directly before or after them, a plural `s` allowed) or its
constant name in a code span (names of three characters or more). `0`, `1`, `-1`, empty strings,
`typeof` checks, thrown error messages, strings in type positions (`as T<O["normalize"]>`), the
replacement pattern of `replace` / `replaceAll`, and arithmetic that only computes an array index
(`out[i * 2 + 2]`) are never decisions.

A `member` decision is one element of a module-level collection the unit tests membership in
(`includes`, `has`, `in`, `some((p) => v.startsWith(p))`, …), or of an array literal probed in
place (`["self", "src"].includes(item)`, collection `inline list at line N`). It is named when the
guarantee names the collection in a code span. Members the contract never names are reported once per
collection, not per element.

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

A decision counts as used by a test when a test linked to the unit, or to a surface unit that
calls it, writes the value as a literal in its body, its `each` table or a module-level `const`
of the same test file that they reference: numbers by value (a `boundary` also by value ± 1), an
`output` inside a longer string, a `member` the way the unit probes it (a prefix list is pinned
by a longer path that starts with the element), anything else by equality. A `match` on a word
also counts as used when one of the unit's own linked tests (not a caller's) writes a quantity
with it as the unit, `"10 years"` for `case "years":`.

## `mutation`

| Option      | Default                                                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `report`    | unset                                                   | Mutation-testing-report-schema JSON (versions 1–3, Stryker's `mutation.json`) another tool wrote, relative to `root`, or a list of them read together (Stryker's report and a value-mutant report). Each path that cannot be used gives its own `mutation-report-unreadable`. Unset turns `mutant-survived`, `unit-not-executed` and `mutation-report-unreadable` off. Paths in the report resolve against its `projectRoot`, else `root`. |
| `detected`  | `["Killed", "Timeout", "RuntimeError", "CompileError"]` | Statuses that count as caught by the tests (`units[].mutation.killed`). `Survived` and `NoCoverage` count as such; every other status is `ignored`.                                                                                                                                                                                                                                                                                        |
| `findings`  | `"mutant"`                                              | `"mutant"`: one `mutant-survived` per mutant the tests let through. `"unit"`: one per unit, with the counts and up to `listLimit` survivors by line, each with the decision it changed. `mutant-contradicts-guarantee` stays one per mutant either way.                                                                                                                                                                                    |
| `listLimit` | `5`                                                     | Survivors listed in a per-unit finding (`findings: "unit"`).                                                                                                                                                                                                                                                                                                                                                                               |
| `exclude`   | `[]`                                                    | Unit ids or file globs whose mutants are counted in `units[].mutation` but give no `mutant-survived` / `unit-not-executed`. Use it for code that tests outside this config exercise.                                                                                                                                                                                                                                                       |

A value-mutant report (`mutatorName: "Value"`, written by a runner from `specgate mutants`) also
measures decisions. A decision whose value mutant has an outcome (a status in `detected`,
`Survived` or `NoCoverage`) gives neither `decision-unspecified` nor `decision-untested`: the
report has run what the static rules can only guess at. If the mutant was killed, a test fails
when the value changes. If it survived or was not run, `mutant-survived` reports it, or
`mutant-contradicts-guarantee` when a guarantee or example of the unit names the value. A `member`
is measured by the removal of its element, entry or regex alternative, and any other decision by
a change of each of its values on its own line. A report mutant is matched to today's sources by
file, line, column and description, so a stale report measures nothing, and neither does an
`Ignored` mutant.

## `resolve`

| Option              | Default | Meaning                                                                                                                                                         |
| ------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ignore`            | `[]`    | Tokens never reported as unresolved.                                                                                                                            |
| `allowProgramTypes` | `true`  | Accept PascalCase and SCREAMING_CASE tokens that name a class, interface, type alias, enum, enum member or string-literal union member anywhere in the program. |

## `files` and `pure`

File classes of design 0005 (`docs/design/0005-clean-structure-for-mutation.md`). The structure
rules (`pure-imports-io`, `imports-composition`, `pure-io-module`, `pure-package`) and the
documented-contract rules (`doc-summary`, `doc-param`, `doc-returns`, `doc-returns-variant`,
`doc-type-property`, `port-method-kind`, `doc-io-file`) and the anti-pattern rules below run only
when `pure` is set, even to `{}`;
the report then lists every surface file with its class in `files`.

| Option                | Default | Meaning                                                                                                                                                                           |
| --------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files.io`            | `[]`    | Globs of surface files that perform I/O: port implementations, database and HTTP clients. They may import anything except `composition` files.                                    |
| `files.composition`   | `[]`    | Globs of the files that wire `io` implementations into `pure` code (`src/main.ts`). They may import anything; nothing else may import them. `io` wins when both match.            |
| `pure`                | unset   | Turns the structure rules on. Every surface file that is neither `io` nor `composition` is `pure`.                                                                                |
| `pure.allow`          | `{}`    | Packages a `pure` file may import values from, keyed by package name (`"zod"`, `"@scope/name"`; a built-in with or without `node:`). Presets' entries are merged with the repo's. |
| `pure.allow.*.throws` | `{}`    | Error types the package's calls throw (`{ "ZodType.parse": "ZodError" }`). Recorded now; the exception-flow rules of 0005 phase 4 read it.                                        |
| `pure.random`         | `[]`    | Modules whose value imports generate ids or random values (`"uuid"`, `"nanoid"`); a `pure` file that imports one gets `pure-random`.                                              |
| `pure.log`            | `[]`    | Modules whose value imports log (`"pino"`, `"./logger"`, as written in the import); a `pure` file that imports one gets `pure-log`.                                               |
| `pure.locators`       | `[]`    | Calls that fetch an implementation from a container, by callee text or method name (`"container.get"`, `"getInstance"`); `pure-hidden-injection`.                                 |

With `pure` set, two of the test completeness rules of 0005 phase 6 run too: `unit-no-test` (a
function or method of a `pure` file that no test calls) and `test-mocks-pure` (a test mocks a
`pure` module). A test calls a unit when its body, a function of the test file the body calls, or
the `each` table of the test or an enclosing `describe` reaches the unit's declaration, resolved
by the type checker; the report lists those tests in `units[].tests`.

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

### Anti-patterns

The `pure-*` rules, `throw-non-error` and `call-unresolved` check every node of a `pure` file, module level
included, not only unit bodies. A global counts only when no binding of the project shadows it:
a parameter named `fetch` or a local `Date` is an injected value. In `pure` files these rules
replace `env-input-direct`, which keeps reporting in other files and when `pure` is unset.

| Rule                     | Reported                                                                                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pure-clock`             | `Date.now`, `new Date()`, `Date()`, `performance.now`, `process.hrtime`, `Temporal.Now`                                                                                                                   |
| `pure-locale`            | local `Date` getters and setters, `toString`; `toLocale*` and `Intl.*` without a locale (and `timeZone` for dates); `localeCompare` without a locale; `new Date(y, m, …)`; date strings without an offset |
| `pure-random`            | `Math.random`, `crypto.randomUUID`, `crypto.getRandomValues`, random exports of `node:crypto`, value imports of `pure.random` modules                                                                     |
| `pure-env`               | `process.env`, `process.argv`, `process.cwd`, `import.meta.env`, `Bun.env`, `Deno.env`                                                                                                                    |
| `pure-io-global`         | `fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `sessionStorage`, `indexedDB`, `document`, `window`, `navigator`                                                                                  |
| `pure-timer`             | `setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`, `requestAnimationFrame`                                                                                                                    |
| `pure-log`               | `console`, value imports of `pure.log` modules                                                                                                                                                            |
| `pure-module-state`      | module-level `let` / `var`; top-level statements other than declarations; assignment, `++`, `delete`, mutating array or collection methods and `Object.assign` on a module-level binding                  |
| `pure-hidden-injection`  | a parameter default that builds a `@port` type; calls listed in `pure.locators`                                                                                                                           |
| `throw-non-error`        | `throw` of a value whose type lacks `name` and `message` (a string, a plain object); `unknown` and `any` are not reported                                                                                 |
| `pure-param-mutation`    | assignment, `++`, `delete`, mutating array or collection methods and `Object.assign` on a value reached from a parameter (destructured ones included); rebinding the parameter itself is not reported     |
| `pure-instance-mutation` | the same changes on `this` in a method, outside the constructor and property initializers                                                                                                                 |
| `call-unresolved`        | a call or `new` the checker resolves to no declared signature (a call through `any`, an untyped package); `super()` and `import()` are not reported                                                       |

Each finding quotes the expression as written; `@acceptFinding pure-clock "Date.now" <reason>` on
the enclosing unit accepts it. Single-file checks that need no type information (floating
promises, swallowed `catch`, unbounded loops, complexity) are left to Biome or ESLint.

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
reached through `this.helper()` stays as it is).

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
extra tags are reported. The set is computed from the code:

- `throw` of a value whose type is an `Error`: its class name.
- A call or `new` into a function, method or constructor of a `pure` file: that function's set,
  transitively; recursion is followed to a fixed point. A function expression counts where it is
  passed to a call (`items.map((x) => parse(x))`), since the callee may run it; one stored or
  returned counts when it is called. A higher-order function that only stores its callback is
  therefore over-reported: accept that finding.
- A call to anything else (a `@port` method, an `io` function, a declaration file): the
  `@throws` tags on its declaration.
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

## Completeness gate

With `pure` set, `mutation.report` and a baseline report (the default `.specgate/report.json` or
`--baseline`), `mutant-survived` is a `fail` for a unit that is new or whose `codeHash` (its body,
the helpers it reaches and the module-level constants it reads) changed since the baseline
(`implHash` when the baseline predates `codeHash`), and for any unit with more survivors (`survived` plus `noCoverage`) than the
baseline had. Other survivors keep the configured severity. A stale baseline (`baseline-stale`)
turns the gate off. An accepted finding (`@acceptFinding`, `--accept-baseline`) stays accepted.

With `pure` set, a mutant in a `pure` file that ends in `Timeout` or `RuntimeError` gives
`mutation-design-leak`: pure code can only kill or keep a mutant.

`specgate scope --since <ref>` prints the functions and methods whose own lines, helper lines or
read module-level constants changed since `ref` (`git diff`, plus untracked files), their owned
line ranges merged per file as Stryker `--mutate` ranges, and the ids of their value mutants for
`specgate-mutate run --only`. `--json` prints `{ units, ranges, valueMutants }`.

## Presets

`dddTs` (`import { dddTs } from "@marbull-x-inc/specgate"`): application and domain directories as the
surface (`src/{application,domain}/**`, `packages/{application,domain}/src/**`), DTOs and
barrels excluded, tests mirrored to `tests/unit`, environment inputs extended with
`crypto.randomUUID`. A preset is just an object; write your own and pass it in `presets`.
