import { dddTs } from "./presets/ddd-ts.ts";

/**
 * Configuration accepted from `specgate.config.ts`.
 *
 * @remarks
 * The core knows nothing about a particular repository: directories, file classes, allowed
 * packages and rule severities all come from here. Presets are
 * partial configs merged before the repo's own values, so a repo normally writes
 * `defineConfig({ presets: [dddTs], surface: { include: [...] } })` and little else.
 * Validation is hand-written so that the published package has no runtime dependency
 * beyond the TypeScript compiler and the TSDoc parser.
 */
export const RULE_SEVERITIES = ["fail", "warn", "info", "off"] as const;
export type RuleSeverity = (typeof RULE_SEVERITIES)[number];

export const TEST_ADAPTERS = ["bun", "vitest", "jest", "playwright"] as const;
export type TestAdapter = (typeof TEST_ADAPTERS)[number];

export interface Config {
  root: string;
  tsconfig: string;
  surface: {
    include: string[];
    exclude: string[];
    mode: "referenced" | "exported";
    /** Pattern for class names whose public methods are operations. Unset: every exported class. */
    classPattern?: string;
    /** Pattern for operation names (methods and functions) to include. Unset: every operation. */
    operationPattern?: string;
  };
  tests: {
    include: string[];
    adapter: TestAdapter;
    /**
     * Test results another tool wrote in the same CI job, relative to root, or a list of them:
     * JUnit XML (Vitest, `bun test --reporter=junit`, jest-junit) or the JSON reporter of Vitest
     * or Jest. Unset turns `test-failed` off (design 0005).
     */
    results?: string | string[];
  };
  /** `jsdoc`: accept JSDoc conventions (unknown block tags, `{type}` in `@param`, `{` in prose) silently. */
  tsdoc: { jsdoc: boolean };
  rules: Record<string, RuleSeverity>;
  mode: "advisory" | "blocking";
  /** `accepted`: committed file of findings accepted at adoption, relative to root. */
  output: { dir: string; docsDir: string; baseline?: string; accepted: string };
  provenance: { enabled: boolean; prPattern: string };
  requirementHeader: { enabled: boolean; pattern: string };
  /**
   * `collectionLimit`: most `member` decisions recorded per collection; the rest are reported
   * once by `decision-collection-truncated`. `widen`: also record parameter defaults, offsets from
   * a parameter, `Math.max` / `Math.min` limits, collections reached through a local, regex word
   * groups and literal arguments of constructors and of calls on a parameter or port (#61), so
   * that `specgate mutants` changes them too.
   */
  decisions: { collectionLimit: number; widen: boolean };
  /**
   * `report`: a mutation-testing-report-schema JSON (Stryker's `mutation.json`) another tool
   * wrote, relative to root, or a list of them (Stryker's and a value-mutant runner's, read
   * together); unset turns the mutation rules off. `detected`: mutant statuses that
   * count as caught by the tests. `findings`: one `mutant-survived` per mutant, or one per unit
   * listing up to `listLimit` survivors. `exclude`: unit ids or file globs whose mutants are
   * counted but give no findings (code tested outside this config).
   */
  mutation: {
    report?: string | string[];
    detected: string[];
    findings: "mutant" | "unit";
    listLimit: number;
    exclude: string[];
  };
  /**
   * File classes (design 0005). Files of the surface that match `io` perform I/O (port
   * implementations, I/O libraries); files that match `composition` wire `io` into the rest.
   * Every other surface file is `pure`. Globs relative to root; `io` wins over `composition`.
   */
  files: { io: string[]; composition: string[] };
  /**
   * Side effects (design 0005, phase 5). `transactions`: methods that run their callback as one
   * transaction (`TransactionRunner.run`, or a bare method name); `@command` calls inside the
   * callback are exempt from `side-effect-partial`.
   */
  sideEffects: { transactions: string[] };
  /**
   * Property-based tests (design 0005, phase 7). `require`: globs of files whose functions and
   * methods need a linked test that runs a property (`fc.assert` / `fc.check`); `pbt-missing`.
   */
  pbt: { require: string[] };
  /**
   * `pure` files (design 0005). `allow`: the packages a `pure` file may import values from, keyed
   * by package name (`zod`, `@scope/name`, `node:path`); `throws` declares the error types their
   * calls throw (`{ "ZodType.parse": "ZodError" }`).
   */
  pure: {
    allow: Record<string, PureAllowance>;
    /** Modules whose imports generate ids or random values (`uuid`, `nanoid`); `pure-random`. */
    random: string[];
    /** Modules whose imports log (`pino`, `./logger`); `pure-log`. */
    log: string[];
    /** Calls that fetch an implementation from a container (`getInstance`, `container.get`); `pure-hidden-injection`. */
    locators: string[];
  };
}

/** One package a `pure` file may import (`pure.allow`). */
export interface PureAllowance {
  throws: Record<string, string>;
}

/** What a config file or preset may write: every field optional, nested objects partial. */
export interface ConfigInput {
  root?: string;
  tsconfig?: string;
  surface?: Partial<Config["surface"]>;
  tests?: Partial<Config["tests"]>;
  tsdoc?: Partial<Config["tsdoc"]>;
  rules?: Record<string, RuleSeverity>;
  mode?: Config["mode"];
  output?: Partial<Config["output"]>;
  provenance?: Partial<Config["provenance"]>;
  requirementHeader?: Partial<Config["requirementHeader"]>;
  decisions?: Partial<Config["decisions"]>;
  mutation?: Partial<Config["mutation"]>;
  files?: Partial<Config["files"]>;
  sideEffects?: Partial<Config["sideEffects"]>;
  pbt?: Partial<Config["pbt"]>;
  pure?: {
    allow?: Record<string, Partial<PureAllowance>>;
    random?: string[];
    log?: string[];
    locators?: string[];
  };
}

/** A preset is a partial config; later entries and the repo config override earlier ones. */
export type Preset = ConfigInput & { name: string };

export type DefineConfigInput = ConfigInput & { presets?: Preset[] };

export function defaultConfig(): Config {
  return {
    root: ".",
    tsconfig: "tsconfig.json",
    surface: {
      include: ["src/**/*.ts"],
      exclude: ["**/*.test.ts", "**/*.spec.ts", "**/*.d.ts"],
      mode: "referenced",
    },
    tests: {
      include: ["tests/**/*.test.ts", "**/*.test.ts", "**/*.spec.ts"],
      adapter: "vitest",
    },
    tsdoc: { jsdoc: false },
    rules: {},
    mode: "advisory",
    output: { dir: ".specgate", docsDir: "docs/spec", accepted: "specgate.accepted.json" },
    provenance: { enabled: true, prPattern: "\\(#(\\d+)\\)\\s*$" },
    requirementHeader: { enabled: false, pattern: "^\\s*(?:\\*|//)\\s*@requirement\\s+(\\S+)" },
    decisions: { collectionLimit: 500, widen: false },
    mutation: {
      detected: ["Killed", "Timeout", "RuntimeError", "CompileError"],
      findings: "mutant",
      listLimit: 5,
      exclude: [],
    },
    files: { io: [], composition: [] },
    sideEffects: { transactions: [] },
    pbt: { require: [] },
    pure: { allow: {}, random: [], log: [], locators: [] },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class ConfigError extends Error {
  constructor(path: string, expected: string, actual: unknown) {
    super(`specgate config: ${path} must be ${expected}, got ${JSON.stringify(actual)}`);
  }
}

/** Reads fields of one object, validating their shape; absent fields keep the current value. */
class Reader {
  constructor(
    private readonly source: Record<string, unknown>,
    private readonly path: string,
  ) {}
  private at(key: string): string {
    return this.path ? `${this.path}.${key}` : key;
  }
  string(key: string, apply: (v: string) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (typeof v !== "string") throw new ConfigError(this.at(key), "a string", v);
    apply(v);
  }
  number(key: string, apply: (v: number) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (typeof v !== "number" || !Number.isFinite(v)) throw new ConfigError(this.at(key), "a number", v);
    apply(v);
  }
  boolean(key: string, apply: (v: boolean) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (typeof v !== "boolean") throw new ConfigError(this.at(key), "a boolean", v);
    apply(v);
  }
  strings(key: string, apply: (v: string[]) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (!Array.isArray(v) || !v.every((x): x is string => typeof x === "string")) {
      throw new ConfigError(this.at(key), "an array of strings", v);
    }
    apply([...v]);
  }
  stringOrStrings(key: string, apply: (v: string | string[]) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (typeof v === "string") apply(v);
    else if (Array.isArray(v) && v.every((x): x is string => typeof x === "string")) apply([...v]);
    else throw new ConfigError(this.at(key), "a string or an array of strings", v);
  }
  oneOf<T extends string>(key: string, allowed: readonly T[], apply: (v: T) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    const hit = allowed.find((a) => a === v);
    if (hit === undefined) {
      throw new ConfigError(this.at(key), `one of ${allowed.map((a) => JSON.stringify(a)).join(", ")}`, v);
    }
    apply(hit);
  }
  stringRecord(key: string, apply: (v: Record<string, string>) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (!isRecord(v)) throw new ConfigError(this.at(key), "an object of strings", v);
    const out: Record<string, string> = {};
    for (const [k, x] of Object.entries(v)) {
      if (typeof x !== "string") throw new ConfigError(`${this.at(key)}.${k}`, "a string", x);
      out[k] = x;
    }
    apply(out);
  }
  /** An array of objects, each mapped (and validated) by `map`. */
  records<T>(key: string, map: (value: Record<string, unknown>, path: string) => T, apply: (v: T[]) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (!Array.isArray(v)) throw new ConfigError(this.at(key), "an array of objects", v);
    apply(
      v.map((item: unknown, i) => {
        const path = `${this.at(key)}[${i}]`;
        if (!isRecord(item)) throw new ConfigError(path, "an object", item);
        return map(item, path);
      }),
    );
  }
  /** `pure.allow`: package name → `{ throws?: Record<string, string> }`. */
  packages(key: string, apply: (v: Record<string, PureAllowance>) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (!isRecord(v)) throw new ConfigError(this.at(key), "an object of packages", v);
    const out: Record<string, PureAllowance> = {};
    for (const [name, entry] of Object.entries(v)) {
      if (!isRecord(entry)) throw new ConfigError(`${this.at(key)}.${name}`, "an object", entry);
      const allowance: PureAllowance = { throws: {} };
      new Reader(entry, `${this.at(key)}.${name}`).stringRecord("throws", (t) => {
        allowance.throws = t;
      });
      out[name] = allowance;
    }
    apply(out);
  }
  object(key: string, apply: (reader: Reader) => void): void {
    const v = this.source[key];
    if (v === undefined) return;
    if (!isRecord(v)) throw new ConfigError(this.at(key), "an object", v);
    apply(new Reader(v, this.at(key)));
  }
}

/** Applies one partial config (a preset or the repo's own) on top of `config`, validating as it goes. */
function applyInput(config: Config, input: unknown, label: string): void {
  if (!isRecord(input)) throw new ConfigError(label, "an object", input);
  const r = new Reader(input, "");
  r.string("root", (v) => {
    config.root = v;
  });
  r.string("tsconfig", (v) => {
    config.tsconfig = v;
  });
  r.oneOf("mode", ["advisory", "blocking"] as const, (v) => {
    config.mode = v;
  });
  r.object("surface", (s) => {
    s.strings("include", (v) => {
      config.surface.include = v;
    });
    s.strings("exclude", (v) => {
      config.surface.exclude = v;
    });
    s.oneOf("mode", ["referenced", "exported"] as const, (v) => {
      config.surface.mode = v;
    });
    s.string("classPattern", (v) => {
      config.surface.classPattern = v;
    });
    s.string("operationPattern", (v) => {
      config.surface.operationPattern = v;
    });
  });
  r.object("tests", (t) => {
    t.strings("include", (v) => {
      config.tests.include = v;
    });
    t.oneOf("adapter", TEST_ADAPTERS, (v) => {
      config.tests.adapter = v;
    });
    t.stringOrStrings("results", (v) => {
      config.tests.results = v;
    });
  });
  r.object("tsdoc", (t) => {
    t.boolean("jsdoc", (v) => {
      config.tsdoc.jsdoc = v;
    });
  });
  const rules = input["rules"];
  if (rules !== undefined) {
    if (!isRecord(rules)) throw new ConfigError("rules", "an object", rules);
    for (const [rule, severity] of Object.entries(rules)) {
      const hit = RULE_SEVERITIES.find((s) => s === severity);
      if (hit === undefined) throw new ConfigError(`rules.${rule}`, `one of ${RULE_SEVERITIES.join(", ")}`, severity);
      config.rules[rule] = hit;
    }
  }
  r.object("output", (o) => {
    o.string("dir", (v) => {
      config.output.dir = v;
    });
    o.string("docsDir", (v) => {
      config.output.docsDir = v;
    });
    o.string("baseline", (v) => {
      config.output.baseline = v;
    });
    o.string("accepted", (v) => {
      config.output.accepted = v;
    });
  });
  r.object("provenance", (p) => {
    p.boolean("enabled", (v) => {
      config.provenance.enabled = v;
    });
    p.string("prPattern", (v) => {
      config.provenance.prPattern = v;
    });
  });
  r.object("requirementHeader", (h) => {
    h.boolean("enabled", (v) => {
      config.requirementHeader.enabled = v;
    });
    h.string("pattern", (v) => {
      config.requirementHeader.pattern = v;
    });
  });
  r.object("decisions", (d) => {
    d.number("collectionLimit", (v) => {
      config.decisions.collectionLimit = v;
    });
    d.boolean("widen", (v) => {
      config.decisions.widen = v;
    });
  });
  r.object("mutation", (m) => {
    m.stringOrStrings("report", (v) => {
      config.mutation.report = v;
    });
    m.strings("detected", (v) => {
      config.mutation.detected = v;
    });
    m.oneOf("findings", ["mutant", "unit"] as const, (v) => {
      config.mutation.findings = v;
    });
    m.number("listLimit", (v) => {
      config.mutation.listLimit = v;
    });
    m.strings("exclude", (v) => {
      config.mutation.exclude = v;
    });
  });
  r.object("files", (f) => {
    f.strings("io", (v) => {
      config.files.io = v;
    });
    f.strings("composition", (v) => {
      config.files.composition = v;
    });
  });
  r.object("sideEffects", (x) => {
    x.strings("transactions", (v) => {
      config.sideEffects.transactions = v;
    });
  });
  r.object("pbt", (x) => {
    x.strings("require", (v) => {
      config.pbt.require = v;
    });
  });
  r.object("pure", (p) => {
    const pure = config.pure;
    p.packages("allow", (v) => {
      pure.allow = { ...pure.allow, ...v };
    });
    p.strings("random", (v) => {
      pure.random = v;
    });
    p.strings("log", (v) => {
      pure.log = v;
    });
    p.strings("locators", (v) => {
      pure.locators = v;
    });
  });
  // Patterns must compile; failing here is clearer than failing inside a rule.
  if (config.surface.classPattern !== undefined) new RegExp(config.surface.classPattern);
  if (config.surface.operationPattern !== undefined) new RegExp(config.surface.operationPattern);
  new RegExp(config.provenance.prPattern);
  new RegExp(config.requirementHeader.pattern);
}

/**
 * Validates an untyped value (for example a parsed JSON file) into a complete config.
 * Presets listed under `presets` apply first, in order; the value's own fields apply last. A
 * preset is an object or, so that JSON configs can use them, the name of a built-in preset
 * (`"ddd-ts"`).
 * @throws Error naming the offending path when a field has the wrong shape.
 */
export function parseConfig(input: unknown): Config {
  const config = defaultConfig();
  if (input === undefined) return config;
  if (!isRecord(input)) throw new ConfigError("config", "an object", input);
  const { presets, ...own } = input;
  if (presets !== undefined) {
    if (!Array.isArray(presets)) throw new ConfigError("presets", "an array of presets", presets);
    presets.forEach((entry, index) => {
      const preset = typeof entry === "string" ? BUILTIN_PRESETS[entry] : entry;
      if (!isRecord(preset))
        throw new ConfigError(
          `presets[${index}]`,
          `a preset object or one of ${Object.keys(BUILTIN_PRESETS)
            .map((n) => JSON.stringify(n))
            .join(", ")}`,
          entry,
        );
      const { name: _name, ...rest } = preset;
      applyInput(config, rest, `presets[${index}]`);
    });
  }
  applyInput(config, own, "config");
  return config;
}

/**
 * Merges presets and the repo config, then validates. Arrays are replaced, objects merged.
 * @throws Error when the merged value violates the expected shape.
 */
export function defineConfig(input: DefineConfigInput): Config {
  return parseConfig(input);
}

const BUILTIN_PRESETS: Readonly<Record<string, Preset>> = { "ddd-ts": dddTs };

export const RULE_IDS = [
  "tsdoc-syntax",
  "operation-removed",
  "surface-empty",
  "test-tautology",
  "decision-collection-truncated",
  "mutant-survived",
  "unit-not-executed",
  "mutation-report-unreadable",
  "accept-tag-invalid",
  "accept-tag-unused",
  "baseline-stale",
  "pure-imports-io",
  "imports-composition",
  "pure-package",
  "pure-io-module",
  "unit-no-test",
  "test-failed",
  "test-results-unreadable",
  "test-expected-from-impl",
  "test-mocks-pure",
  "test-nondeterministic",
  "test-no-assertion",
  "doc-summary",
  "doc-param",
  "doc-returns",
  "doc-returns-variant",
  "doc-type-property",
  "port-method-kind",
  "doc-io-file",
  "pure-clock",
  "pure-locale",
  "pure-random",
  "pure-env",
  "pure-io-global",
  "pure-timer",
  "pure-log",
  "pure-module-state",
  "pure-hidden-injection",
  "throw-non-error",
  "pure-param-mutation",
  "pure-instance-mutation",
  "pure-react-hook",
  "call-unresolved",
  "doc-throws",
  "side-effect-undeclared",
  "side-effect-extra",
  "side-effect-partial",
  "pbt-missing",
  "mutation-design-leak",
] as const;
export type RuleId = (typeof RULE_IDS)[number];

/**
 * Default severities. A design 0005 rule is `fail`: the rules decide what can be checked, and
 * `mode: "advisory"` (the default) keeps the exit code at 0 while a repository adopts them.
 * `mutant-survived` stays `warn`: the completeness gate makes it `fail` on changed units. Rules
 * that came before design 0005 keep their severity.
 */
export const DEFAULT_SEVERITIES: Record<RuleId, RuleSeverity> = {
  "tsdoc-syntax": "warn",
  "operation-removed": "fail",
  "surface-empty": "warn",
  "test-tautology": "warn",
  "decision-collection-truncated": "info",
  "mutant-survived": "warn",
  "unit-not-executed": "warn",
  "mutation-report-unreadable": "warn",
  "accept-tag-invalid": "fail",
  "accept-tag-unused": "warn",
  "baseline-stale": "info",
  "pure-imports-io": "fail",
  "imports-composition": "fail",
  "pure-package": "fail",
  "pure-io-module": "fail",
  "unit-no-test": "fail",
  "test-failed": "fail",
  "test-results-unreadable": "warn",
  "test-expected-from-impl": "fail",
  "test-mocks-pure": "fail",
  "test-nondeterministic": "warn",
  "test-no-assertion": "fail",
  "doc-summary": "fail",
  "doc-param": "fail",
  "doc-returns": "fail",
  "doc-returns-variant": "fail",
  "doc-type-property": "fail",
  "port-method-kind": "fail",
  "doc-io-file": "fail",
  "pure-clock": "fail",
  "pure-locale": "fail",
  "pure-random": "fail",
  "pure-env": "fail",
  "pure-io-global": "fail",
  "pure-timer": "fail",
  "pure-log": "fail",
  "pure-module-state": "fail",
  "pure-hidden-injection": "fail",
  "throw-non-error": "fail",
  "pure-param-mutation": "fail",
  "pure-instance-mutation": "fail",
  "pure-react-hook": "fail",
  "call-unresolved": "fail",
  "doc-throws": "fail",
  "side-effect-undeclared": "fail",
  "side-effect-extra": "fail",
  "side-effect-partial": "fail",
  "pbt-missing": "fail",
  "mutation-design-leak": "fail",
};

export function severityOf(config: Config, rule: RuleId): RuleSeverity {
  return config.rules[rule] ?? DEFAULT_SEVERITIES[rule];
}
