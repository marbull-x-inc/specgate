# Benchmark 0004: per-rule precision and severity review

Design 0005, phase 9, says that rules with more noise than signal are lowered or dropped before
1.0. This page collects, per rule, what benchmark 0004 measured, and proposes a default severity
for each rule. Nothing here changes a rule or a severity. The user decides, and the change, if
any, goes in a separate pull request.

No finding was judged again for this page. The verdicts are the recorded ones: `data/verdicts.json`
(the original sample of 467, seed `0004`), `data/rerun2/verdicts-pure-react-hook.json` (20
findings of the rule added in PR #97) and `data/rerun3/verdicts-new.json` (the 17 findings new in
the re-run after PR #100). Each recorded verdict follows its finding into the latest re-run
(`data/rerun3/`, specgate `095e8a4`): the original sample's through `data/rerun3/compare.json`, the
re-runs' by matching the finding itself. The numbers come from `scripts/rule-precision.mjs`, which
writes `data/rerun3/rule-precision.json`. The page was first written on `rerun2` (specgate
`0906837`); between the two, only the `doc-throws` and `pure-react-hook` rows changed.

## How to read the table

- **Findings**: all findings of the rule in the original run and in `rerun3`.
- **Reviewed**: the findings that have a verdict. That is every finding when the rule had at most
  40, else a stratified sample of 40. `pure-react-hook` had no finding in the original run, so its
  37 come from the re-runs: a stratified sample of 20 of `rerun2`'s 115, and all 17 findings that
  are new in `rerun3`. Together they are not a uniform sample of the 132; since all 37 are real,
  the estimate does not depend on how they are weighted.
  `test-no-assertion`'s 74 are the original 40 and the 34 of `rerun2`'s 35 that were not among
  them (`data/rerun2/verdicts-test-no-assertion.json`).
- **R / F / C**: real, false and config verdicts in that sample.
- **F gone, R gone**: reviewed false and real findings that `rerun3` no longer reports.
- **Judged now**: reviewed real and false findings that `rerun3` still reports. The current
  precision rests on these alone.
- **Prec. orig**: real / (real + false) in the original sample.
- **Prec. now**: real / (real + false) over the "judged now" findings, with a 95% Wilson interval.
  This is an estimate for the rule's findings that also existed in the original run. Findings new
  in a re-run have no recorded verdict (except `pure-react-hook`'s), so they are not in it.
- **Coverage**: judged now / findings now. 100% means every current finding has a verdict, so the
  precision is a count, not an estimate. Precision figures are rounded to two places, so a few
  differ by 0.01 from report.md, which truncated.

## Table

Section is the design section (2: anti-patterns in `pure` files, 3: documented contract, 5: test
completeness, 0: TSDoc). Rules with findings in neither run are listed after the table.

| Rule                    | Sec. | Severity | Findings (orig → now) | Reviewed | R / F / C   | F gone | R gone | Judged now | Prec. orig | Prec. now | 95% interval | Coverage |
| ----------------------- | ---: | -------- | --------------------: | -------: | ----------- | -----: | -----: | ---------: | ---------: | --------: | ------------ | -------: |
| test-no-assertion       |    5 | fail     |            1,595 → 35 |       74 | 35 / 39 / 0 |     39 |      0 |         35 |       0.03 |      1.00 | 0.90–1.00    |     100% |
| test-expected-from-impl |    5 | fail     |               29 → 12 |       29 | 15 / 14 / 0 |     14 |      3 |         12 |       0.52 |      1.00 | 0.76–1.00    |     100% |
| doc-summary             |    3 | fail     |               31 → 18 |       31 | 18 / 13 / 0 |     13 |      0 |         18 |       0.58 |      1.00 | 0.82–1.00    |     100% |
| doc-throws              |    3 | fail     |               38 → 27 |       38 | 24 / 14 / 0 |     14 |      0 |         24 |       0.63 |      1.00 | 0.86–1.00    |      89% |
| pure-io-global          |    2 | fail     |               26 → 18 |       26 | 18 / 8 / 0  |      8 |      0 |         18 |       0.69 |      1.00 | 0.82–1.00    |     100% |
| doc-param               |    3 | fail     |             161 → 124 |       40 | 29 / 11 / 0 |      8 |      2 |         30 |       0.73 |      0.90 | 0.74–0.97    |      24% |
| unit-no-test            |    5 | fail     |               46 → 34 |       40 | 30 / 10 / 0 |     10 |      0 |         30 |       0.75 |      1.00 | 0.89–1.00    |      88% |
| doc-returns             |    3 | fail     |             118 → 114 |       40 | 39 / 1 / 0  |      0 |      1 |         39 |       0.98 |      0.97 | 0.87–1.00    |      34% |
| doc-type-property       |    3 | fail     |             152 → 152 |       40 | 40 / 0 / 0  |      0 |      0 |         40 |       1.00 |      1.00 | 0.91–1.00    |      26% |
| test-nondeterministic   |    5 | fail     |             144 → 144 |       40 | 40 / 0 / 0  |      0 |      0 |         40 |       1.00 |      1.00 | 0.91–1.00    |      28% |
| pure-react-hook         |    2 | fail     |               0 → 132 |       37 | 37 / 0 / 0  |      0 |      0 |         37 |          — |      1.00 | 0.91–1.00    |      28% |
| pure-instance-mutation  |    2 | fail     |               26 → 26 |       26 | 26 / 0 / 0  |      0 |      0 |         26 |       1.00 |      1.00 | 0.87–1.00    |     100% |
| call-unresolved         |    2 | fail     |               12 → 12 |       12 | 12 / 0 / 0  |      0 |      0 |         12 |       1.00 |      1.00 | 0.76–1.00    |     100% |
| pure-module-state       |    2 | fail     |               11 → 10 |       11 | 11 / 0 / 0  |      0 |      1 |         10 |       1.00 |      1.00 | 0.72–1.00    |     100% |
| pure-param-mutation     |    2 | fail     |               10 → 10 |       10 | 10 / 0 / 0  |      0 |      0 |         10 |       1.00 |      1.00 | 0.72–1.00    |     100% |
| pure-env                |    2 | fail     |                 9 → 9 |        9 | 9 / 0 / 0   |      0 |      0 |          9 |       1.00 |      1.00 | 0.70–1.00    |     100% |
| pure-log                |    2 | fail     |                 6 → 6 |        6 | 6 / 0 / 0   |      0 |      0 |          6 |       1.00 |      1.00 | 0.61–1.00    |     100% |
| pure-random             |    2 | fail     |                 2 → 2 |        2 | 2 / 0 / 0   |      0 |      0 |          2 |       1.00 |      1.00 | 0.34–1.00    |     100% |
| pure-timer              |    2 | fail     |                 2 → 2 |        2 | 2 / 0 / 0   |      0 |      0 |          2 |       1.00 |      1.00 | 0.34–1.00    |     100% |
| throw-non-error         |    2 | fail     |                 2 → 2 |        2 | 2 / 0 / 0   |      0 |      0 |          2 |       1.00 |      1.00 | 0.34–1.00    |     100% |
| doc-io-file             |    3 | fail     |                 3 → 3 |        3 | 2 / 0 / 1   |      0 |      0 |          2 |       1.00 |      1.00 | 0.34–1.00    |      67% |
| tsdoc-syntax            |    0 | warn     |               19 → 19 |       19 | 1 / 0 / 18  |      0 |      0 |          1 |       1.00 |      1.00 | 0.21–1.00    |       5% |
| pure-package            |    2 | fail     |                 1 → 1 |        1 | 0 / 0 / 1   |      0 |      0 |          0 |          — |         — | —            |       0% |

Totals: 2,443 findings in the original run, 896 in `rerun2`, 912 in `rerun3`. Of the 110 false
verdicts, 106 are gone. The 4 that remain (`doc-param` 3, `doc-returns` 1, all neverthrow) come from the benchmark's
guarantee patch, not from the project (report.md, "False findings that remain").

`doc-throws` has 3 findings in `rerun3` that were not in the original run, so they are outside
the table's estimate. report.md judged them outside the protocol's sample: ufo `encodeQueryItem`
and `stringifyQuery` and hono `secureHeaders` are real (issue candidate 20). A fourth, jotai
`useResetAtom.ts:10`, was in `rerun2` and was false (issue candidate 21); PR #100 fixed it and
`rerun3` no longer reports it, with no new `doc-throws` finding in its place. With the three,
`doc-throws` is 27 real and 0 false over all 27 current findings.

### Where the confidence is low

- **`test-no-assertion`: the current precision is unknown.** 39 of the 40 reviewed findings were
  false and are gone. Of the 35 that remain, one was reviewed. The 1.00 rests on that one finding.
  The other 34 (react-hook-form 29, react-hotkeys-hook 2, mantine-hooks, express-rate-limit, jotai)
  were never reviewed. Under the protocol, a rule with at most 40 findings is reviewed in full, so
  the 35 could all be judged.

  **Result of judging all 35** (`data/rerun2/verdicts-test-no-assertion.json`): 35 real,
  0 false, 0 config. Precision 1.00 (Wilson 95%: 0.90–1.00), coverage 100%. The demotion test
  (more false than real) is not met. No test asserts through a mechanism specgate misses, so there
  is no new issue candidate. The 35 are 20 type-only tests (react-hook-form `type.test.tsx` 18,
  jotai, express-rate-limit: values typed for `tsc` or calls under `@ts-expect-error`), 14 smoke
  tests that render or call the unit and check nothing, and 1 `test.skip` with an empty body
  (react-hotkeys-hook). As with the one finding reviewed before, the message's "passes whatever the
  code does" overstates the 34 tests that run: a thrown error, or a type error under `tsc`, still
  fails them (the message has since been reworded; see the decisions). No runtime assertion on the
  unit's behaviour exists in any of them.
- **Fewer than 10 judged now**: `pure-env` (9, all one project), `pure-log` (6), `pure-random`,
  `pure-timer`, `throw-non-error`, `doc-io-file` (2 each), `tsdoc-syntax` (1). The lower bound of
  the interval is 0.70 or below. These are counts, not samples (coverage 100% except `doc-io-file`
  and `tsdoc-syntax`), so they say the findings these projects produced are right. They say little
  about how the rule behaves on other code.
- **Few projects**: `test-expected-from-impl` (cron-parser 7, neverthrow 5), `pure-env` (jotai 9),
  `pure-random` (hono), `pure-timer` (react-hotkeys-hook), `throw-non-error` (neverthrow),
  `pure-instance-mutation` (cac 20, cron-parser 6), `unit-no-test` (cac 21 of 34).
- **The sample was drawn from the original run.** For rules whose findings changed a lot
  (`test-no-assertion`, `doc-param`), the reviewed findings that remain are a subsample of a
  sample, but each was drawn at random, so the estimate is not biased; it is only small.

## Rules with no finding

26 rules had no finding on any of the 17 projects, in any run. Their value is unproven by this
benchmark. They fall into three groups:

**Could not fire under the benchmark's configuration.** The protocol does not set
`mutation.report`, `tests.results`, `pbt.require`, `files.composition` or a baseline, and the
projects carry no `@acceptFinding` tags: `mutant-survived`, `unit-not-executed`,
`mutation-report-unreadable`, `mutation-design-leak`, `test-failed`, `test-results-unreadable`,
`pbt-missing`, `imports-composition`, `operation-removed`, `baseline-stale`, `accept-tag-invalid`,
`accept-tag-unused`, `surface-empty`. `pure-io-module` belongs here too: the protocol puts every
file that imports `node:fs`, `node:net` and the like in `files.io`, so no `pure` file can import
one.

**Need tags or config that only specgate users write.** `port-method-kind`,
`side-effect-undeclared`, `side-effect-extra`, `side-effect-partial` act on `@port`, `@query`,
`@command` and `@sideEffect`; `pure-hidden-injection` on port types and `pure.locators`. No
project has these.

**Could have fired, but did not.** `pure-clock`, `pure-locale`, `pure-imports-io`,
`test-mocks-pure`, `test-tautology`, `decision-collection-truncated`, `doc-returns-variant`.
For `doc-returns-variant` the reason was checked in `rerun2`'s reports: every unit whose result
type, as written in the report, has a `| undefined`, `| null` or string-literal member (valibot's
matches, generic action types, left out) (ufo `parseFilename`, scule
`isUppercase`, `pascalCase`, `kebabCase`, cac `Command#hasOption`, zustand `createJSONStorage`,
jotai `atomWithRefresh`, react-hotkeys-hook `useHotkeys`, ahooks `useCounter`) has no `@returns`
at all. Those units get a `doc-returns` finding, whose message lists the values to name, and the
variant check never runs. The others were not checked.

## Rules whose findings were mostly `config`

- **`tsdoc-syntax`** (18 of 19). All 18 are `@` characters inside `@guarantee` lines that the
  benchmark's patch added (protocol, deviation 3). The one finding on the projects' own text is
  real. The rule is already `warn`.
- **`pure-package`** (1 of 1). The protocol puts every declared dependency in `pure.allow`, so this
  rule can report only an undeclared package; cac's one finding is that. The benchmark could not
  measure it.
- `doc-io-file` has 1 config verdict of 3, not a majority.

## Severity proposals

The design's intent decides the bar. Section 2 rules exist to keep `pure` files mutation-testable:
a `pure` function can be called and compared, and its mutants end killed or survived rather than
in `Timeout` or `RuntimeError`. A section 2 rule earns `fail` when its findings are true and each
one names something that gets in the way of that. Sections 3 and 5 are the contract and the test
link the mutation gate stands on; there the bar is that the claim is true and that acting on it
helps the gate.

The protocol's own decision rule (more false than real reviewed verdicts) is met by no rule in
`rerun2` or `rerun3`. `test-no-assertion` met it in the original run. The proposals below that go beyond that
rule say so.

| Rule                     | Proposal                   | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| test-no-assertion        | keep `fail` (decided)      | Decided: keep `fail`, with a softer message (see the decisions below). It met the demotion test on record (1 real, 39 false). The fixes removed the false findings that were sampled, but the 35 that remain are unreviewed (coverage 3%). Raise it back to `fail` once all 35 are judged and real outnumbers false. All 35 have since been judged real (see "Where the confidence is low"), so the basis for lowering it no longer holds. |
| test-nondeterministic    | **lower to `warn`** (done) | Decided and applied: the default is `warn` before 0.9.0. Beyond the protocol's rule: 40 of 40 reads are real, but in 37 of 40 the reviewer noted that the asserted outcome does not depend on the read (34 `new Date()` used as a value, 3 `Math.random()` that only makes values distinct). Such a test is not flaky.                                                                                                                     |
| pure-react-hook          | keep `fail`                | 37 of 37 real, in five projects. It answers issue candidate 18 (366 of Q2's 400 `Timeout` mutants, in react-hook-form's hook files); `useForm.ts`, the largest, is reported.                                                                                                                                                                                                                                                               |
| pure-io-global           | keep `fail`                | 18 of 18 current findings real (count). Feature detection (`typeof window…`) reads the global without I/O; the message overstates that, the finding does not.                                                                                                                                                                                                                                                                              |
| pure-module-state        | keep `fail`                | 10 of 10 real (count). Module state makes a function's result depend on what ran before it.                                                                                                                                                                                                                                                                                                                                                |
| pure-param-mutation      | keep `fail`                | 10 of 10 real. 7 are intended by the project's design (middleware contracts, memo caches) and 3 change a copy the caller made; `@acceptFinding` is the way out.                                                                                                                                                                                                                                                                            |
| pure-instance-mutation   | keep `fail`                | 26 of 26 real; 4 are memo caches or values restored in `finally`, and 3 change an object reached through `this`. Same way out.                                                                                                                                                                                                                                                                                                             |
| call-unresolved          | keep `fail`                | 12 of 12 real. The exception flow and the side-effect sets are exact only on code without it.                                                                                                                                                                                                                                                                                                                                              |
| pure-env                 | keep `fail`                | 9 of 9 real, all `process.env.NODE_ENV` in jotai. See the open question on `NODE_ENV`.                                                                                                                                                                                                                                                                                                                                                     |
| pure-log                 | keep `fail`                | 6 of 6 real. Small count; the detection is syntactic (`console.*`).                                                                                                                                                                                                                                                                                                                                                                        |
| pure-random              | keep `fail`                | 2 of 2 real. Small count; syntactic detection.                                                                                                                                                                                                                                                                                                                                                                                             |
| pure-timer               | keep `fail`                | 2 of 2 real. Small count; timers are a direct `Timeout` cause.                                                                                                                                                                                                                                                                                                                                                                             |
| throw-non-error          | keep `fail`                | 2 of 2 real. Small count; the check is on the thrown type.                                                                                                                                                                                                                                                                                                                                                                                 |
| pure-package             | keep `fail`                | Not measured: the benchmark allowed every declared dependency. It is what makes a `pure` file's imports decidable (design section 1).                                                                                                                                                                                                                                                                                                      |
| test-expected-from-impl  | keep `fail`                | 12 of 12 current findings real (count). Reviewers called them idiomatic (error-message constants in `toThrow`, Result factories), but a mutant of such a constant changes both sides of the assertion and survives, which is what the rule is for. Two projects only.                                                                                                                                                                      |
| unit-no-test             | keep `fail`                | 30 of 30 current reviewed findings real. For 27 of the 30, the reviewer noted that the unit runs through another unit, a callback or a subprocess, but no test calls it, so the mutation gate has no test to link their mutants to. See the open question on internal helpers.                                                                                                                                                             |
| doc-throws               | keep `fail`                | 24 of 24 in the estimate, 27 of 27 over all current findings. Its false findings came back twice after fixes (issue candidates 20 and 21), so it should be re-measured after the fix for 21. That re-measure is `rerun3`: the false finding is gone and none came in.                                                                                                                                                                      |
| doc-param                | keep `fail`                | 0.90 (27 of 30); the 3 false findings come from the guarantee patch. Without the patch, 27 of 27.                                                                                                                                                                                                                                                                                                                                          |
| doc-returns              | keep `fail`                | 0.97 (38 of 39); the 1 false finding comes from the guarantee patch.                                                                                                                                                                                                                                                                                                                                                                       |
| doc-summary              | keep `fail`                | 18 of 18 real (count).                                                                                                                                                                                                                                                                                                                                                                                                                     |
| doc-type-property        | keep `fail`                | 40 of 40 real.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| doc-io-file              | keep `fail`                | 2 real, 1 config. Small count.                                                                                                                                                                                                                                                                                                                                                                                                             |
| tsdoc-syntax             | keep `warn`                | Mostly config (the patch); 1 real finding on the projects' text.                                                                                                                                                                                                                                                                                                                                                                           |
| 26 rules with no finding | keep, value unproven       | No finding is no noise, so the phase 9 test does not apply. Their precision is untested; see the open questions.                                                                                                                                                                                                                                                                                                                           |

No rule is proposed for removal: none has more false than real findings now, and the rules with no
finding were mostly unable to fire under this benchmark's configuration.

## Open questions for the user

1. **`test-no-assertion`.** Lower it to `warn` for 0.9 now, or review its 35 current findings first
   (all of them, as the protocol does for rules with at most 40) and decide on that?
2. **`test-nondeterministic`.** Lowering it goes beyond the pre-registered decision rule, which
   judged only whether the read happens. Alternatives: keep `fail` and narrow the rule to reads
   whose value reaches an assertion (harder to check), or exempt `new Date()` passed straight to
   the unit under test.
3. **`pure-env` and `NODE_ENV`.** All 9 findings are `process.env.NODE_ENV` dev checks, which
   bundlers replace at build time. Exempt `NODE_ENV`, give it its own lower severity, or keep it
   (under test it has one value, so mutants in the other branch are likely never run)?
4. **`unit-no-test` and internal helpers.** 27 of its 30 real findings are exported helpers
   reached only through another unit. Keep requiring a direct call, or let a unit pass when a
   linked test reaches it through other `pure` units?
5. **Rules with no finding.** `pure-clock`, `pure-locale`, `pure-imports-io`, `test-mocks-pure` and
   `test-tautology` could have fired on these projects and did not. Before 1.0, measure them on a
   project that is expected to trigger them, or keep them on the strength of their unit tests
   alone? The side-effect, port and mutation rules need a project written for specgate (for
   example `examples/shop`).
6. **`doc-throws`.** Re-run the benchmark after the fix for issue candidate 21, before deciding
   anything on this rule? Each extraction change so far has brought new findings with it. (Done in
   `rerun3`: the fix removed jotai's false finding and brought no new `doc-throws` finding; 27 of
   27 current findings are real.)
7. **0.9.0 release.** Apply the severity changes the user accepts before tagging 0.9.0, or ship
   0.9.0 with the current defaults and change them in 0.9.x?

### Decisions

The user decided the questions above as follows.

1. **`test-no-assertion`: keep `fail`.** All 35 current findings were judged real. The message
   no longer says the test "passes whatever the code does", which overstated it (a throw or a
   `tsc` error still fails the test). It now says the test checks no result of the unit, so a
   changed result would not fail it.
2. **`test-nondeterministic`: lower to `warn`.** The default in `DEFAULT_SEVERITIES` is now
   `warn`. All 40 reviewed reads are real, but in 37 the assertion does not depend on the value
   read. README, `docs/config.md` and design 0005 give this reason.
3. **`pure-env`: keep `fail`, `NODE_ENV` included.** No code change.
4. **`unit-no-test`: keep requiring a direct call from a test.** No code change.
5. **Rules with no finding: measure them before 1.0.** Done in
   [zero-finding-rules.md](zero-finding-rules.md): all 26 fire on a realistic positive case and
   stay silent on its near miss. The four bugs it found (issue candidates 22–25) are fixed.
6. **`doc-throws`: keep `fail`.** `rerun3` re-measured it after the fix for issue candidate 21.
   No code change.
7. **Timing: the severity changes go in before 0.9.0.** The version is not bumped here.

The migration note was decided at the same time: only 0.7.0 was tagged and published, so
`docs/migration-0.9.md` is now "Migrating from 0.7 to 0.9", says that 0.8 was not released,
describes the design 0005 rules as new, and lists only rules that 0.7.0 had as removed
(`mutant-contradicts-guarantee`, which no release contained, is gone from that table).
