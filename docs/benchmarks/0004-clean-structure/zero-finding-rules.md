# Benchmark 0004: the rules that never fired

Benchmark 0004 found no finding for 26 rules on its 17 projects (`rule-review.md`, "Rules with
no finding"). Open question 5 asks for evidence, before 1.0, that each of them fires on realistic
code and stays silent on code that only looks like a violation. This page measures that outside
the unit tests:

1. `examples/shop`, which was written for specgate;
2. a test project written for this page, `zero-finding/`, with one positive case and one near
   miss per rule;
3. two public projects likely to trigger the rules that could have fired in the benchmark.

specgate commit `095e8a4` (main, after PR #100). Date: 2026-12-17.

## Summary

| Group (as in `rule-review.md`)      | Rules | Fire on the positive case | Silent on the near miss | Broken |
| ----------------------------------- | ----: | ------------------------: | ----------------------: | -----: |
| Could not fire under the config     |    14 |                        14 |                      14 |      0 |
| Need tags only specgate users write |     5 |                         5 |                       5 |      0 |
| Could have fired, but did not       |     7 |                         7 |                       7 |      0 |

Every rule fired on its positive case, and no rule fired on its near miss. All 35 findings of the
26 rules in the main run of the test project, and the 4 the other runs add, are real against the
intent of their case. On the
public projects, `pure-clock` (5 of 5 real), `pure-locale` (111 of 114 real) and
`doc-returns-variant` (2 of 2 real) fired. The 3 false `pure-locale` findings are issue
candidate 24.

The measurement found four issue candidates (22–25, below). Two touch these rules: 22 silences
`operation-removed` and `baseline-stale` when `--out` is used, and 24 is the false
`pure-locale`. The other two are in rules outside the 26 (`call-unresolved`) or in the
accept-tag workflow.

What this does not show: the positive cases are written by the person measuring, after reading
the rules. They show that each rule works on code shaped like real code, not how often the rule
finds something in code written without specgate in mind. For 4 of the 7 "could have fired"
rules no public project was found that triggers them (see "Not measured").

## 1. `examples/shop`

`bun src/cli.ts check --cwd examples/shop` gives 8 findings. Two of the 26 rules are among them:

| Rule                     | Finding                                                                         | Verdict |
| ------------------------ | ------------------------------------------------------------------------------- | ------- |
| `pure-clock`             | `CancelOrderUseCase#cancelOrder`: `new Date()` (`cancel-order.ts:19`)           | real    |
| `side-effect-undeclared` | `cancelOrder` changes `"orders"` through a `@command`, no `@sideEffect` (`:13`) | real    |
| `side-effect-undeclared` | `cancelOrder` changes `"tx"` through a `@command`, no `@sideEffect` (`:13`)     | real    |

All three are planted: the file says it is left undocumented on purpose. They show the rules
work, not that they find anything unplanted. The shop has no mutation report, test results,
baseline, `pbt.require` or `@acceptFinding` tag, so the other rules cannot fire there.

## 2. The test project `zero-finding/`

A small invoicing service in the shape design 0005 asks for:

- `pure`: `src/domain/*` (invoice reducer, formatters, currency and e-mail lists, tax, rounding)
  and `src/application/*` (use cases over ports);
- `io`: `src/infra/*` (a system clock, an HTTP rates client);
- `composition`: `src/main.ts`;
- ports with `@port`, `@query` and `@command` in `src/ports/*`;
- Vitest tests in `tests/` (they are read, not run: specgate runs no test);
- a Stryker `mutation.json` and a Vitest JSON report in `reports/`, written by
  `gen-reports.mjs` from the current sources (each mutant is placed on the line of a quoted code
  fragment, so the reports follow edits).

`zero-finding/run.sh [out-dir]` runs every check and writes `zero-finding/findings.tsv` (all
findings of every run, 213 rows). The runs:

| Run            | Config                                      | Purpose                                                      |
| -------------- | ------------------------------------------- | ------------------------------------------------------------ |
| `before`       | `variants/before.config.json`               | Baseline: the previous revision, with `before/pricing-v1.ts` |
| `main`         | `specgate.config.json`, `--baseline before` | Everything else                                              |
| `unreadable`   | `variants/unreadable.config.json`           | A truncated `mutation.json` and an empty JUnit file          |
| `surface-typo` | `variants/surface-typo.config.json`         | `surface.include` misspelt (`source/**`)                     |
| `stale`        | main config, `output.dir` set               | Default baseline written under another config                |
| `fresh`        | the same, run again                         | Default baseline written under the same config and revision  |

`surface.mode` is `exported` in every config. With the default (`referenced`), units that only
tests import are not on the surface, and most cases gave nothing on the first attempt (a config
mistake, not a bug).

### Results per rule

"Fired" and "silent" are for the main run unless the row names another. Lines are in
`zero-finding/`.

#### Could not fire under the benchmark config (14)

| Rule                         | Positive case (pattern)                                                                                            |  Fired  | Near miss                                                                                                            | Silent | Verdicts |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | :-----: | -------------------------------------------------------------------------------------------------------------------- | :----: | -------- |
| `mutant-survived`            | `StringLiteral` mutant on `"open"` in `invoiceStatus` (`invoice.ts:78`) survives: the test checks only `"overdue"` |   yes   | `Killed` mutants in `markPaid`, `invoiceStatus`; `NoCoverage` mutant in `formatDueDateUtc`, which has no linked test |  yes   | 1/1 real |
| `unit-not-executed`          | `computeTax` (`tax.ts:7`): its one test calls a `vi.mock` stub, so both mutants are `NoCoverage`                   |   yes   | `formatDueDateUtc`: all mutants `NoCoverage`, but no linked test                                                     |  yes   | 1/1 real |
| `mutation-report-unreadable` | `unreadable` run: `mutation.json` cut in half, as an interrupted CI upload leaves it                               |   yes   | `main` run: a well-formed report                                                                                     |  yes   | 1/1 real |
| `mutation-design-leak`       | `RuntimeError` mutant in `markViewed` (`issue-invoice.ts:97`), a floating `this.audit.append(...)` promise         |   yes   | `RuntimeError` in `src/infra/http-rates.ts` (io); `Timeout` in `roundUpTo` (pure)                                    |  yes   | 1/1 real |
| `test-failed`                | Vitest JSON: `invoice shows the status` failed; `format sorts customers` is `it.skip` (`pending`)                  | yes (2) | the other 11 tests `passed`                                                                                          |  yes   | 2/2 real |
| `test-results-unreadable`    | `unreadable` run: a zero-byte JUnit file, as a crashed runner leaves it                                            |   yes   | `main` run: a valid Vitest JSON                                                                                      |  yes   | 1/1 real |
| `pbt-missing`                | `roundUpTo` (`rounding.ts:22`) in `pbt.require`, tested by examples only                                           |   yes   | `roundHalfEven`, tested with `fc.assert(fc.property(...))`                                                           |  yes   | 1/1 real |
| `imports-composition`        | `src/domain/branding.ts` imports `APP_NAME` from the entry point `src/main.ts`                                     |   yes   | `src/main.ts` imports pure and io files                                                                              |  yes   | 1/1 real |
| `operation-removed`          | `roundTotal` is in the baseline and gone (`before/pricing-v1.ts:17`)                                               |   yes   | `applyDiscount` is gone too, but `applyCoupon` has `@supersedes applyDiscount`                                       |  yes   | 1/1 real |
| `baseline-stale`             | `stale` run: the default baseline was written under another config (`before`)                                      |   yes   | `fresh` run: same config and revision; `main` run: `--baseline` given on purpose                                     |  yes   | 1/1 real |
| `accept-tag-invalid`         | `draftInvoice`: `@acceptFinding pure-clok ...` (misspelt rule) and a tag with no reason (`invoice.ts:122–123`)     | yes (2) | `debugStamp`: a valid tag                                                                                            |  yes   | 2/2 real |
| `accept-tag-unused`          | `markPaid`: a tag for a `Date.now()` the code no longer calls (`invoice.ts:53`)                                    |   yes   | `debugStamp`: the tag matches; the `pure-clock` finding becomes `info`                                               |  yes   | 1/1 real |
| `surface-empty`              | `surface-typo` run: `source/**/*.ts` for `src/**/*.ts`                                                             |   yes   | every other run                                                                                                      |  yes   | 1/1 real |
| `pure-io-module`             | `src/domain/tax-table.ts` imports `readFileSync` from `node:fs` to load a rate table                               |   yes   | `import type { PathLike } from "node:fs"` in the same file; `node:fs` in an io file                                  |  yes   | 1/1 real |

Notes:

- `baseline-stale` fired only after the runs set `output.dir`. With `--out`, the default
  baseline is still read from `output.dir`, so the first attempt compared against nothing (issue
  candidate 22). In the `stale` run, `operation-removed` came out one step lower (`warn`), as the
  rule says.
- `unit-not-executed` and `test-mocks-pure` fire together on `computeTax`: the same `vi.mock` is
  the cause of both. That is the case `unit-not-executed` was written for.
- `test-failed`: tests that are not in the results file (`currency`, `email`, `rounding`,
  `issue-invoice`) give no finding. A results file that covers part of the suite therefore
  checks only that part; that is by design, but nothing reports the gap.

#### Need tags only specgate users write (5)

| Rule                     | Positive case (pattern)                                                                                                                                          |  Fired  | Near miss                                                                           | Silent | Verdicts |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-----: | ----------------------------------------------------------------------------------- | :----: | -------- |
| `port-method-kind`       | `InvoiceRepository#nextNumber` has neither `@query` nor `@command`; `#archive` has both (`invoice-repository.ts:26, 34`)                                         | yes (2) | `findById` (`@query`), `save` (`@command`)                                          |  yes   | 2/2 real |
| `side-effect-undeclared` | `reissue` saves through `invoices` with no `@sideEffect` (`issue-invoice.ts:38`)                                                                                 | yes (2) | `issue`, `remind`, `markViewed`: every binding named in a code span                 |  yes   | 2/2 real |
| `side-effect-extra`      | `void` declares `audit` but only calls `audit.list`, a `@query` (`:47`)                                                                                          |   yes   | `issue`: both declared bindings reached                                             |  yes   | 1/1 real |
| `side-effect-partial`    | `send`: `invoices.save`, then `throw new InvoiceDeliveryError` when the mail is refused, outside a transaction (`:71`)                                           |   yes   | `sendInTransaction`: the same inside `tx.run`, listed in `sideEffects.transactions` |  yes   | 1/1 real |
| `pure-hidden-injection`  | `clock: Clock = new SystemClock()` as a constructor default (`:22`); `container.get<Mailer>("Mailer")` with `pure.locators: ["container.get"]` (`locator.ts:15`) | yes (2) | `ReminderUseCase` takes every port; `cache.get(locale)` on a `Map`                  |  yes   | 2/2 real |

Notes:

- The second `side-effect-undeclared` is `sendReceipt` (`locator.ts:4`), whose `@sideEffect`
  says "through the resolved mailer" without a code span. Real under the rule (bindings are
  matched only in code spans), and the binding was found through a local resolved from the
  container.
- The constructor default `new SystemClock()` gives three findings on one line:
  `pure-hidden-injection` and `pure-imports-io` (both real, the value import is needed for the
  default) and `call-unresolved` (false, issue candidate 23).

#### Could have fired, but did not (7)

| Rule                            | Positive case (pattern)                                                                                                                                                                   |  Fired  | Near miss                                                                                                   | Silent | Verdicts |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-----: | ----------------------------------------------------------------------------------------------------------- | :----: | -------- |
| `pure-clock`                    | `createdAt: Date.now()` in a Redux-style reducer (`invoice.ts:41`); `new Date().getTime()` in `draftInvoice` (`:126`)                                                                     | yes (3) | `markPaid(invoice, paidAt)`; `new Date(invoice.dueAt)` in `isOverdue`; `new Date()` in the io `SystemClock` |  yes   | 3/3 real |
| `pure-locale`                   | `amount.toLocaleString()`, `new Intl.NumberFormat(undefined, …)`, `Intl.DateTimeFormat("en-US", { dateStyle })` with no `timeZone`, `date.getMonth()`, `a.localeCompare(b)` (`format.ts`) | yes (5) | the same five with a locale, `timeZone: "UTC"`, `getUTCMonth()`, `localeCompare(b, "en")`                   |  yes   | 5/5 real |
| `pure-imports-io`               | `import { fetchRate } from "../infra/http-rates.ts"` in `exchange.ts:1`                                                                                                                   | yes (2) | `import type { RateSource }` from the same io file                                                          |  yes   | 2/2 real |
| `test-mocks-pure`               | `vi.mock("../src/domain/tax.ts")` (`billing.test.ts:6`)                                                                                                                                   |   yes   | `vi.mock("../src/infra/http-rates.ts")`, an io file                                                         |  yes   | 1/1 real |
| `test-tautology`                | `it.each(SUPPORTED_CURRENCIES)` for `isSupportedCurrency`, which checks `SUPPORTED_CURRENCIES.includes` (`currency.test.ts:6`)                                                            |   yes   | `it.each(["JPY", "KRW", "VND"])` for `isZeroDecimal`, which checks `ZERO_DECIMAL_CURRENCIES`                |  yes   | 1/1 real |
| `decision-collection-truncated` | `DISPOSABLE_DOMAINS`, 60 domains in the style of the `disposable-email-domains` list, with `decisions.collectionLimit: 50`                                                                |   yes   | `ROLE_LOCAL_PARTS`, 5 elements                                                                              |  yes   | 1/1 real |
| `doc-returns-variant`           | `invoiceStatus` returns `"paid" \| "overdue" \| "open"`, `@returns` names two (`:78`); `daysLeft` returns `number \| null`, `@returns` omits `null` (`:101`)                              | yes (2) | `findLine` and `invoiceReducer` name `undefined`; `isOverdue` names `true`                                  |  yes   | 2/2 real |

Notes:

- `pure-clock` also fired on `debugStamp` (`invoice.ts:114`); its valid `@acceptFinding` made it
  `info`, which is the near miss of the accept-tag rules.
- The second `pure-imports-io` is the `SystemClock` import of the constructor-default case.
- `decision-collection-truncated` needs a collection larger than `decisions.collectionLimit`
  (500 by default). The test project lowers the limit to 50; a real list of that kind (the
  `disposable-email-domains` package lists thousands) would pass 500 on its own.

### Other findings of the main run

Outside the 26 rules: 17 `unit-no-test` (cases written without tests, real), one `doc-throws`
(`loadReducedRates` can throw `SyntaxError` from `JSON.parse`, real) and one `call-unresolved`
(false, issue candidate 23).

## 3. Public projects

Shallow clones, configured as the benchmark protocol does (`surface.mode: exported`,
`tsdoc.jsdoc: true`, `files.io` and `files.composition` empty). Configs in `zero-finding/oss/`,
findings of the 7 rules in `zero-finding/oss/findings.tsv`.

| Project             | Commit    | Why chosen                                  | Units | Tests |
| ------------------- | --------- | ------------------------------------------- | ----: | ----: |
| `hustcc/timeago.js` | `d725bc4` | relative time from "now"                    |    12 |   169 |
| `formkit/tempo`     | `e80e7f2` | date library built on `Intl` and local time |    87 |   469 |

| Rule                  | Project | Findings | Real | False | Notes                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------- | -------: | ---: | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pure-clock`          | timeago |        1 |    1 |     0 | `diffSec`: `relativeDate ? toDate(relativeDate) : new Date()` (`src/utils/date.ts:114`)                                                                                                                                                                                                                                                                                |
| `pure-clock`          | tempo   |        4 |    4 |     0 | `new Date()` as the default "now" in `date`, `fourDigitYear`, `parse`, `range`                                                                                                                                                                                                                                                                                         |
| `pure-locale`         | tempo   |      114 |  111 |     3 | 108 local `Date` getters and setters, 1 `new Date(year, 0, day)`, 2 `Intl.DateTimeFormat()` that read the device zone or locale (`deviceTZ`, `deviceLocale`): real. 3 `new Intl.DateTimeFormat(locale, options)` whose options carry `timeZone: "UTC"` from a variable or a `reduce` seed (`common.ts:273`, `parts.ts:126`, `parts.ts:249`): false, issue candidate 24 |
| `doc-returns-variant` | tempo   |        2 |    2 |     0 | `getOffsetFormat`: `@returns ... ("Z" or "ZZ")` names the values in double quotes, not code spans. Real under the rule's contract                                                                                                                                                                                                                                      |

The 108 getter and setter findings were judged by kind, not one by one: each is a local-time
method (`getMonth`, `setDate`, `getTimezoneOffset`, …) on a value the checker types as `Date`,
whose result depends on the machine's time zone by the ECMAScript specification. tempo's own test
script sets `TZ="America/New_York"`, which confirms the dependency. Whether a date library whose
contract is local time should get these findings in `pure` files is a configuration question
(list such files in `files.io`, or accept them), not a precision one.

timeago.js gave no `pure-locale` finding: it formats with its own locale tables, not `Intl`.

### Not measured on public code

- `test-mocks-pure`: neither project calls `vi.mock` or `jest.mock`. No project that mocks a
  local pure module was looked for further.
- `pure-imports-io`: the protocol leaves `files.io` empty unless a file imports an I/O built-in,
  so on these projects no file is `io` and the rule cannot fire.
- `test-tautology`, `decision-collection-truncated`: neither project tests membership in an
  exported constant list, or has a list over 500 elements.

These four were measured only on the test project.

## Issue candidates

Numbered after the benchmark's 21. None was fixed in the measurement itself (`src/` was untouched);
all four were fixed afterwards, in the same pull request that added this page. The "Where"
column gives the code as it was measured.

| #   | Rule / area       | Problem                                                                                                                                                                                                                                                                                                             | Where                                                                                  |
| --- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 22  | `check --out`     | `--out` changes where the report is written but not where the default baseline is read (`<output.dir>/report.json`). A project that always runs `check --out <dir>` never compares with its previous run: `operation-removed`, `baseline-stale` and the completeness gate stay silent, with no message.             | `src/cli.ts:124` writes to `values.out`; `src/analyze.ts:53` reads `config.output.dir` |
| 23  | `call-unresolved` | `new C()` for a class without an explicit constructor is reported as a call "through `any`". The checker resolves the call to the implicit constructor, whose signature has no `declaration`. False on every such `new` in a `pure` file.                                                                           | `src/extract/program.ts:344` (`getResolvedSignature(call)?.declaration !== undefined`) |
| 24  | `pure-locale`     | The `timeZone` check sees only an object literal written in the call. Options passed through a variable, a spread or a `reduce` seed are reported as missing `timeZone`, though they set it. 3 false on tempo.                                                                                                      | `src/extract/purity.ts:200` (`hasTimeZoneOption`)                                      |
| 25  | `@acceptFinding`  | Ambient-path findings quote the path without the call (`"Date.now"`), while `new Date()` is quoted with it. A tag copied from the code, `@acceptFinding pure-clock "Date.now()" …`, matches nothing: the finding stays and the tag becomes `accept-tag-unused`. Low severity: the message shows the expected quote. | `src/extract/purity.ts:326` (`report(hit[1], node, path …)`)                           |

### Minimal repros

**22**: a file with `one()` and `two()`; run `check --out build/sg`; delete `two()`; run
`check --out build/sg` again. The second report has no `operation-removed`. The same two runs
without `--out` (so `.specgate/`) report `operation-removed` for `two`.

**23**:

```ts
export class Plain {
  value(): number {
    return 1;
  }
}
export class Explicit {
  constructor() {}
  value(): number {
    return 2;
  }
}
/** Builds both. @returns The sum. */
export function both(): number {
  return new Plain().value() + new Explicit().value();
}
```

`call-unresolved` on `both`: `"Plain" calls through any`. Nothing for `Explicit`.

**24**:

```ts
const UTC: Intl.DateTimeFormatOptions = { timeZone: "UTC", dateStyle: "medium" };
export function viaVariable(d: Date): string {
  return new Intl.DateTimeFormat("en-US", UTC).format(d);
}
export function viaSpread(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { ...UTC }).format(d);
}
export function inline(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "medium" }).format(d);
}
```

`pure-locale` on `viaVariable` and `viaSpread`, "needs an explicit locale and timeZone". Nothing
on `inline`.

**25**: `zero-finding/src/domain/invoice.ts`, `markPaid` and `debugStamp`. With the tag target
`"Date.now()"` the tag is unused; with `"Date.now"` it accepts the finding.

## Reproducing

```bash
docs/benchmarks/0004-clean-structure/zero-finding/run.sh
```

It needs `bun`, `node` and `jq`, takes about a minute, and rewrites `zero-finding/findings.tsv`
and the reports in `zero-finding/reports/`. For the public projects: clone them at the commits
above, then `bun src/cli.ts check --cwd <clone> --config zero-finding/oss/<project>.config.json
--out <dir> --no-provenance`.
