import { existsSync, realpathSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { analyze, exitCodeFor } from "../analyze.ts";
import { loadConfig } from "../config/load.ts";
import { type Config, RULE_IDS, type RuleId, severityOf } from "../config/schema.ts";
import type { Finding, Report, Severity, Unit } from "../ir/schema.ts";
import { writeReportFiles } from "../report/index.ts";
import { describeRules } from "../rules/catalog.ts";
import type { McpTool, ToolResult } from "./protocol.ts";

/** What a tool call analyses: the config of a repository and the report `check` would write. */
export interface Loaded {
  config: Config;
  /** The config file used; undefined when every default applies. */
  configPath: string | undefined;
  report: Report;
}

/** Loads the config under `cwd` (or `configPath`) and runs the analysis, without provenance. */
export type Loader = (cwd: string, configPath: string | undefined) => Promise<Loaded>;

export const defaultLoader: Loader = async (cwd, configPath) => {
  const { config, path } = await loadConfig(cwd, configPath);
  const { report } = await analyze(config, { provenance: false });
  return { config, configPath: path, report };
};

const SEVERITIES: readonly Severity[] = ["fail", "warn", "info"];
const DEFAULT_LIMIT = 50;

function isRuleId(value: string): value is RuleId {
  return RULE_IDS.some((id) => id === value);
}

function isSeverity(value: string): value is Severity {
  return SEVERITIES.some((s) => s === value);
}

class ArgumentError extends Error {}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ArgumentError(`"${key}" must be a string`);
  return value === "" ? undefined : value;
}

function booleanArg(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new ArgumentError(`"${key}" must be a boolean`);
  return value;
}

function limitArg(args: Record<string, unknown>, fallback: number): number {
  const value = args["limit"];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1)
    throw new ArgumentError(`"limit" must be a positive integer`);
  return value;
}

function json(value: unknown): ToolResult {
  return { text: JSON.stringify(value, null, 2) };
}

function fail(message: string): ToolResult {
  return { text: message, isError: true };
}

/** Normalises a path argument to the report's form: relative to the root, POSIX separators. */
function pathFilter(file: string | undefined): ((path: string | undefined) => boolean) | undefined {
  if (file === undefined) return undefined;
  const wanted = file.replaceAll("\\", "/").replace(/^\.\//, "");
  return (path) => path !== undefined && (path === wanted || path.startsWith(wanted) || path.endsWith(`/${wanted}`));
}

/** The file names `loadConfig` looks for; the only ones the `config` argument may name. */
const CONFIG_NAMES = [
  "specgate.config.ts",
  "specgate.config.mts",
  "specgate.config.js",
  "specgate.config.mjs",
  "specgate.config.json",
];

/** The real path of `path`, or of its nearest existing ancestor joined with the rest. */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = resolve(path, "..");
  return parent === path ? path : resolve(realPath(parent), basename(path));
}

function inside(root: string, path: string): boolean {
  const rel = relative(realPath(root), realPath(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolves the `cwd` and `config` arguments, refusing anything outside the directory the server
 * was started in (symlinks followed) and any config file not named like one `loadConfig` would
 * find: importing a config runs it, so a tool call must not be able to point at arbitrary code.
 */
export function locate(baseDir: string, args: Record<string, unknown>): { cwd: string; config: string | undefined } {
  const cwd = resolve(baseDir, stringArg(args, "cwd") ?? ".");
  if (!inside(baseDir, cwd)) throw new ArgumentError(`"cwd" must stay inside ${baseDir}`);
  const configArg = stringArg(args, "config");
  if (configArg === undefined) return { cwd, config: undefined };
  const config = resolve(cwd, configArg);
  if (!inside(baseDir, config)) throw new ArgumentError(`"config" must stay inside ${baseDir}`);
  if (!CONFIG_NAMES.includes(basename(config)))
    throw new ArgumentError(`"config" must be named ${CONFIG_NAMES.join(", ")}`);
  return { cwd, config };
}

const COMMON_PROPERTIES = {
  cwd: {
    type: "string",
    description:
      "Repository root, relative to the directory the server was started in (default: that directory); must stay inside it",
  },
  config: {
    type: "string",
    description:
      "Config file named specgate.config.{ts,mts,js,mjs,json}, relative to cwd and inside the server's directory (default: the first found in cwd)",
  },
};

/**
 * The tools of `specgate mcp`.
 *
 * @param baseDir - the directory the server was started in; a tool's `cwd` argument is resolved against it
 * @param load - runs the analysis; tests pass a stub
 * @returns `check`, `unit`, `units` and `rules`
 */
export function specgateTools(baseDir: string, load: Loader = defaultLoader): McpTool[] {
  const loadFor = (args: Record<string, unknown>): Promise<Loaded> => {
    const { cwd, config } = locate(baseDir, args);
    return load(cwd, config);
  };

  const guard =
    (run: (args: Record<string, unknown>) => Promise<ToolResult>) =>
    async (args: Record<string, unknown>): Promise<ToolResult> => {
      try {
        return await run(args);
      } catch (error) {
        if (error instanceof ArgumentError) return fail(error.message);
        throw error;
      }
    };

  const check: McpTool = {
    name: "check",
    description:
      "Run `specgate check` and return the summary and the findings. Filter by file, unit, rule or severity. Accepted findings are left out unless includeAccepted is true. Writes .specgate/report.json, summary.md and report.sarif only when write is true.",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_PROPERTIES,
        file: { type: "string", description: "Only findings in this file or directory (relative to the root)" },
        unit: { type: "string", description: "Only findings on this unit id (Target#operation, operation or Port)" },
        rule: { type: "string", description: "Only findings of this rule id" },
        severity: { type: "string", enum: SEVERITIES, description: "Only findings of this severity" },
        includeAccepted: { type: "boolean", description: "Include accepted findings (default false)" },
        limit: { type: "integer", minimum: 1, description: `Most findings to return (default ${DEFAULT_LIMIT})` },
        write: { type: "boolean", description: "Also write the report files like the CLI (default false)" },
      },
      additionalProperties: false,
    },
    run: guard(async (args) => {
      const severity = stringArg(args, "severity");
      if (severity !== undefined && !isSeverity(severity))
        return fail(`"severity" must be one of ${SEVERITIES.join(", ")}`);
      const rule = stringArg(args, "rule");
      if (rule !== undefined && !isRuleId(rule)) return fail(`Unknown rule "${rule}"; the rules tool lists them`);
      const unit = stringArg(args, "unit");
      const inFile = pathFilter(stringArg(args, "file"));
      const includeAccepted = booleanArg(args, "includeAccepted", false);
      const limit = limitArg(args, DEFAULT_LIMIT);
      const write = booleanArg(args, "write", false);

      const { config, configPath, report } = await loadFor(args);
      const matching = report.findings.filter(
        (f) =>
          (includeAccepted || f.accepted !== true) &&
          (severity === undefined || f.severity === severity) &&
          (rule === undefined || f.rule === rule) &&
          (unit === undefined || f.unit === unit) &&
          (inFile === undefined || inFile(f.file)),
      );
      const written = write ? writeReportFiles(report, resolve(config.root, config.output.dir)) : undefined;
      return json({
        root: report.root,
        config: configPath ?? null,
        mode: report.mode,
        exitCode: exitCodeFor(report),
        summary: report.summary,
        matching: matching.length,
        findings: matching.slice(0, limit),
        ...(matching.length > limit ? { truncated: `${matching.length - limit} more; narrow or raise limit` } : {}),
        ...(written ? { written } : {}),
      });
    }),
  };

  const unitTool: McpTool = {
    name: "unit",
    description:
      "Describe one unit (exported function, public method, port, type or entry): its signature, what its comment must cover (summary, one @param per parameter, @returns unless void), the comment it has, guarantees with linked tests, port calls, @acceptFinding tags and every finding on it. Rules that report missing result variants or port kinds (doc-*, port-method-kind) show up in findings when the installed version has them.",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_PROPERTIES,
        id: { type: "string", description: "Unit id: Target#operation, operation or Port (the units tool lists them)" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    run: guard(async (args) => {
      const id = stringArg(args, "id");
      if (id === undefined) return fail(`"id" is required`);
      const { report } = await loadFor(args);
      const unit = report.units.find((u) => u.id === id);
      if (!unit) {
        const needle = id.toLowerCase();
        const candidates = report.units.filter((u) => u.id.toLowerCase().includes(needle)).map((u) => u.id);
        return fail(JSON.stringify({ error: `No unit "${id}"`, candidates: candidates.slice(0, 20) }, null, 2));
      }
      return json(describeUnit(unit, report));
    }),
  };

  const units: McpTool = {
    name: "units",
    description:
      "List the units specgate extracted, with file, line, kind, file class (design 0005), guarantee count and finding counts by severity. Filter by file, by a substring of the id, or to units that have findings.",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_PROPERTIES,
        file: { type: "string", description: "Only units in this file or directory (relative to the root)" },
        query: { type: "string", description: "Only units whose id contains this text (case-insensitive)" },
        withFindings: { type: "boolean", description: "Only units with at least one unaccepted finding" },
        limit: { type: "integer", minimum: 1, description: "Most units to return (default 200)" },
      },
      additionalProperties: false,
    },
    run: guard(async (args) => {
      const inFile = pathFilter(stringArg(args, "file"));
      const query = stringArg(args, "query")?.toLowerCase();
      const withFindings = booleanArg(args, "withFindings", false);
      const limit = limitArg(args, 200);
      const { report } = await loadFor(args);
      const classes = fileClasses(report);
      const rows = report.units
        .map((u) => {
          const findings = report.findings.filter((f) => f.unit === u.id && f.accepted !== true);
          return {
            id: u.id,
            kind: u.kind,
            file: u.file,
            line: u.line,
            ...(classes.has(u.file) ? { fileClass: classes.get(u.file) } : {}),
            guarantees: u.guarantees.length,
            findings: countBySeverity(findings),
          };
        })
        .filter(
          (r) =>
            (inFile === undefined || inFile(r.file)) &&
            (query === undefined || r.id.toLowerCase().includes(query)) &&
            (!withFindings || r.findings.fail + r.findings.warn + r.findings.info > 0),
        );
      return json({
        matching: rows.length,
        units: rows.slice(0, limit),
        ...(rows.length > limit ? { truncated: `${rows.length - limit} more; narrow or raise limit` } : {}),
      });
    }),
  };

  const rules: McpTool = {
    name: "rules",
    description:
      "Explain specgate's rules: id, default severity, the severity the repository's config sets, and what a finding means with the usual fix. Give rule for one rule. A finding can also be accepted next to the code with `@acceptFinding <rule-id> <value> <reason>`.",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_PROPERTIES,
        rule: { type: "string", description: "One rule id (default: every rule)" },
      },
      additionalProperties: false,
    },
    run: guard(async (args) => {
      const rule = stringArg(args, "rule");
      if (rule !== undefined && !isRuleId(rule)) return fail(`Unknown rule "${rule}"`);
      // The configured severity needs the config only, not an analysis.
      const where = locate(baseDir, args);
      let config: Config | undefined;
      let configError: string | undefined;
      try {
        ({ config } = await loadConfig(where.cwd, where.config));
      } catch (error) {
        configError = error instanceof Error ? error.message : String(error);
      }
      const described = describeRules()
        .filter((r) => rule === undefined || r.id === rule)
        .map((r) => ({ ...r, ...(config ? { severity: severityOf(config, r.id) } : {}) }));
      return json({ ...(configError ? { configError } : {}), rules: described });
    }),
  };

  return [check, unitTool, units, rules];
}

function countBySeverity(findings: readonly Finding[]): Record<Severity, number> {
  return {
    fail: findings.filter((f) => f.severity === "fail").length,
    warn: findings.filter((f) => f.severity === "warn").length,
    info: findings.filter((f) => f.severity === "info").length,
  };
}

function fileClasses(report: Report): Map<string, string> {
  return new Map((report.files ?? []).map((f) => [f.path, f.class]));
}

/** `void`, `Promise<void>`, `undefined` and `never` results need no `@returns`. */
function returnsNeedDoc(type: string): boolean {
  const t = type.replace(/\s+/g, "");
  return !["void", "Promise<void>", "undefined", "Promise<undefined>", "never", ""].includes(t);
}

/**
 * One unit as the `unit` tool returns it.
 *
 * @param unit - the unit from the report
 * @param report - the report it came from, for its findings, tests and file class
 * @returns the facts about the unit and a `mustDocument` list built from the signature
 */
export function describeUnit(unit: Unit, report: Report): Record<string, unknown> {
  const findings = report.findings.filter((f) => f.unit === unit.id);
  const classes = fileClasses(report);
  const callable = unit.kind === "function" || unit.kind === "method";
  return {
    id: unit.id,
    kind: unit.kind,
    file: unit.file,
    line: unit.line,
    endLine: unit.endLine,
    ...(classes.has(unit.file) ? { fileClass: classes.get(unit.file) } : {}),
    hasDoc: unit.hasDoc,
    summary: unit.summary,
    ...(unit.remarks !== undefined ? { remarks: unit.remarks } : {}),
    ...(callable ? { signature: { params: unit.params, returns: unit.returns } } : {}),
    ...(unit.typeText !== undefined ? { typeText: unit.typeText } : {}),
    mustDocument: {
      summary: { present: unit.summary.trim() !== "" },
      ...(callable
        ? {
            params: unit.params.map((p) => ({
              name: p.name,
              type: p.type,
              documented: p.doc !== undefined && p.doc.trim() !== "",
            })),
            returns: { type: unit.returns, needed: returnsNeedDoc(unit.returns) },
          }
        : {}),
    },
    guarantees: unit.guarantees.map((g) => ({
      id: g.id,
      key: g.key,
      source: g.source,
      text: g.text,
      ...(g.throws !== undefined ? { throws: g.throws } : {}),
      tests: g.tests,
    })),
    ...(unit.examples.length > 0 ? { examples: unit.examples } : {}),
    uses: unit.uses,
    modifies: unit.modifies,
    portCalls: unit.portCalls,
    operationCalls: unit.operationCalls,
    ...(unit.envInputs.length > 0 ? { envInputs: unit.envInputs } : {}),
    ...(unit.accepts && unit.accepts.length > 0 ? { accepts: unit.accepts } : {}),
    ...(unit.mutation ? { mutation: unit.mutation } : {}),
    findings,
  };
}
