import { z } from "zod";

/**
 * Development-only Zod mirror of the IR types in `src/ir/schema.ts`.
 *
 * @remarks
 * Zod is not a runtime dependency of the published package. This file exists to emit
 * `schema/ir.schema.json` (`bun run schema:emit`) and to validate reports in tests;
 * `tests/unit/ir-schema.test.ts` checks at compile time that `z.infer<typeof zReport>` and
 * the hand-written `Report` type are assignable to each other, so the two cannot drift.
 * The IR is the product. Consumers (dashboards, spec indexes, other tools) read only this
 * document and never the TypeScript sources, so every field here is language-neutral:
 * nothing refers to TypeScript node kinds, tracker IDs or a particular test runner.
 * Extractors for other languages are expected to emit the same shape.
 */
export const zSeverity = z.enum(["fail", "warn", "info"]);
export type Severity = z.infer<typeof zSeverity>;

export const zProvenanceCommit = z.object({
  commit: z.string(),
  date: z.string().describe("ISO 8601 author date"),
  pr: z.string().optional().describe("Pull request identifier parsed from the commit subject, opaque to the tool"),
});
export type ProvenanceCommit = z.infer<typeof zProvenanceCommit>;

export const zProvenance = z.object({
  introduced: zProvenanceCommit.optional(),
  lastChanged: zProvenanceCommit.optional(),
});

export const zParam = z.object({
  name: z.string(),
  type: z.string(),
  optional: z.boolean(),
  doc: z.string().optional(),
});

export const zPortCall = z.object({ port: z.string(), member: z.string(), count: z.number().int() });

export const zUnitKind = z.enum(["function", "method", "port"]);

export const zFileClass = z.enum(["pure", "io", "composition"]);
export type UnitKind = z.infer<typeof zUnitKind>;

export const zMutationCounts = z.object({
  killed: z.number().int(),
  survived: z.number().int(),
  noCoverage: z.number().int(),
  ignored: z.number().int(),
});

export const zUnit = z.object({
  id: z.string().describe("Target#operation for methods, operation for functions, interface name for ports"),
  kind: zUnitKind,
  target: z.string().optional(),
  operation: z.string(),
  file: z.string().describe("Path relative to root, POSIX separators"),
  fileClass: zFileClass.describe("The class of file"),
  line: z.number().int(),
  endLine: z.number().int(),
  referencedBy: z.array(z.string()).describe("Files outside the defining module that import this unit"),
  summary: z.string(),
  remarks: z.string().optional(),
  params: z.array(zParam),
  returns: z.string(),
  injectedPorts: z.array(z.object({ member: z.string(), type: z.string(), members: z.array(z.string()) })),
  portCalls: z.array(zPortCall).describe("Ports actually called in the body, by injected member"),
  operationCalls: z.array(z.string()).describe("Other surface units called from the body"),
  decisions: z.array(
    z.object({
      kind: z.enum(["boundary", "constant", "output", "match", "member"]),
      expression: z.string(),
      line: z.number().int(),
      values: z.array(z.string()),
      names: z.array(z.string()),
      collection: z
        .object({ name: z.string(), file: z.string(), line: z.number().int(), endLine: z.number().int() })
        .optional()
        .describe("member decisions: the collection constant the element is declared in, and its declaration lines"),
      probe: z
        .enum(["exact", "prefix", "suffix", "contains"])
        .optional()
        .describe("member decisions: how the unit compares its input with the element"),
      length: z
        .boolean()
        .optional()
        .describe("boundary and constant decisions: the value is compared with a .length or .size"),
      key: z
        .string()
        .optional()
        .describe(
          "match and member decisions: the constant key the value is read with (a member's key is the string passed with the collection to a call)",
        ),
    }),
  ),
  helperRanges: z
    .array(z.object({ line: z.number().int(), endLine: z.number().int() }))
    .optional()
    .describe("Lines of the private helpers and same-module functions the body reaches"),
  constantRanges: z
    .array(z.object({ name: z.string(), file: z.string(), line: z.number().int(), endLine: z.number().int() }))
    .optional()
    .describe("Module-level constants (not functions) the body and its helpers read"),
  mutation: zMutationCounts.optional().describe("Mutants of the unit in the mutation report, when one was read"),
  tests: z
    .array(z.string())
    .optional()
    .describe(
      "Tests whose body calls the unit (file:line), directly, through a function of the test file or an each table, resolved by the checker; functions and methods only",
    ),
  testOutcomes: z
    .object({
      passed: z.number().int(),
      failed: z.number().int(),
      skipped: z.number().int(),
      missing: z.number().int(),
    })
    .optional()
    .describe("Outcomes of the linked tests in tests.results; missing counts tests the results do not name"),
  property: z.boolean().optional().describe("Whether a linked test runs a property (fc.assert, fc.check)"),
  throws: z
    .array(z.string())
    .optional()
    .describe("Error types that can leave the unit, computed from the code; pure files only"),
  sideEffects: z
    .array(z.string())
    .optional()
    .describe("Port bindings the unit reaches a @command method on, computed from the code; pure files only"),
  declaredSideEffects: z.array(z.string()).optional().describe("Port bindings the unit's @sideEffect names"),
  implHash: z.string().describe("sha256 of the implementation body text"),
  codeHash: z
    .string()
    .optional()
    .describe("sha256 of the body, the helpers it reaches and the module-level constants it reads"),
  supersedes: z.string().optional(),
  accepts: z
    .array(z.object({ rule: z.string(), target: z.string(), reason: z.string(), line: z.number().int() }))
    .optional()
    .describe("@acceptFinding tags: findings on this unit accepted in the source, with the reason"),
  hasDoc: z.boolean(),
  provenance: zProvenance
    .optional()
    .describe("The commit that introduced the unit and the one that last changed its lines"),
});
export type Unit = z.infer<typeof zUnit>;

export const zPortDecl = z.object({
  name: z.string(),
  file: z.string(),
  line: z.number().int(),
  members: z.array(z.string()),
  description: z.string(),
});
export type PortDecl = z.infer<typeof zPortDecl>;

export const zTestStatus = z.enum(["test", "todo", "skip", "each", "failing"]);

export const zTestCase = z.object({
  file: z.string(),
  line: z.number().int(),
  titles: z.array(z.string()).describe("Enclosing describe titles, then the test's own title, as written"),
  status: zTestStatus,
  bodyHash: z.string(),
  calls: z
    .array(z.string())
    .describe(
      "Ids of the units the test calls, directly, through a function of the test file or from an each table, resolved by the checker; sorted",
    ),
  asserts: z.boolean().describe("Whether the test asserts (expect, assert, fc.assert)"),
  properties: z.boolean().describe("Whether the test runs a property (fc.assert, fc.check)"),
  iterates: z
    .array(z.object({ name: z.string(), from: z.string() }))
    .describe("Imported constants the test iterates, with the module they come from"),
  requirementIds: z.array(z.string()).describe("Opaque frozen-requirement ids from the file header, if enabled"),
});
export type TestCase = z.infer<typeof zTestCase>;

export const zFinding = z.object({
  rule: z.string(),
  severity: zSeverity,
  message: z.string(),
  file: z.string().optional(),
  line: z.number().int().optional(),
  unit: z.string().optional(),
  test: z.string().optional().describe("The test the finding is about, as file:line"),
  accepted: z
    .boolean()
    .optional()
    .describe("Recorded in the accepted-findings file or by an @acceptFinding tag; reported as info"),
  acceptedReason: z.string().optional().describe("The reason an @acceptFinding tag gives"),
  mutant: z
    .object({
      id: z.string(),
      mutator: z.string(),
      replacement: z.string().optional(),
      status: z.string(),
      line: z.number().int(),
    })
    .optional()
    .describe("mutant-survived and mutation-design-leak: the mutant the finding is about"),
});
export type Finding = z.infer<typeof zFinding>;

export const zSummary = z.object({
  units: z.number().int(),
  unitsWithoutTest: z.number().int().describe("Functions and methods no test calls"),
  tests: z.number().int(),
  testsWithoutUnit: z.number().int().describe("Tests that call no unit"),
  findings: z.object({ fail: z.number().int(), warn: z.number().int(), info: z.number().int() }),
  mutantsUnmapped: z.number().int().optional().describe("Mutants in the mutation report that map to no unit"),
});

export const zReport = z.object({
  $schema: z.string().optional(),
  version: z.literal("2"),
  tool: z.object({ name: z.string(), version: z.string() }),
  generatedAt: z.string(),
  root: z.string(),
  revision: z.string().optional().describe("The commit the analysed checkout was on, read from .git"),
  configHash: z.string().optional().describe("Hash of the resolved config, without root"),
  mode: z.enum(["advisory", "blocking"]),
  units: z.array(zUnit),
  ports: z.array(zPortDecl),
  tests: z.array(zTestCase),
  findings: z.array(zFinding),
  summary: zSummary,
  files: z.array(z.object({ path: z.string(), class: zFileClass })).describe("The class of every surface file"),
});
export type Report = z.infer<typeof zReport>;

/** Emits the JSON Schema of the IR. Committed under schema/ir.schema.json and checked by a test. */
export function irJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(zReport, { target: "draft-2020-12", io: "output" });
}
