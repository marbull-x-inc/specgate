# Benchmark 0004: report

The rules of design 0005, run on the 17 public projects of 0001 and 0003 (`projects.md`), under
the pre-registered `protocol.md` and its three deviations, all of them harness or bookkeeping,
none changing a rule or a threshold. Data: `data/summary.json` (all numbers below),
`data/verdicts.json` (one verdict per reviewed finding, with reasons), `data/<project>/q2.json` and
`data/q2-reasons.json`.

## Summary

- **Q1.** 2,443 findings over 22 rules; 467 reviewed. One rule meets the protocol's demotion test
  (more false than real): `test-no-assertion`, 1 real and 39 false of 40. Every other rule has
  more real than false verdicts, and the anti-pattern rules of section 2 are nearly exact
  (98 real, 8 false; all 8 from one cause). Of the 110 false verdicts, 109 come from specgate's
  extraction, and they group into 17 causes (issue candidates below).
- **Q2.** The design's claim does not hold. Of 586 recorded `Timeout` / `RuntimeError` mutants,
  400 sit in `pure` files that have no section 2 finding (claim: 0). None of the 400 is explained
  by something section 2 missed: 16 break a loop's bound (inherent to loops), 379 are runner or
  test-harness time-outs of code that does finish, and 4 are `RuntimeError`s from floating
  promises. `mutation-design-leak`'s premise has to change.
- **Time.** `specgate check` took 0.4–4.1 s per project (median 1.0 s).
- **Re-run after PR #96** (added; last section). Of the reviewed findings, 104 of 110 false ones
  are gone and 328 of 337 real ones remain. Of the 9 real ones gone, 4 are a regression in
  `pure-module-state` (issue candidate 19); the rest are intended or narrower attributions.
- **Per-rule precision and severity proposals** after the re-runs: `rule-review.md`.

## Q1: per-rule verdicts

`reviewed` is all findings when a rule has at most 40, else a stratified sample of 40 (seed
`0004`). Precision is real / (real + false), with `config` verdicts left out.

| Rule                    | Findings | Reviewed | Real | False | Config | Precision | Proposal              |
| ----------------------- | -------: | -------: | ---: | ----: | -----: | --------: | --------------------- |
| test-no-assertion       |    1,595 |       40 |    1 |    39 |      0 |      0.03 | **warn, until fixed** |
| test-expected-from-impl |       29 |       29 |   15 |    14 |      0 |      0.52 | keep; fix extraction  |
| doc-summary             |       31 |       31 |   18 |    13 |      0 |      0.58 | keep; fix extraction  |
| doc-throws              |       38 |       38 |   24 |    14 |      0 |      0.63 | keep; fix extraction  |
| pure-io-global          |       26 |       26 |   18 |     8 |      0 |      0.69 | keep; fix extraction  |
| doc-param               |      161 |       40 |   29 |    11 |      0 |      0.72 | keep; fix extraction  |
| unit-no-test            |       46 |       40 |   30 |    10 |      0 |      0.75 | keep; fix extraction  |
| doc-returns             |      118 |       40 |   39 |     1 |      0 |      0.97 | keep                  |
| doc-type-property       |      152 |       40 |   40 |     0 |      0 |      1.00 | keep                  |
| test-nondeterministic   |      144 |       40 |   40 |     0 |      0 |      1.00 | keep (see notes)      |
| pure-instance-mutation  |       26 |       26 |   26 |     0 |      0 |      1.00 | keep                  |
| call-unresolved         |       12 |       12 |   12 |     0 |      0 |      1.00 | keep                  |
| pure-module-state       |       11 |       11 |   11 |     0 |      0 |      1.00 | keep                  |
| pure-param-mutation     |       10 |       10 |   10 |     0 |      0 |      1.00 | keep                  |
| pure-env                |        9 |        9 |    9 |     0 |      0 |      1.00 | keep (see notes)      |
| pure-log                |        6 |        6 |    6 |     0 |      0 |      1.00 | keep                  |
| pure-random             |        2 |        2 |    2 |     0 |      0 |      1.00 | keep                  |
| pure-timer              |        2 |        2 |    2 |     0 |      0 |      1.00 | keep                  |
| throw-non-error         |        2 |        2 |    2 |     0 |      0 |      1.00 | keep                  |
| doc-io-file             |        3 |        3 |    2 |     0 |      1 |      1.00 | keep                  |
| tsdoc-syntax            |       19 |       19 |    1 |     0 |     18 |      1.00 | keep (deviation 3)    |
| pure-package            |        1 |        1 |    0 |     0 |      1 |         — | keep                  |

Rules with no finding on any project (pure-clock, pure-locale, pure-hidden-injection,
pure-imports-io, imports-composition, pure-io-module, and the mutation and completeness rules,
which need a mutation report or a baseline) are not judged here.

**`test-no-assertion`.** 1,529 of its 1,595 findings are valibot's, whose tests assert through
`expectSchemaIssue` and similar helpers imported from `library/src/vitest/`; specgate follows only
helpers defined in the test file. One more is a Testing Library `getByText`, which throws on a
miss. Precision is 0.03 in the sample, so the rule goes to `warn` by the protocol's test until the
helper is followed (issue 1); after that it should be measured again.

**Rules near the line.** `test-expected-from-impl` (0.52) and `doc-summary` (0.58) have more real
than false verdicts but not by much, and every false verdict is extraction. Their false findings
come from few projects (neverthrow above all), so the precision outside those projects is higher.

### Notes on real findings

These are true as stated, but the reviewers found the message or severity misleading:

- `pure-env`: all 9 are `process.env.NODE_ENV` dev checks, which bundlers replace. Consider `warn`
  for `NODE_ENV`, or a note in the message.
- `test-nondeterministic`: most `new Date()` reads (es-toolkit, valibot) build a Date to pass in,
  so the assertion does not depend on the clock. The rule is right that the test reads the clock;
  whether that makes it flaky depends on use.
- `doc-throws`: several real findings are defensive branches marked `istanbul ignore` (cron-parser).
  With a plain-text `@throws Error if …` (ms), the message should say that the tag needs the
  `{@link X}` form rather than that none names the error.
- `pure-io-global`: feature detection (`typeof window.addEventListener === 'function'`,
  `'ontouchend' in document`) reads the global without doing I/O; "performs I/O" overstates it.
- `pure-param-mutation`, `pure-instance-mutation`: hono's and zustand's middlewares change the
  context or store by contract; cron-parser's instance changes are memo caches or are restored in
  `finally`. Real, but expected in those designs; the accept tag is the way out.
- `unit-no-test`: many real findings are internals reached only through another unit (cac's
  `check*` through `parse()`). "No test calls it" is true; readers may take it as "untested".
- `doc-type-property`: properties documented with `//` comments (react-hotkeys-hook). The message
  could say that only doc comments count.

## Q2: Timeout and RuntimeError in pure files

All 586 mutants were found at their recorded positions in the patched clones.

| Class                                 | Mutants |
| ------------------------------------- | ------: |
| `io` (express-rate-limit)             |      54 |
| `pure`, file with a section 2 finding |     132 |
| `pure`, file with none (the claim: 0) | **400** |

The 400: react-hook-form 366, es-toolkit 18, cron-parser 15, zustand 1.

| Mechanism                    | Mutants | Basis                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| test-harness                 |     184 | react-hook-form `useForm.ts` (167): 167 of its 170 mutants time out, none survive, even those that crash at first render; es-toolkit (17): static mutants run the whole suite, and 0003 recorded full-suite time-outs at 15 workers. **Inferred from patterns**; per-mutant reports were not kept. |
| test-wait-accumulation       |     195 | react-hook-form hooks: broken behaviour makes `waitFor` / `findBy` wait 1 s each until the sum passes Stryker's limit. **Inferred from patterns.**                                                                                                                                                 |
| loop-nontermination          |      16 | cron-parser 14, es-toolkit 1, zustand 1: loop condition, step or body mutated, or the repeat-interval check bypassed so `index += 0` repeats. Read in the source.                                                                                                                                  |
| unbounded-work-guard-removed |       1 | cron-parser: `#assertMaxFieldValues` emptied, so a test's large input expands without limit. Read in the source.                                                                                                                                                                                   |
| runtime-error-in-pure        |       4 | react-hook-form: a `.then` without `.catch` rejects; jest's worker dies of the unhandled rejection. Traces in 0003's `stryker.log`.                                                                                                                                                                |

**Could a rule have flagged them?** No rule of section 2. The 17 loop and guard mutants are
inherent: the mutant breaks the bound that the data sets, and no rule on the code can forbid
that. The 4 runtime errors would be caught by a floating-promise lint (`no-floating-promises`),
which section 2 leaves to Biome / ESLint. The 379 harness time-outs are of code that finishes.

**What the claim should say.** Section 2 removes the environmental causes of `Timeout` and
`RuntimeError` (clock, randomness, I/O, timers, module state, logging). It cannot remove
time-outs from mutated loop bounds or from the test runner, and `RuntimeError`s go away only
with a floating-promise lint. So `mutation-design-leak`, which reports every `Timeout` /
`RuntimeError` in a `pure` file as a hole in section 2, would mostly report false findings. The
proposal is to count `Timeout` as detected (as Stryker does) and to keep `RuntimeError` only,
pointing at the floating-promise lint as the likely cause.

**Classification note.** react-hook-form's hook files are `pure` only because the mechanical
config lets `react` in through `pure.allow`. Hooks hold framework state (`useState`, `useEffect`,
`useRef`). A rule that reports React hook calls in `pure` files, or a preset default that keeps
`react` out of `pure.allow`, would take those 366 mutants out of scope (issue candidate 18).

## Issue candidates

Extraction causes of false verdicts, with the count in the sample and an example.

| #   | Rule                                | Cause                                                                                                                                                  | False | Example                                                  |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----: | -------------------------------------------------------- |
| 1   | test-no-assertion                   | Assertion helpers imported from another file are not followed (only those in the test file are)                                                        |    38 | valibot `library/src/schemas/nan/nan.test.ts:99`         |
| 2   | doc-summary, doc-param, doc-returns | A class method's doc on the interface it `implements` is not inherited                                                                                 |    17 | neverthrow `src/result.ts:388` (`Ok#orTee`)              |
| 3   | test-expected-from-impl             | Units are paired with expected values per test, not per assertion; a method call on a union links to every class                                       |    12 | neverthrow `tests/index.test.ts:324`                     |
| 4   | pure-io-global                      | The operand of `typeof x !== 'undefined'` is taken as a use of the global                                                                              |     8 | react-hotkeys-hook `src/lib/isHotkeyPressed.ts:3`        |
| 5   | doc-throws                          | The built-in table ignores arguments (`' '.repeat(n)` with `n > 0` guarded, `new Array(arr.length)`)                                                   |     7 | cac `src/utils.ts:93`                                    |
| 6   | doc-throws                          | `allowance.throws[name]` finds `Object.prototype` members: luxon's `valueOf` "throws" `function valueOf() { [native code] }`                           |     4 | cron-parser `src/CronExpression.ts:229`                  |
| 7   | doc-param                           | Only the first documented overload's `@param` names are read                                                                                           |     4 | valibot `library/src/actions/length/length.ts:78`        |
| 8   | unit-no-test                        | A barrel import under `moduleResolution` Classic (tsconfig with `module: ESNext` and no `moduleResolution`) does not resolve; ufo links no test at all |     4 | ufo `test/parse.test.ts:194`                             |
| 9   | unit-no-test                        | JSX elements (`<FormProvider>`, a `renderHook` wrapper) are not calls                                                                                  |     2 | react-hotkeys-hook `src/test/HotkeysProvider.test.tsx:9` |
| 10  | unit-no-test                        | Calls in `beforeEach` or a `describe` body are not linked to the tests                                                                                 |     2 | hono `src/middleware/body-limit/index.test.ts:28`        |
| 11  | test-expected-from-impl             | Swapped `expect(unit()).toEqual(other())` is read as the expected side coming from the unit                                                            |     2 | neverthrow `tests/index.test.ts:481`                     |
| 12  | doc-summary, doc-param              | `export const x = Y.method` does not take `Y.method`'s doc                                                                                             |     2 | neverthrow `src/result.ts:587`                           |
| 13  | unit-no-test                        | Calls through a computed symbol key, and `yield*`, are not calls                                                                                       |     2 | cron-parser `tests/CronExpressionParser.test.ts:359`     |
| 14  | doc-throws                          | A function argument is taken to run at the call (callbacks stored for later), and a generator's throw to happen when it is called                      |     2 | jotai `src/vanilla/utils/atomWithRefresh.ts:19`          |
| 15  | doc-param                           | JSDoc `[options.strict=false]` parses to an empty name                                                                                                 |     1 | cron-parser `src/CronExpressionParser.ts:113`            |
| 16  | doc-param                           | With two doc comments before a declaration only the last is read; TypeScript attaches both                                                             |     1 | es-toolkit `src/string/kebabCase.ts:24`                  |
| 17  | doc-throws                          | A plain-text `@throws Error if …` is not read as naming `Error`                                                                                        |     1 | ms `src/index.ts:51`                                     |
| 18  | (new)                               | React hooks in `pure` files: no rule, and `react` in `pure.allow` makes hook files `pure`                                                              |     — | react-hook-form `src/useForm.ts`                         |

Smaller notes: `pure-param-mutation` reports jotai `splitAtom.ts` one line low (12 for 11);
`pure-module-state` reports react-hook-form's `displayName` assignment twice.

**Correction (after PR #96).** The splitAtom note above is wrong: line 12 is right. In jotai
`c4e3bc3`, `src/vanilla/utils/splitAtom.ts` has `(m.has(k) ? m : m.set(k, c())).get(k) as T` on
line 12, so `pure-param-mutation` points at `m.set(k, c())` correctly. The verdict (`real`) stands;
its note in `data/verdicts.json` (jotai, index 56, "off by one") is left as recorded.

## Threats to validity

- One reviewer per rule group (Claude subagents, briefed with the protocol's oracle); no second
  rating. Verdicts with reasons are in `data/verdicts.json` for checking.
- Q2's react-hook-form and es-toolkit mechanisms (379 of 400) are inferred from patterns and from
  0003's deviations, not observed per mutant; 0003 kept summaries, not full Stryker reports. The
  conclusion that none comes from a section 2 gap does not depend on that: those files have no
  clock, random, I/O, timer or module-state use for a mutant to reach.
- `files.io` and `pure.allow` are mechanical (protocol). Two config verdicts came from that, and
  the react-hook-form classification above.

## Re-run after PR #96

PR #96 fixed issue candidates 1–17 and checked each fix only with a minimal reproduction. The 17
projects were checked again with specgate `72944cf` (main after PR #96), the same clones, patch
and configs (protocol, deviation 4). Data: `data/rerun/<project>/`, and `data/rerun/compare.json`
from `scripts/rerun-compare.mjs`. No finding was judged again: each of the 467 reviewed findings
was matched to the re-run by its fields, and its original verdict was carried over.

A reviewed finding is **still reported** when the re-run has a finding with the same rule, file,
line, unit, test and message (325), or the same but on another line (1, cron-parser: the same
test's first `toThrow` instead of its second) or with another message (3, below). It is **gone**
otherwise.

| Original verdict | Reviewed | Still reported | Gone |
| ---------------- | -------: | -------------: | ---: |
| real             |      337 |            328 |    9 |
| false            |      110 |              6 |  104 |
| config           |       20 |             20 |    0 |

The expected result holds: 104 of 110 false findings are gone, and 328 of 337 real ones remain.
All findings: 2,443 before, 826 after (valibot's `test-no-assertion` alone goes from 1,529 to 0).
`specgate check` took 0.5–4.6 s per project (median 0.9 s).

### Per rule

`Before` and `After` count all findings of the rule. `Real` and `False` are the reviewed findings
with that verdict: still reported / gone. `New` counts re-run findings that match no finding of
the original run; they are not judged. Rules whose reviewed findings all remain and have no new
finding are summed in the last row.

| Rule                    | Before | After | Real    | False  | New |
| ----------------------- | -----: | ----: | ------- | ------ | --: |
| test-no-assertion       |  1,595 |    66 | 1 / 0   | 1 / 38 |   0 |
| test-expected-from-impl |     29 |    12 | 12 / 3  | 0 / 14 |   0 |
| doc-summary             |     31 |    18 | 18 / 0  | 0 / 13 |   0 |
| doc-throws              |     38 |    30 | 24 / 0  | 1 / 13 |   5 |
| unit-no-test            |     46 |    34 | 30 / 0  | 0 / 10 |   0 |
| doc-param               |    161 |   140 | 29 / 0  | 3 / 8  |   8 |
| pure-io-global          |     26 |    18 | 18 / 0  | 0 / 8  |   0 |
| pure-module-state       |     11 |     6 | 6 / 5   | —      |   0 |
| doc-returns             |    118 |   114 | 38 / 1  | 1 / 0  |   0 |
| 13 other rules          |    388 |   388 | 152 / 0 | —      |   0 |

The 13 other rules: call-unresolved, doc-io-file, doc-type-property, pure-env,
pure-instance-mutation, pure-log, pure-package, pure-param-mutation, pure-random, pure-timer,
test-nondeterministic, throw-non-error, tsdoc-syntax. Their 20 `config` findings all remain.

On the reviewed findings that remain, `test-no-assertion` has 1 real and 1 false, so it no longer
meets the demotion test; its other 64 findings were never reviewed, so the rule should be sampled
again before its severity changes.

### Real findings that are gone (9)

- **react-hotkeys-hook, `pure-module-state`, `isHotkeyPressed.ts` lines 25, 29, 35, 42 (4): a
  regression.** Each is `currentlyPressedKeys.clear()` inside an event listener that a top-level
  IIFE registers. PR #96 stopped reporting a module-state change inside a top-level statement
  that is already reported as running on import (for react-hook-form's `displayName`), but the
  check (`inImportStatement` in `src/extract/purity.ts`) also covers functions nested in that
  statement, which run later. The IIFE itself is still reported (line 2), so the file is not
  clean, but these four changes are no longer named. The check should stop at a function
  boundary.
- **react-hook-form, `pure-module-state`, `useFormContext.tsx:12` (1): intended.** This is the
  duplicate of the `displayName` assignment (smaller notes above). The other finding on the same
  line remains.
- **neverthrow, `test-expected-from-impl`, `tests/index.test.ts` lines 324, 336, 429 (3):
  narrower attribution.** The original run paired each assertion with two units,
  `Err#_unsafeUnwrapErr` and `Err#map` (or `mapErr`, `asyncMap`); both were judged real. The
  actual side calls `_unsafeUnwrapErr()` on a `Result`, a union of `Ok | Err`, and since PR #96 a
  method call on a union pairs with no unit. The same assertions are still reported under
  `Err#map`, `Err#mapErr` and `Err#asyncMap`.
- **es-toolkit, `doc-returns`, `kebabCase.ts:24` (1): the fix for issue 16.** `kebabCase` has two
  doc comments, the project's (with `@returns`) and the patch's `@guarantee` block; specgate now
  reads both. The same function's `doc-param` finding was judged false for this reason (issue
  16), so the `real` verdict here looks like a review error. It is left as recorded.

### False findings that remain (6)

- neverthrow `doc-param` (`Ok#andThen`, `Err#mapErr`, `Err#orElse`) and `doc-returns`
  (`Ok#isErr`) (4): these methods carry a doc comment of their own, the `@guarantee` block the
  patch added, so the doc on `IResult` is not inherited. Without the patch they would inherit. Like
  deviation 3, the cause is the patch, not the project.
- react-hook-form `test-no-assertion`, `watch.test.tsx:654` (1): Testing Library's `getByText`
  throws on a miss; not among the 17 causes.
- ms `doc-throws`, `index.ts:51` (1, reworded): the false claim (`Error`, issue 17) is gone; the
  finding at that place now names `TypeError` (below).

The other two reworded findings are real ones: neverthrow `Ok#safeUnwrap` and `Err#safeUnwrap`
went from "has no doc comment" to "the doc comment has no summary", because they now inherit
`IResult#safeUnwrap`'s doc, which opens with tags.

### New findings (13, not judged)

| Rule       | New | Where and what                                                                                                                                                          |
| ---------- | --: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc-param  |   8 | neverthrow `src/result.ts`: methods that now inherit `IResult`'s `@param f` while their own parameter is `_f` ("documents @param f, but has no parameter of that name") |
| doc-throws |   5 | `TypeError` not named: ms `parse`, `parseStrict`; ufo `encodeQueryItem`, `stringifyQuery`; hono `secureHeaders`                                                         |

The `TypeError` findings (with ms `ms`, reworded) are new since PR #96. ms's three functions build
their error message with `JSON.stringify`, which throws `TypeError` on a `BigInt` or a cycle; that
this is the source was not checked.

### Issue candidates from the re-run

| #   | Rule              | Cause                                                                                                    | Example                                                                        |
| --- | ----------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 19  | pure-module-state | A change inside a function nested in a top-level statement is suppressed with the statement (regression) | react-hotkeys-hook `packages/react-hotkeys-hook/src/lib/isHotkeyPressed.ts:25` |
| 20  | doc-throws        | New `TypeError` findings, source unconfirmed                                                             | ms `src/index.ts:67`                                                           |

#### Outcome of issue candidate 20

The source is `JSON.stringify`, but not through a table entry. PR #96 taught the doc parser the
JSDoc form `@throws {TypeError}`, and `lib.es5.d.ts` documents `JSON.stringify` with
`@throws {TypeError} If a circular reference or a BigInt value is found.` In projects that set
`tsdoc.jsdoc`, every call to `JSON.stringify` from then on threw `TypeError`, whatever its
argument. Checked against the sources at the pinned commits:

- ms `ms`, `parse`, `parseStrict` (3, line 51 included): false. Each passes a `string` (in `ms`,
  a value narrowed to `never`) to `JSON.stringify`, which cannot throw on a string.
- ufo `encodeQueryItem`, `stringifyQuery` (2): real. `encodeQueryValue` stringifies a
  `QueryValue`, whose `Record<string, any>` member can hold a `BigInt` or a cycle.
- hono `secureHeaders` (1): kept as real. It stringifies `ReportToOptions` objects; their declared
  fields are strings and numbers, but a value of an object type can carry more properties than
  the type names, so the error cannot be ruled out from the types.

The fix puts `JSON.stringify` in the built-in table, which now speaks alone for the calls it
names (the library's `@throws` is no longer read on top of it), and clears the entry when the
value's type has only primitives other than `BigInt` and no replacer function is passed. ms's
three findings go away; ufo's and hono's stay. A project without `tsdoc.jsdoc` now also gets
`TypeError` from `JSON.stringify` on an object, which it did not see before. The counts and
verdicts recorded above are unchanged; the benchmark was not re-run for this.

## Re-run after PR #98

The re-run above used `72944cf`, before PR #97. The 17 projects were checked again with specgate
`0906837` (main after PR #97 and PR #98), with the same clones, patch and configs (protocol,
deviation 5). This measures PR #97 (overload `@throws`, `pure-react-hook`, the `pure-module-state`
regression fix) and PR #98 (`JSON.stringify`'s `TypeError`, inherited `@param` names, Testing
Library queries as assertions). The data is in `data/rerun2/<project>/`. `data/rerun2/compare.json`
comes from `scripts/rerun-compare.mjs rerun2 rerun`. As before, it matches each of the 467 reviewed
findings and carries its original verdict over. Its `sincePrevious` section also matches the
re-run against the first re-run, finding by finding.

| Original verdict | Reviewed | Still reported | Gone |
| ---------------- | -------: | -------------: | ---: |
| real             |      337 |            330 |    7 |
| false            |      110 |              4 |  106 |
| config           |       20 |             20 |    0 |

All findings: 826 in the first re-run, 896 now (2,443 in the original run). The 70 more are 115
`pure-react-hook` findings and 4 `pure-module-state` findings, less 31 `test-no-assertion`, 16
`doc-param` and 2 `doc-throws` findings (3 gone, 1 new). `specgate check` took 0.6–9.9 s per
project (median 1.2 s). These times are not comparable with the first re-run: the machine's load
average was above 100 during this run. Re-running mantine-hooks gave 6.6 s and 7.4 s, against
4.6 s before.

### Expectations

| Expectation                                                                                             | Result                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| react-hotkeys-hook `pure-module-state`: `isHotkeyPressed.ts` lines 25, 29, 35, 42 are back (issue 19)   | Confirmed. All four `currentlyPressedKeys.clear()` findings are reported again with their original message. They match their reviewed findings (`real`) as kept.                                                                                              |
| ms `doc-throws` `TypeError` gone on `ms`, `parse`, `parseStrict`; ufo and hono remain (issue 20)        | Confirmed. The three ms findings are gone, so the reviewed ms finding at line 51 (`false`) is now gone too. ufo `encodeQueryItem` and `stringifyQuery`, and hono `secureHeaders`, are still reported.                                                         |
| neverthrow `doc-param`: the 8 "documents @param …, but has no parameter of that name" findings are gone | Confirmed. All 8 are gone: 6 name `f` and 2 name `config` (`Ok#_unsafeUnwrap`, `Err#_unsafeUnwrapErr`). Their 8 twins, "has no @param for parameter `_f`" (or `_`) on the same methods, are gone with them. 2 of those twins were reviewed as `real` (below). |
| react-hook-form `test-no-assertion`, `watch.test.tsx:654`, is gone                                      | Confirmed. 30 more react-hook-form tests are gone with it, none reviewed. Each of the 31 calls a `getBy*`, `getAllBy*` or `findBy*` query.                                                                                                                    |

### Per rule, against the first re-run

Only the rules that changed are listed. `Gone` and `New` count findings with no match in the
other re-run. The other 18 rules have the same findings in both re-runs.

| Rule              | First re-run | Now | Gone | New |
| ----------------- | -----------: | --: | ---: | --: |
| pure-react-hook   |            0 | 115 |    0 | 115 |
| test-no-assertion |           66 |  35 |   31 |   0 |
| doc-param         |          140 | 124 |   16 |   0 |
| pure-module-state |            6 |  10 |    0 |   4 |
| doc-throws        |           30 |  28 |    3 |   1 |

- **`pure-react-hook` (+115): the new rule from PR #97.** See below.
- **`test-no-assertion` (−31): PR #98's Testing Library queries.** These are all react-hook-form
  tests whose only check is a `getBy*` / `findBy*` query. 1 was reviewed (`false`, line 654). The
  35 that remain are react-hook-form 30 (18 of them in `type.test.tsx`), react-hotkeys-hook 2,
  mantine-hooks 1, express-rate-limit 1 and jotai 1. None of them was reviewed.
- **`doc-param` (−16): PR #98's positional `@param` matching.** All 16 are on 8 neverthrow methods
  (`Ok#orTee`, `Ok#orElse`, `Ok#_unsafeUnwrap`, `Err#andThrough`, `Err#andTee`,
  `Err#asyncAndThen`, `Err#asyncMap`, `Err#_unsafeUnwrapErr`). Each method had two findings, as
  in the first re-run. One said "documents `@param f`, but has no parameter of that name". The
  other said "has no `@param` for parameter `_f`". The `@param f` inherited from `IResult` now
  documents `_f`, the parameter at the same position, so both go away.
- **`pure-module-state` (+4): PR #97's regression fix.** These are react-hotkeys-hook's four
  findings above.
- **`doc-throws` (−3, +1).** The 3 gone are ms's `TypeError` findings (PR #98). The new one is
  jotai `useResetAtom.ts:10`: "useResetAtom can throw `Error`". It comes from PR #97's overload
  change, and it is false (issue candidate 21, below).

### Real findings that are gone (7)

The five from the first re-run are still gone: react-hook-form `useFormContext.tsx:12` (the
duplicate), neverthrow `test-expected-from-impl` lines 324, 336 and 429, and es-toolkit
`kebabCase.ts:24` `doc-returns`. The reasons are unchanged. react-hotkeys-hook's four are back.
Two more are gone:

- **neverthrow, `doc-param`, `Ok#orElse` (line 392, `_f`) and `Err#_unsafeUnwrapErr` (line
  573, `_`) (2): a policy change, as intended.** The original reviewer judged them `real` "even
  counting the interface doc", because `IResult` names the parameter `f` (or `config`) and the
  class names it `_f` (or `_`). PR #98 decided that an inherited `@param` documents the parameter
  at its position, whatever that parameter is called. Under that rule the parameter is
  documented. The verdicts are left as recorded, and they were right under the name rule they
  were judged by.

### False findings that remain (4)

These are the 4 neverthrow findings the guarantee patch causes: `doc-param` on `Ok#andThen`,
`Err#mapErr` and `Err#orElse`, and `doc-returns` on `Ok#isErr`. They stay, as expected.
react-hook-form `watch.test.tsx:654` and ms `index.ts:51` are gone.

### `pure-react-hook`

There are 115 findings in five projects: react-hook-form 65 (`useFieldArray.ts` 19, `useForm.ts`
18, `useController.ts` 13, `useWatch.ts` 13, `useFormContext.tsx` 2), react-hotkeys-hook 26
(`useHotkeys.ts` 10, `HotkeysProvider.tsx` 8, `useRecordHotkeys.ts` 8), mantine-hooks 19
(`use-pagination` 6, `use-counter` 5, `use-disclosure` 4, `use-os` 2, `use-queue` 1,
`use-toggle` 1), ahooks 4 (`useToggle` 2, `useBoolean` 1, `useCounter` 1) and jotai 1
(`useResetAtom.ts`, `useCallback`). These are the five projects issue candidate 18 expected.
zustand allows `react` too, but its three `pure` files call no hook. The rule reports one finding
per call. Most of them are `useCallback`/`React.useCallback` (38), `useRef`/`React.useRef` (27),
`useEffect`/`React.useEffect` (14), `useState`/`React.useState` (14) and `useMemo`/`React.useMemo`
(13).

Six findings do not call a React export by its own name. Five go through a conditional alias,
`typeof window !== 'undefined' ? useLayoutEffect : useEffect`: react-hook-form's
`useIsomorphicLayoutEffect` (3), mantine's `useIsomorphicEffect` and react-hotkeys-hook's
`useSafeLayoutEffect`. The checker resolves the alias to one branch, so the message names only
`useEffect` (or `useLayoutEffect` for mantine). Both branches are hooks, so the claim holds. The
sixth is react-hotkeys-hook's `useHotkeysContext`, a custom hook in another `pure` file that
calls `useContext`.

20 of the 115 findings were drawn with `scripts/sample-rerun.mjs` (seed `0004:pure-react-hook`,
stratified by project as in `sample.mjs`; jotai's one finding was not drawn). Verdicts, with
reasons, are in `data/rerun2/verdicts-pure-react-hook.json`. **All 20 are real.** Each line calls
a hook imported from `react`: `useState`, `useReducer`, `useCallback`, `useEffect` or `useRef`
directly or as `React.*`. Each sits in a function that is itself a hook, so it runs only during a
render. None is `config`. The files are `pure` because of the mechanical `pure.allow: react`, and
the finding is the rule's intended answer to that: list the file in `files.io`.

The rule follows custom hooks only through functions of `pure` files, so it misses hooks reached
through other files. Examples: jotai's `useResetAtom` calls `useSetAtom` (in
`src/react/useSetAtom.ts`, outside the surface), and react-hook-form's `useController` calls
`useFormControlContext` and `useFormState`. These are missed findings, not false ones. The file is
reported anyway through its direct hook calls.

### Issue candidates from this re-run

| #   | Rule       | Cause                                                                                                                                                                                                                                                                                               | Example                                    |
| --- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 21  | doc-throws | A callback passed to a function outside `pure` files (React's `useCallback`) is taken to run at the call. PR #97 now scans an overloaded function's implementation body, so jotai `useSetAtom`'s `throw` inside its `useCallback` setter is counted as thrown by `useSetAtom` and by `useResetAtom` | jotai `src/react/utils/useResetAtom.ts:10` |

`runsAtCall` in `src/extract/exceptions.ts` takes any callee that is outside `pure` files, or has
no body, to run the function it is given (the rest of issue 14). Before PR #97, the call resolved
to a `useSetAtom` overload signature without `@throws`, so nothing was reported. `useCallback`,
`useMemo` and `useEffect` store their callback, or run it later. A list of such package functions
would clear this case.

### Outcome of issue candidate 21

Fixed without a list of package functions. A callee outside `pure` files is still taken to run
the function it is given, unless its declared signature returns that argument as it is: the
parameter's type is one of the signature's own type parameters, and the return type is the same
type parameter. `useCallback<T extends Function>(callback: T, deps): T` matches, so its callback
no longer counts at the call. `useMemo(factory: () => T, deps): T` and `Array#map(fn: (v: T) =>
U): U[]` take a function type, so their callbacks still count. With the fix, jotai's run loses
only the `useResetAtom.ts:10` finding (67 to 66 findings, none new). The verdicts recorded above
are unchanged.

## Re-run after PR #100

The re-run above used `0906837`. The 17 projects were checked again with specgate `095e8a4` (main
after PR #99 and PR #100), with the same clones, patch and configs (protocol, deviation 6). This
measures PR #99 (callers see the `@throws` of every overload of a function outside `pure` files)
and PR #100 (issue candidate 21: a callback that a package signature returns as it is does not run
at the call; `pure-react-hook` follows custom hooks into every `pure`-class file and through
overloads). The data is in `data/rerun3/<project>/`. `data/rerun3/compare.json` comes from
`scripts/rerun-compare.mjs rerun3 rerun2`: it matches each of the 467 reviewed findings and carries
its original verdict over, and its `sincePrevious` section matches the re-run against `rerun2`.

| Original verdict | Reviewed | Still reported | Gone |
| ---------------- | -------: | -------------: | ---: |
| real             |      337 |            330 |    7 |
| false            |      110 |              4 |  106 |
| config           |       20 |             20 |    0 |

The reviewed findings are where they were in `rerun2`: the same 7 real findings are gone and the
same 4 false ones (the guarantee patch's, neverthrow) remain. All findings: 896 in `rerun2`, 912
now (2,443 in the original run). The 16 more are 17 new `pure-react-hook` findings less 1
`doc-throws` finding. `specgate check` took 0.7–10.0 s per project (median 1.4 s); the load average
was 60–70 during the run, so the times are not comparable with the first re-run either.

### Expectations

| Expectation                                                                                                                        | Result                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| jotai `doc-throws`, `useResetAtom.ts:10`, is gone (issue 21)                                                                       | Confirmed. It is the only finding of `rerun2` that `rerun3` does not report. No `doc-throws` finding is new.                                              |
| `pure-react-hook` rises: jotai 1→2, react-hook-form 65→73, react-hotkeys-hook 26→28, mantine-hooks 19→20, ahooks 4→9; none is gone | Confirmed, project by project. All 115 findings of `rerun2` are kept with the same line and message, and the 17 new ones are the rise: 1 + 8 + 2 + 1 + 5. |

### Per rule, against `rerun2`

Only the rules that changed are listed. The other 21 rules with findings have the same findings in
both re-runs, line and message included; no finding moved, was reworded or was reattributed.

| Rule            | `rerun2` | Now | Gone | New |
| --------------- | -------: | --: | ---: | --: |
| pure-react-hook |      115 | 132 |    0 |  17 |
| doc-throws      |       28 |  27 |    1 |   0 |

- **`pure-react-hook` (+17): PR #100's hook reach.** Each new finding is a call to a custom hook
  that the rule now follows (in a `pure`-class file outside the surface, or behind an
  overload). The message says "calls `X`, which calls a React hook". By project:
  react-hook-form 8 (`useFormControlContext` 3, `useResyncOnReconnect` 3, `useWatch` and
  `useFormState` 1 each, in `useController.ts`, `useFieldArray.ts`, `useForm.ts` and
  `useWatch.ts`), ahooks 5 (`useMemoizedFn` 4 in `useCounter`, and `useToggle` in `useBoolean`,
  which is overloaded), react-hotkeys-hook 2 (`useDeepEqualMemo`, `useBoundHotkeysProxy` in
  `useHotkeys.ts`), jotai 1 (`useSetAtom` in `useResetAtom.ts:17`, reached through the
  `react.js` barrel) and mantine-hooks 1 (`useUncontrolled` in `use-pagination.ts`). The two
  missed findings the previous section named, jotai's `useSetAtom` and react-hook-form's
  `useFormControlContext` and `useFormState` in `useController`, are among them.
- **`doc-throws` (−1): PR #100's fix for issue 21.** jotai `useResetAtom.ts:10` is gone. PR #99's
  overload change brought no `doc-throws` finding on these projects.

### Verdicts on the new findings

All 17 new findings were judged with the protocol's oracle, outside its sample, as in the previous
section. Verdicts, with reasons, are in `data/rerun3/verdicts-new.json`. **All 17 are real.** Each
line calls the named custom hook, and that hook calls a hook imported from `react` (`useState`,
`useRef`, `useMemo`, `useCallback` or `useContext`, directly or as `React.*`), or, for jotai's
`useSetAtom`, `useCallback` and jotai's own `useStore`, which calls `useContext`. Each finding sits
in a function that is itself a hook, so it runs only during a render. None is `config` beyond the
mechanical `pure.allow: react` that makes these files `pure` in the first place, as for the rule's
other findings.

With these, `pure-react-hook` has 37 judged findings of 132 (20 sampled from `rerun2`, 17 new),
all real. `doc-throws` has 27 findings: the 24 reviewed in the original sample and the 3 judged in
"Outcome of issue candidate 20" (ufo 2, hono 1), all real.

### Issue candidates from this re-run

None. The re-run has no false finding that the earlier sections did not already list.
