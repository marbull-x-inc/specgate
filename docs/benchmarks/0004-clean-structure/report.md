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

## Threats to validity

- One reviewer per rule group (Claude subagents, briefed with the protocol's oracle); no second
  rating. Verdicts with reasons are in `data/verdicts.json` for checking.
- Q2's react-hook-form and es-toolkit mechanisms (379 of 400) are inferred from patterns and from
  0003's deviations, not observed per mutant; 0003 kept summaries, not full Stryker reports. The
  conclusion that none comes from a section 2 gap does not depend on that: those files have no
  clock, random, I/O, timer or module-state use for a mutant to reach.
- `files.io` and `pure.allow` are mechanical (protocol). Two config verdicts came from that, and
  the react-hook-form classification above.
