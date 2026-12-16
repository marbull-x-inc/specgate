import { DEFAULT_SEVERITIES, RULE_IDS, type RuleId, type RuleSeverity } from "../config/schema.ts";

/**
 * One line per rule: what a finding of the rule means and the usual way to resolve it. The MCP
 * server (`specgate mcp`, tool `rules`) returns these; the README's rule table says the same at
 * more length. A `Record` over `RuleId`, so a new rule does not compile without its line.
 */
export const RULE_DESCRIPTIONS: Record<RuleId, string> = {
  "tsdoc-syntax":
    "Undefined tags or malformed TSDoc. Put tag names and object literals in backticks or fenced code; `tsdoc.jsdoc: true` accepts JSDoc conventions.",
  "operation-no-guarantee":
    "A public operation has no `@guarantee` / `@throws`. Add guarantees (`specgate scaffold` writes a skeleton) or keep the operation out of the surface.",
  "guarantee-placeholder": "A `TODO` guarantee id is still there. Replace it with a real id such as `ok.stored`.",
  "guarantee-id-invalid": "A guarantee id does not match `ids.pattern`. Rename it.",
  "guarantee-id-duplicate": "A guarantee id repeats within the unit. Give each statement its own id.",
  "guarantee-no-test":
    "No test title names the guarantee key (`Unit#operation.id`). Write the test (`specgate gen` emits a skeleton).",
  "test-orphan":
    "A test names a key that no guarantee has: the guarantee was renamed or removed. Rename the test or restore the guarantee (`@supersedes` hands tests over).",
  "test-todo": "A linked test is still `test.todo`. Fill in arrange and assert.",
  "identifier-unresolved":
    "A code-shaped token in a guarantee is not a parameter, declared port, entity or public operation. Fix the word, declare it, or add it to `resolve.ignore`.",
  "guarantee-changed-test-unchanged":
    "A guarantee statement changed while its linked tests did not (needs a previous report). Update the tests to follow the statement.",
  "impl-changed-spec-unchanged":
    "The implementation changed while its guarantees and tests did not. Check whether the contract still holds and update the statement or the tests.",
  "operation-removed":
    "An operation of the previous report is gone and nothing `@supersedes` it. Add `@supersedes` on the replacement, or accept the removal.",
  "uses-mismatch":
    "Ports called (including through private helpers) differ from `@uses` / `@modifies`. Make the tags list the ports the body really reaches.",
  "env-input-direct":
    "`Date.now`, `new Date`, `Math.random`, `fetch`, … used directly. Take them through a port (a parameter or an injected member). With `pure` set, the `pure-*` rules report these in `pure` files instead.",
  "decision-unspecified":
    "The implementation commits to a value (boundary, constant, output, match, member) that no guarantee names. Name it in a guarantee, or accept the finding with a reason.",
  "guarantee-on-non-unit":
    "A `@guarantee` sits on a declaration that is not a unit (not exported, private, a type, …). Move it to the public operation.",
  "surface-empty":
    "No unit was extracted. Check `surface.include` / `surface.exclude`, `surface.mode` and the tsconfig the config points to.",
  "guarantee-known-violation":
    "A linked test is `test.failing` / `test.fails`: the implementation is known not to keep the guarantee. Fix the implementation, then make the test a normal test.",
  "entry-unmapped":
    "A `package.json#exports` subpath points only to build output. Map it to its source with `surface.entries`.",
  "decision-untested":
    "A value the contract names that no linked test writes as a literal, so no test fails when it changes. Write the value in a test.",
  "test-tautology":
    "A linked test takes its cases from the collection the unit checks membership in, so removing an element cannot fail it. Write the expected values in the test.",
  "decision-collection-truncated":
    "A collection holds more elements than `decisions.collectionLimit`; the rest are not checked. Raise the limit if they matter.",
  "mutant-survived":
    "With `mutation.report`: a mutant no linked test failed on (Survived), or one no test ran (NoCoverage). Add an assertion that fails on the change, or accept it with `@acceptFinding mutant-survived Mutator <reason>`.",
  "mutant-contradicts-guarantee":
    "With `mutation.report`: a mutant survived on a value a guarantee or `@example` names. Pin the value in a test.",
  "unit-not-executed":
    "With `mutation.report`: the unit has linked tests, yet every mutant in it is NoCoverage. The tests stub the unit or call another implementation.",
  "mutation-report-unreadable":
    "`mutation.report` is missing, not JSON, or not a mutation-testing-report-schema report; the mutation rules did not run. Fix the path or rerun the mutation tool.",
  "accept-tag-invalid":
    "An `@acceptFinding` tag names an unknown rule, or gives no value or no reason. Write `@acceptFinding <rule-id> <value> <reason>`.",
  "accept-tag-unused": "An `@acceptFinding` tag no longer matches a finding on its unit. Remove it.",
  "baseline-stale":
    "The default baseline (`.specgate/report.json`) was written on another revision or config, so change-detection findings are one step lower. Pass `--baseline` to compare on purpose.",
  "pure-imports-io":
    "Design 0005, with `pure` set: a `pure` file imports a value from an `io` file. Import only the port type (`import type`) and receive the implementation as a parameter.",
  "imports-composition":
    "Design 0005, with `pure` set: a `pure` or `io` file imports a `composition` file, even only its types. Only composition files wire others together.",
  "pure-package":
    "Design 0005, with `pure` set: a `pure` file imports a value from a package or built-in that `pure.allow` does not list. Allow the package, or move the code to an `io` file.",
  "pure-io-module":
    "Design 0005, with `pure` set: a `pure` file imports a built-in that performs I/O (`node:fs`, `node:net`, `node:http`, `node:child_process`, …). Move the code to an `io` file behind a port.",
  "doc-summary":
    "Design 0005, with `pure` set: a unit in a `pure` file (exported function, public method, `@port` interface) has no doc comment, or one without a summary. Write a summary sentence.",
  "doc-param":
    "Design 0005, with `pure` set: a parameter of a `pure` unit has no `@param`, or a `@param` names no parameter (names compared exactly). Write one `@param` per parameter, named as in the signature.",
  "doc-returns":
    "Design 0005, with `pure` set: a `pure` unit returns something other than `void` / `Promise<void>` and has no `@returns`. Add `@returns`.",
  "doc-returns-variant":
    "Design 0005, with `pure` set: `@returns` does not name in a code span a value of the literal-union or enum result, a discriminant of the discriminated-union result, or `undefined` / `null`. Name each value the message quotes in backticks.",
  "doc-type-property":
    "Design 0005, with `pure` set: a property of an exported interface or object type alias that a `pure` unit takes or returns has no doc comment. Document the property on the type.",
  "port-method-kind":
    "Design 0005, with `pure` set: a `@port` method carries neither `@query` nor `@command`, or both. Mark it `@query` (reads only) or `@command` (changes the state behind the port).",
  "doc-io-file":
    "Design 0005, with `pure` set: an `io` file has no `@packageDocumentation` comment. Add one saying what the file talks to.",
  "pure-clock":
    "Design 0005, with `pure` set: a `pure` file reads the clock (`Date.now`, `new Date()`, `Date()`, `performance.now`, `process.hrtime`, `Temporal.Now`). Take the time from a clock port passed as a parameter.",
  "pure-locale":
    "Design 0005, with `pure` set: a `pure` file depends on the machine's time zone or locale (local `Date` getters and setters, `toLocale*` and `Intl` without a locale or `timeZone`, `localeCompare` without a locale, `new Date(y, m, …)`, date strings without an offset). Use UTC methods and an explicit locale and time zone.",
  "pure-random":
    "Design 0005, with `pure` set: a `pure` file reads a random source (`Math.random`, `crypto.randomUUID`, random exports of `node:crypto`, modules in `pure.random`). Take ids and random values from a port.",
  "pure-env":
    "Design 0005, with `pure` set: a `pure` file reads the process environment (`process.env`, `process.argv`, `process.cwd`, `import.meta.env`, `Bun.env`, `Deno.env`). Pass the values in as parameters.",
  "pure-io-global":
    "Design 0005, with `pure` set: a `pure` file uses an I/O global (`fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `document`, `window`, …). Reach it through a port implemented in an `io` file.",
  "pure-timer":
    "Design 0005, with `pure` set: a `pure` file schedules work (`setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`, `requestAnimationFrame`). Use a scheduler port.",
  "pure-log":
    "Design 0005, with `pure` set: a `pure` file uses `console` or imports a module in `pure.log`. Return the information as a value and log it in an `io` file.",
  "pure-module-state":
    "Design 0005, with `pure` set: a `pure` file has a module-level `let` / `var`, a top-level statement that runs on import, or changes a module-level value. Keep state in parameters and return values.",
  "pure-hidden-injection":
    "Design 0005, with `pure` set: a parameter's default builds a `@port` implementation, or a call in `pure.locators` fetches one. Make the caller pass the implementation.",
  "pure-param-mutation":
    "Design 0005, with `pure` set: a `pure` file changes a value reached from a parameter (assignment, `++`, `delete`, `push` / `set` / …, `Object.assign`). Return a new value instead.",
  "pure-instance-mutation":
    "Design 0005, with `pure` set: a method in a `pure` file changes `this` outside the constructor. Return a new instance or value instead.",
  "pbt-missing":
    "Design 0005: a function or method in a file that `pbt.require` matches is called by no test that runs a property (`fc.assert` or `fc.check`). Add a property-based test for it.",
  "mutation-design-leak":
    "Design 0005, with `pure` set and `mutation.report`: a mutant in a `pure` file ended in Timeout or RuntimeError. Pure code can only kill or keep a mutant, so this points at an unbounded loop, recursion, a timer or I/O the anti-pattern rules did not catch.",
  "side-effect-undeclared":
    "Design 0005, with `pure` set: a unit in a `pure` file reaches a `@command` method of a `@port` on a binding (`orders`, `deps.orders`) that no code span of its `@sideEffect` names, or has no `@sideEffect` at all. Name each changed port in `@sideEffect`.",
  "side-effect-extra":
    "Design 0005, with `pure` set: `@sideEffect` names a binding in a code span on which the unit reaches no `@command` method. Remove it, or mark the port method `@command`.",
  "side-effect-partial":
    "Design 0005, with `pure` set: on some path a `@command` call runs and then an error can leave the unit, so the change stays half done. Run the steps in a transaction listed in `sideEffects.transactions`, do the commands last, or return the failure as a value.",
  "doc-throws":
    "Design 0005, with `pure` set: the `@throws {@link X}` tags of a unit in a `pure` file do not name exactly the error types that can leave it (throws in its body, calls into `pure` functions, `@throws` of ports and other declarations, built-ins, `pure.allow` throws, less what `catch` handles). Add the missing tags, remove the extra ones.",
  "call-unresolved":
    "Design 0005, with `pure` set: a call in a `pure` file goes through `any`, so what it does and throws cannot be checked. Give the callee a type.",
  "throw-non-error":
    "Design 0005, with `pure` set: a `pure` file throws a value whose type is not an `Error`. Throw an `Error` subclass.",
  "unit-no-test":
    "Design 0005, with `pure` set: no test calls a function or method of a `pure` file, directly, through a function of the test file or an `each` table. Write a test that calls it.",
  "test-failed":
    "With `tests.results`: a test linked by call or by title failed, or did not run, in the runner's JUnit XML or Vitest / Jest JSON. Fix the code or the test, and run the suite before `check`.",
  "test-results-unreadable":
    "An input of `tests.results` is missing or not a JUnit XML or Jest / Vitest JSON report, so `test-failed` did not run. Point `tests.results` at the file the runner writes in the same job.",
  "test-expected-from-impl":
    "A test compares a unit's result with a constant or function of the unit's own module, so the expected value moves with the implementation. Write the expected value as a literal in the test.",
  "test-mocks-pure":
    "Design 0005, with `pure` set: a test mocks a `pure` module (`vi.mock`, `jest.mock`, `mock.module`). Call the real code; fake only ports, passed in as parameters.",
  "test-nondeterministic":
    "A test reads the clock, a random source, a timer or the network (`Date.now`, `Math.random`, `setTimeout`, `fetch`, …). Pass fixed values or fake ports instead.",
  "test-no-assertion":
    "A test calls no `expect`, `assert` or `fc.assert`, in its body or in a function of the test file it calls. Assert on the result.",
};

export interface RuleDescription {
  id: RuleId;
  defaultSeverity: RuleSeverity;
  description: string;
}

/** Every rule with its default severity and description, in `RULE_IDS` order. */
export function describeRules(): RuleDescription[] {
  return RULE_IDS.map((id) => ({ id, defaultSeverity: DEFAULT_SEVERITIES[id], description: RULE_DESCRIPTIONS[id] }));
}
