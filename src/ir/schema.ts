/**
 * Intermediate representation (IR) of one consistency-gate run.
 *
 * @remarks
 * The IR is the product. Consumers (dashboards, spec indexes, other tools) read only this
 * document and never the TypeScript sources, so every field here is language-neutral:
 * nothing refers to TypeScript node kinds, tracker IDs or a particular test runner.
 * Extractors for other languages are expected to emit the same shape.
 *
 * The normative JSON Schema lives in `schema/ir.schema.json`; it is generated from
 * `scripts/ir-schema.zod.ts` (a development-only Zod mirror of these types) and a test keeps
 * the three in step. At runtime only the structural guard {@link isReport} is needed, so the
 * published package carries no schema library.
 */
export type Severity = "fail" | "warn" | "info";

export interface ProvenanceCommit {
  commit: string;
  /** ISO 8601 author date */
  date: string;
  /** Pull request identifier parsed from the commit subject, opaque to the tool */
  pr?: string;
}

export interface Provenance {
  introduced?: ProvenanceCommit;
  lastChanged?: ProvenanceCommit;
}

export interface Param {
  name: string;
  type: string;
  optional: boolean;
  doc?: string;
}

export interface PortCall {
  port: string;
  member: string;
  count: number;
}

/** An exported function, a public method of an exported class, or an interface marked `@port`. */
export type UnitKind = "function" | "method" | "port";

/**
 * Kind of a value the implementation commits to: a `boundary` it compares against, a
 * `constant` it computes with, an `output` string it returns, a value it `match`es input to,
 * a `member` of a module-level collection it tests membership in.
 */
export type DecisionKind = "boundary" | "constant" | "output" | "match" | "member";

/**
 * How a unit tests membership in a collection: equality (`includes`, `has`, `in`), or whether
 * the input starts with, ends with or contains an element (`some((p) => v.startsWith(p))`).
 */
export type MemberProbe = "exact" | "prefix" | "suffix" | "contains";

export interface Decision {
  kind: DecisionKind;
  /** Source text of the expression or declaration, on one line, shortened */
  expression: string;
  line: number;
  /** The committed values, as text (numbers in JavaScript's `String(n)` form) */
  values: string[];
  /** Names of the constants involved, if any */
  names: string[];
  /**
   * `member` decisions: the collection constant the element is declared in, its module
   * (relative to root) and the lines of its declaration
   */
  collection?: { name: string; file: string; line: number; endLine: number };
  /** `member` decisions: how the unit compares its input with the element */
  probe?: MemberProbe;
  /**
   * The constant key the value is read with, so a test writing `"?popup=1"` uses the value `1`:
   * for `match`, `params.get("popup")`, `obj["popup"]` or `obj.popup`; for `member`, the string
   * literal passed with the collection to a call (`useQueryEnum("view", VIEWS, …)`)
   */
  key?: string;
  /** `boundary` and `constant` decisions: the value is compared with a `.length` or `.size` */
  length?: boolean;
}

export interface Unit {
  /** Target#operation for methods, operation for functions, interface name for ports */
  id: string;
  kind: UnitKind;
  target?: string;
  operation: string;
  /** Path relative to root, POSIX separators */
  file: string;
  /** The class of `file` (design 0005) */
  fileClass: FileClass;
  line: number;
  endLine: number;
  /** Files outside the defining module that import this unit */
  referencedBy: string[];
  summary: string;
  remarks?: string;
  params: Param[];
  returns: string;
  injectedPorts: Array<{ member: string; type: string; members: string[] }>;
  /** Ports actually called in the body, by injected member */
  portCalls: PortCall[];
  /** Other surface units called from the body */
  operationCalls: string[];
  /** Values the implementation (and the helpers it reaches) commits to; the sites of value mutants */
  decisions: Decision[];
  /**
   * Lines (in `file`) of the private helpers and same-module functions the body reaches; the
   * decision walk and mutant mapping treat them as part of the unit. Absent when there are none.
   */
  helperRanges?: Array<{ line: number; endLine: number }>;
  /**
   * Module-level constants (not functions) the body and its helpers read: a regex, a schema, an
   * object. A mutant in one belongs to every unit that reads it. Absent when there are none.
   */
  constantRanges?: Array<{ name: string; file: string; line: number; endLine: number }>;
  /** Mutants of the unit in the mutation report (`mutation.report`), when one was read. */
  mutation?: MutationCounts;
  /**
   * Tests whose body calls the unit (`file:line`), directly, through a function of the test file
   * or an `each` table, resolved by the checker. Functions and methods only; absent when no test
   * calls it.
   */
  tests?: string[];
  /**
   * Outcomes of the linked tests in `tests.results`: a test that failed, one that was skipped, one
   * that passed, one the results do not name. Absent without `tests.results` or linked tests.
   */
  testOutcomes?: { passed: number; failed: number; skipped: number; missing: number };
  /** Whether a linked test runs a property (`fc.assert`, `fc.check`); absent when no test calls the unit. */
  property?: boolean;
  /**
   * Error types that can leave the unit, computed from the code (`throw`, calls into `pure`
   * files, port `@throws`, built-ins and `pure.allow`). Functions and methods in `pure` files.
   */
  throws?: string[];
  /**
   * Port bindings the unit reaches a `@command` method on, computed from the code. Functions and
   * methods in `pure` files; empty when it changes nothing.
   */
  sideEffects?: string[];
  /** Port bindings the unit's `@sideEffect` names; absent when it has no `@sideEffect`. */
  declaredSideEffects?: string[];
  /** sha256 of the implementation body text */
  implHash: string;
  /**
   * sha256 of the code the unit owns: its body, the helpers it reaches and the module-level
   * constants it reads (the lines `specgate scope` and the mutant mapping use). Functions and
   * methods; the completeness gate compares it with the baseline.
   */
  codeHash?: string;
  supersedes?: string;
  /**
   * `@acceptFinding` tags: findings on this unit accepted in the source, with the reason. A field
   * is empty when the tag leaves it out (reported by `accept-tag-invalid`).
   */
  accepts?: AcceptTag[];
  hasDoc: boolean;
  /** The commit that introduced the unit and the one that last changed its lines (`provenance`) */
  provenance?: Provenance;
}

/** One `@acceptFinding <rule> <target> <reason>` tag. */
export interface AcceptTag {
  rule: string;
  /** The value the finding quotes, `Mutator` / `Mutator:"replacement"` for a mutant, or `*` */
  target: string;
  reason: string;
  line: number;
}

/**
 * Mutants mapped to a unit, by outcome: `killed` (a status in `mutation.detected`), `survived`,
 * `noCoverage` (no test ran the mutated code), `ignored` (every other status).
 */
export interface MutationCounts {
  killed: number;
  survived: number;
  noCoverage: number;
  ignored: number;
}

/** A mutant from the mutation report that a finding is about. */
export interface FindingMutant {
  /** Mutant id as the report gives it */
  id: string;
  mutator: string;
  /** Replacement source text, on one line, shortened */
  replacement?: string;
  /** Status as the report gives it (Survived, NoCoverage, …) */
  status: string;
  line: number;
}

export interface PortDecl {
  name: string;
  file: string;
  line: number;
  members: string[];
  description: string;
}

/** `failing`: `test.failing` (bun, jest) / `test.fails` (vitest), a test expected to fail. */
export type TestStatus = "test" | "todo" | "skip" | "each" | "failing";

/** A test, linked to the units its body calls. */
export interface TestCase {
  /** Relative to root */
  file: string;
  line: number;
  /** Enclosing `describe` titles, then the test's own title, as written */
  titles: string[];
  status: TestStatus;
  bodyHash: string;
  /**
   * Ids of the units the test calls: directly, through a function of the test file, or from an
   * `each` table, resolved by the checker. Sorted.
   */
  calls: string[];
  /** Whether the test asserts (`expect`, `assert`, `fc.assert`) */
  asserts: boolean;
  /** Whether the test runs a property (`fc.assert`, `fc.check`) */
  properties: boolean;
  /**
   * Imported constants the test takes its cases from (`each` table argument, `for…of`, the
   * receiver of `forEach` / `map` / `every` / `some`, or `new Set(X)` / `[...X]` /
   * `Array.from(X)`), with the module they come from (relative to root when it resolves to a
   * file, the import specifier otherwise). Read by `test-tautology`.
   */
  iterates: Array<{ name: string; from: string }>;
  /** Opaque frozen-requirement ids from the file header, if enabled */
  requirementIds: string[];
}

export interface Finding {
  rule: string;
  severity: Severity;
  message: string;
  file?: string;
  line?: number;
  unit?: string;
  /** The test the finding is about, as `file:line` */
  test?: string;
  /**
   * Accepted: recorded in the accepted-findings file (`check --accept-baseline`) or by an
   * `@acceptFinding` tag; reported as `info`.
   */
  accepted?: boolean;
  /** The reason an `@acceptFinding` tag gives; absent for the accepted-findings file. */
  acceptedReason?: string;
  /** `mutant-survived` and `mutation-design-leak`: the mutant the finding is about */
  mutant?: FindingMutant;
}

export interface Summary {
  units: number;
  /** Functions and methods no test calls */
  unitsWithoutTest: number;
  tests: number;
  /** Tests that call no unit */
  testsWithoutUnit: number;
  findings: { fail: number; warn: number; info: number };
  /** Mutants in the mutation report that map to no unit; absent when no report was read */
  mutantsUnmapped?: number;
}

/** `pure`: logic and port interfaces; `io`: performs I/O; `composition`: wires `io` into `pure` (design 0005). */
export type FileClass = "pure" | "io" | "composition";

export interface FileEntry {
  path: string;
  class: FileClass;
}

export interface Report {
  $schema?: string;
  version: "2";
  tool: { name: string; version: string };
  generatedAt: string;
  root: string;
  /**
   * The commit the analysed checkout was on, read from `.git` (absent outside a git checkout).
   * A baseline from another revision may come from another branch; see `baseline-stale`.
   */
  revision?: string;
  /** Hash of the resolved config (without `root`); a baseline under another config is stale too. */
  configHash?: string;
  mode: "advisory" | "blocking";
  units: Unit[];
  ports: PortDecl[];
  tests: TestCase[];
  findings: Finding[];
  summary: Summary;
  /** The class of every surface file */
  files: FileEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnit(value: unknown): value is Unit {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    (value["kind"] === "function" || value["kind"] === "method" || value["kind"] === "port") &&
    typeof value["operation"] === "string" &&
    typeof value["file"] === "string" &&
    typeof value["line"] === "number" &&
    typeof value["implHash"] === "string" &&
    (value["supersedes"] === undefined || typeof value["supersedes"] === "string")
  );
}

function isTestCase(value: unknown): value is TestCase {
  return (
    isRecord(value) &&
    typeof value["file"] === "string" &&
    typeof value["line"] === "number" &&
    typeof value["bodyHash"] === "string" &&
    Array.isArray(value["calls"])
  );
}

/**
 * Structural check for a report read back from disk (the baseline for change detection).
 * It verifies the fields the rules depend on; a report that passes is safe to feed to the
 * rule engine. Full validation against the JSON Schema is left to consumers.
 */
export function isReport(value: unknown): value is Report {
  return (
    isRecord(value) &&
    value["version"] === "2" &&
    isRecord(value["tool"]) &&
    typeof value["generatedAt"] === "string" &&
    typeof value["root"] === "string" &&
    (value["mode"] === "advisory" || value["mode"] === "blocking") &&
    Array.isArray(value["units"]) &&
    value["units"].every(isUnit) &&
    Array.isArray(value["tests"]) &&
    value["tests"].every(isTestCase) &&
    Array.isArray(value["findings"]) &&
    Array.isArray(value["ports"]) &&
    isRecord(value["summary"])
  );
}
