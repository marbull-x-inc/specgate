# Benchmark 0004 — Design 0005 rules on public projects

Status: pre-registered. This file is committed before any project is cloned for this benchmark or
any 0.9 rule runs on one. It is not edited after results exist; any change goes to a dated
**Deviations** section at the end, with the reason.

Design: `docs/design/0005-clean-structure-for-mutation.md`, phase 9. Protocol base: benchmarks
0001 (`docs/benchmarks/0001-oss/`) and 0003 (`docs/benchmarks/0003-value-mutants/`). Where this
file says "as in 0003", 0003's rule applies unchanged.

## Questions and decision rules

Phase 9 asks two things, and they are fixed here before the results:

| #   | Question                                                                                                                                        | Decision rule                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Per rule: how many findings, and how many are **real** (the claim the finding makes about the code is true)                                    | A rule whose reviewed findings have more **false** than **real** verdicts is proposed for `warn` (if `fail`) or removal before 1.0. A false verdict that is an extraction bug becomes an issue candidate. |
| Q2  | For `Timeout` and `RuntimeError` Stryker mutants: how many sit in `pure` files that have no finding of a section 2 rule (the design claims zero) | The claim holds when that count is 0. Every such mutant is listed with the reason the rules missed, and each reason that a rule could detect becomes an issue candidate. |

Section 2 rules (design 0005, "Anti-patterns in `pure` files"): `pure-clock`, `pure-locale`,
`pure-random`, `pure-env`, `pure-io-global`, `pure-timer`, `pure-log`, `pure-module-state`,
`pure-hidden-injection`, `throw-non-error`, `pure-param-mutation`, `pure-instance-mutation`,
`call-unresolved`, plus the import rules `pure-imports-io`, `imports-composition`,
`pure-package`, `pure-io-module`.

Also reported, not judged: findings per rule and project, findings per 1,000 lines of scope, and
the wall-clock of `specgate check`.

Counts are reported, not only percentages. No threshold is changed after the results.

## Tools

- specgate from this branch, run from source with Bun (`bun <repo>/src/cli.ts`), at the commit
  that adds this file. Rules and messages are not changed during the benchmark. A crash that
  stops a run may be fixed; each fix is a deviation, and the affected runs are repeated.
- Node 24, macOS, one machine (Apple M3 Max, 16 logical cores, 128 GB), as in 0003.
- Stryker is **not** run again. Q2 uses the Stryker summaries already committed by 0001 and 0003
  (`data/<project>/mutation-summary.json`), made at the same pins with the same guarantee patches
  applied, so their file and line numbers match the sources checked here.

## Projects

The projects of 0001 and 0003 that produced a Stryker report, at their recorded pins:

- 0001: ms (calibration, counted here like the others), scule, ufo, zustand, mantine hooks,
  ahooks, hono middleware
- 0003: es-toolkit, defu, valibot, cron-parser, neverthrow, jotai, react-hook-form,
  react-hotkeys-hook, express-rate-limit, cac

h3 is left out: it has no Stryker report (0003, deviation 2).

Each project is cloned shallow at its pin in a scratch directory outside this repository, its
dependencies are installed with its own package manager and lockfile with lifecycle scripts off
(with the install notes of 0001 and 0003's `projects.md`), and its committed
`patches/<project>-guarantees.patch` is applied. The guarantee patch only adds doc comments; it is
applied so that line numbers match the recorded Stryker runs. The links patch is not applied
(0.9 links tests by call, not by title). A project that cannot be installed or checked stays in
the report with the reason.

## Configuration (fixed per project before any 0.9 run)

Written to `scripts/config/<project>/specgate.config.json`:

- `surface.include`: the scope of 0001 / 0003 (`data/<project>/scope.json` or that benchmark's
  config), `surface.mode: "exported"`.
- `tests.include` and `tests.adapter`: as in 0001 / 0003.
- `files.io`: files of the scope whose **import lines** (found with `grep`, not by reading bodies)
  import `node:fs`, `node:net`, `node:http`, `node:https`, `node:child_process`, `node:dgram`,
  `node:tls`, `node:worker_threads` or their bare names. `files.composition`: none.
- `pure.allow`: every package in the project's `dependencies` and `peerDependencies`, so that
  `pure-package` reports only packages the project does not declare.
- `sideEffects.transactions`, `pbt.require`, `tests.results`, `mutation.report`: not set.
- `tsdoc.jsdoc: true`, `provenance.enabled: false`, `mode: "advisory"`, default severities.

`tsdoc-syntax` findings caused by the guarantee patch's removed tags (`@guarantee`, `@uses`,
`@modifies`, `@entity`, `@invariant`) are dropped before counting; `tsdoc.jsdoc: true` silences
most of them already.

## Runs

Per project:

1. `specgate check` with the config above; wall-clock by `/usr/bin/time -p`. Output:
   `data/<project>/report.json`.
2. Q2: each `Timeout` / `RuntimeError` mutant of the recorded summary is mapped to the file it
   is in, the file's class from `report.json#files`, and whether that file has any section 2
   finding. Script: `scripts/q2.mjs`.

## Oracle (Q1)

Every finding of a rule gets a verdict when the rule has at most 40 findings over all projects;
above that, 40 findings drawn with a fixed seed (`scripts/sample.mjs`, seed `0004`, stratified by
project in proportion to its count). Verdicts go to `data/verdicts.json`:

- **real**: the claim is true of the code. A `pure-clock` finding is real when the line reads the
  clock; a `doc-param` finding is real when the parameter has no `@param`; a `unit-no-test`
  finding is real when no test calls the unit.
- **false**: the claim is untrue (the line does not read the clock, the `@param` is there, a test
  does call the unit), with the reason. A false verdict caused by extraction (the checker
  resolved a call wrongly, a construct is not handled) is marked `extraction`.
- **config**: the claim is true only because of this benchmark's mechanical configuration (for
  example, a file that performs I/O through a package the `files.io` rule above does not catch).
  Reported apart; counted neither as real nor as false.

Real and false are judged against the code as it is, not against whether the project's authors
would accept the finding: the rules state facts about the code, and whether a fact matters is a
severity question that the report discusses separately for each rule.

## Deliverables

`docs/benchmarks/0004-clean-structure/`:

- `protocol.md` (this file), committed first
- `projects.md`: pins, install notes, configs, failures
- `scripts/`: run script, config generator, `q2.mjs`, `sample.mjs`
- `data/<project>/`: `report.json`, `timings.json`, `versions.json`, `q2.json`
- `data/verdicts.json`, `data/summary.json`
- `report.md`: per rule and per project, Q1 and Q2 with counts, issue candidates, the proposed
  severity changes

No third-party source is committed.

## Limits stated in advance

- Seventeen projects written without design 0005 in mind: most findings are expected on code that
  was never meant to pass these rules. Q1 measures whether the rules are right about the code, not
  whether these projects should follow them.
- One reviewer, the author of the rules. Every verdict has a written reason so it can be checked.
- Q2 relies on Stryker runs made months earlier with an older specgate; only their mutants'
  positions and statuses are used.
- `files.io` is chosen by a mechanical rule; a file that performs I/O through a package is
  classified `pure`. Its findings are marked **config**, not false.

## Deviations

### 1. Run script: bun from PATH (2026-12-17, before any result)

`scripts/run.sh` called Bun at `$HOME/.bun/bin/bun`, which does not exist on this machine (Bun
comes from mise), so every first run exited 127 before specgate started. The script now calls
`bun` from `PATH` and stops when no report is written. No result existed before the fix; all runs
were made after it.

### 2. Q2: Stryker paths relative to Stryker's directory (2026-12-17, during Q2)

0003 ran Stryker in `packages/react-hotkeys-hook` and `library` (valibot), so their summaries give
paths relative to those directories. `scripts/q2.mjs` first matched them against root-relative
report paths, which put react-hotkeys-hook's 6 mutants outside the surface. It now prefixes the
directory. After the fix all 586 mutants are found at their recorded positions; the count of
mutants in clean `pure` files did not change (react-hotkeys-hook's 6 are in a file with section 2
findings).

### 3. tsdoc-syntax findings inside the patch's own lines (2026-12-17, during review)

The drop rule in Configuration catches `tsdoc-syntax` findings that name a removed tag. 18 more
(cron-parser 9, es-toolkit 9) come from an `@` inside the text of a `@guarantee` line that the
guarantee patch added (`"@yearly"`, `user@domain.com`). They are not the projects' text. They
were reviewed and given the verdict `config`, so they count toward neither real nor false; the
one remaining `tsdoc-syntax` finding is the project's own.

### 4. Re-run after PR #96 (2026-12-17, after the report)

PR #96 fixed the extraction causes of the false verdicts (issue candidates 1–17). The 17 projects
were checked again with specgate `72944cf`, the same clones, patch and configs, to measure the
effect. The original results are not changed: the re-run writes to `data/rerun/<project>/` (the
run script took an optional output directory for it), and `scripts/rerun-compare.mjs` matches
each reviewed finding to the re-run by rule, file, line, unit, test and message, carrying its
original verdict over. No finding was judged again; new findings are counted, not judged. Results
are in `report.md`, "Re-run after PR #96".

### 5. Re-run after PR #98 (2026-12-17, after the report)

PR #97 (overload `@throws`, the new rule `pure-react-hook`, the `pure-module-state` regression
fix) and PR #98 (`JSON.stringify`'s `TypeError`, inherited `@param` names, Testing Library
queries as assertions) changed the findings again. The 17 projects were checked with specgate
`0906837`, with the same clones, patch and configs. The results go to `data/rerun2/<project>/`.
The original results and the first re-run are not changed. `scripts/rerun-compare.mjs` now takes
the re-run directory and, optionally, an earlier re-run to match against. Its default output
(`data/rerun/compare.json`) is unchanged. Reviewed findings carry their original verdict over,
and none was judged again. The new rule `pure-react-hook` had no findings in the original run,
so 20 of its 115 findings were drawn with `scripts/sample-rerun.mjs`, using the same seed scheme
and stratification as `sample.mjs`. They were judged with the oracle above, and the verdicts went
to `data/rerun2/verdicts-pure-react-hook.json`. Results are in `report.md`, "Re-run after PR #98".

### 6. Re-run after PR #100 (2026-12-17, after the report)

PR #99 (the `@throws` of every overload of a function outside `pure` files) and PR #100 (the fix
for issue candidate 21 and the wider hook reach of `pure-react-hook`) changed the findings again.
The 17 projects were checked with specgate `095e8a4`, with the same clones, patch and configs.
The results go to `data/rerun3/<project>/`, and `data/rerun3/compare.json` comes from
`scripts/rerun-compare.mjs rerun3 rerun2`. The original results and the earlier re-runs are not
changed. Reviewed findings carry their original verdict over, and none was judged again. The 17
findings that are new since `rerun2`, all `pure-react-hook`, were judged in full with the oracle
above, and the verdicts went to `data/rerun3/verdicts-new.json`. `scripts/rule-precision.mjs` now
reads the verdict files of every re-run up to the one it is given, and counts a re-run verdict
when its finding is still reported. Results are in `report.md`, "Re-run after PR #100", and
`rule-review.md`.
