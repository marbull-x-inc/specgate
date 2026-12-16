import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import type { Config, TestAdapter } from "../../config/schema.ts";
import type { TestCase } from "../../ir/schema.ts";
import { textHash } from "../../util/hash.ts";
import { fileExists, relativeTo } from "../../util/paths.ts";
import { compilerOptionsOf, type ProgramHost } from "../program.ts";

/**
 * Reads test titles and maps them to guarantee keys.
 *
 * @remarks
 * All supported runners (bun test, vitest, jest, Playwright) share the `describe` / `test` /
 * `it` call shape, so one syntax walker serves every adapter; the adapter only changes which
 * identifiers count (`test.describe` for Playwright) and what `gen` emits. Linking is by title
 * alone: a test names the guarantee it covers as `Target#operation.<id>`, or as `<id>` when the
 * enclosing `describe` titles already name the target and operation. Runner internals, tags or
 * annotations are deliberately not used so that the same convention works everywhere.
 */
export interface TestExtraction {
  tests: TestCase[];
  /** Tests whose title names no guarantee key at all (informational). */
  unlinked: Array<{ file: string; line: number; title: string }>;
  /** Every test of the files, linked by title or not, with what its body does (design 0005). */
  cases: TestBody[];
  /** `vi.mock` / `jest.mock` / `mock.module` calls in the test files. */
  mocks: ModuleMock[];
}

/**
 * One test as its body is written (design 0005, section 5).
 *
 * @remarks
 * `calls` links the test to units by call, not by title: a unit is linked when the test body,
 * a function of the test file the body calls (transitively), or the `each` table of the test or
 * an enclosing `describe` reaches its declaration, resolved by the checker. Without a program
 * (`extractTests` called with no linking) `calls` and `expected` stay empty.
 */
export interface TestBody {
  /** Relative to root */
  file: string;
  line: number;
  /** Enclosing `describe` titles, then the test's own title, as written (placeholders kept) */
  titles: string[];
  status: TestCase["status"];
  /** Whether the test has a function body (`test.todo("x")` has none) */
  hasBody: boolean;
  /** Ids of the units the test calls, sorted */
  calls: string[];
  /** Whether the body (or a test-file function it calls) calls `expect`, `assert` or `fc.assert` */
  asserts: boolean;
  /** Whether the body (or a test-file function it calls) runs a property: `fc.assert` or `fc.check` */
  properties: boolean;
  /** Clock, random, timer and network reads in the body or a test-file function it calls */
  nondeterministic: Array<{ expression: string; line: number }>;
  /**
   * Project values the test compares against: names in the expected argument of a matcher
   * (`expect(x).toBe(<here>)`) or of `assert.*(actual, <here>)`, followed through local
   * constants of the test file, with the module (relative to root) that declares them.
   */
  expected: Array<{ name: string; from: string; line: number }>;
}

/** A module mock in a test file. */
export interface ModuleMock {
  file: string;
  line: number;
  specifier: string;
  /** The module the specifier resolves to, relative to root; absent for a package or an unresolved specifier */
  target?: string;
}

/** What call linking needs: the program (with the test files in it) and the units by declaration. */
export interface CallLinking {
  host: ProgramHost;
  /** Unit id by declaration node (the declaration the checker resolves a call to) */
  unitOf: ReadonlyMap<ts.Node, string>;
}

const TEST_CALLEES = new Set(["test", "it"]);
const DESCRIBE_CALLEES = new Set(["describe", "suite"]);

function calleeParts(expr: ts.Expression): string[] | undefined {
  if (ts.isIdentifier(expr)) return [expr.text];
  if (ts.isPropertyAccessExpression(expr)) {
    const inner = calleeParts(expr.expression);
    return inner ? [...inner, expr.name.text] : undefined;
  }
  if (ts.isCallExpression(expr)) return calleeParts(expr.expression); // test.each([...])(title, fn)
  if (ts.isTaggedTemplateExpression(expr)) return calleeParts(expr.tag); // test.each`table`(title, fn)
  return undefined;
}

/** The table of `test.each([...])(…)` / `test.each\`…\`(…)`: what its rows are written in. */
function eachTables(callee: ts.Expression): ts.Node[] {
  if (ts.isCallExpression(callee)) return [...callee.arguments];
  if (ts.isTaggedTemplateExpression(callee)) return [callee.template];
  return [];
}

function titleOf(arg: ts.Expression | undefined): string | undefined {
  if (!arg) return undefined;
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
  if (ts.isTemplateExpression(arg))
    return [arg.head.text, ...arg.templateSpans.map((s) => `\${}${s.literal.text}`)].join("");
  return undefined;
}

export interface TitleMatch {
  target: string | undefined;
  operation: string | undefined;
  id: string;
}

/** Parses "Target#op.ok.x rest", "op.ok.x rest", "#op.ok.x" or "ok.x rest" against the id pattern. */
/**
 * Removes a configured category prefix (`正常系:` …) from the start of a title so that the
 * guarantee key may follow it. Repositories that enforce such prefixes keep their rule; the
 * core only knows the strings from `tests.prefixes`.
 */
export function stripTitlePrefix(title: string, prefixes: readonly string[]): string {
  const trimmed = title.trimStart();
  for (const prefix of [...prefixes].filter((p) => p.length > 0).sort((a, b) => b.length - a.length)) {
    if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length).trimStart();
  }
  return trimmed;
}

export function matchTitle(title: string, idPattern: RegExp): TitleMatch | undefined {
  const head = title.trim().split(/\s+/)[0] ?? "";
  // Longest-first: try to split head into [qualifier].[id] where id matches the pattern.
  const parts = head.split(".");
  for (let i = 0; i < parts.length; i++) {
    const qualifier = parts.slice(0, i).join(".");
    const id = parts.slice(i).join(".");
    if (!id || !idPattern.test(id)) continue;
    if (qualifier === "") return { target: undefined, operation: undefined, id };
    const hash = qualifier.indexOf("#");
    if (hash >= 0) {
      const target = qualifier.slice(0, hash) || undefined;
      const operation = qualifier.slice(hash + 1) || undefined;
      if (/^[\w$]*$/.test(target ?? "") && /^[\w$]+$/.test(operation ?? "")) return { target, operation, id };
      continue;
    }
    if (/^[\w$]+$/.test(qualifier)) return { target: undefined, operation: qualifier, id };
  }
  return undefined;
}

function describeContext(
  stack: readonly string[],
  patterns: readonly RegExp[],
): { target: string | undefined; operation: string | undefined } {
  let target: string | undefined;
  let operation: string | undefined;
  for (const title of stack) {
    const trimmed = title.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(trimmed) && target === undefined) {
      target = trimmed;
      continue;
    }
    for (const pattern of patterns) {
      const m = pattern.exec(trimmed);
      if (m?.[1]) {
        operation = m[1];
        break;
      }
    }
  }
  return { target, operation };
}

function requirementIds(text: string, config: Config): string[] {
  if (!config.requirementHeader.enabled) return [];
  const re = new RegExp(config.requirementHeader.pattern, "gm");
  const ids: string[] = [];
  for (const m of text.matchAll(re)) if (m[1]) ids.push(m[1]);
  return ids;
}

export function extractTests(
  config: Config,
  files: readonly string[],
  adapter: TestAdapter = config.tests.adapter,
  /** Targets (classes, ports) of the surface; a describe title that names none is not a target. */
  knownTargets?: ReadonlySet<string>,
  /** Link tests to units by call; without it, `cases[].calls` and `expected` stay empty. */
  linking?: CallLinking,
): TestExtraction {
  moduleCache.clear();
  const resolveImport = importResolver(config.root, compilerOptionsOf(config.root, config.tsconfig));
  const idPattern = new RegExp(config.ids.pattern);
  const describePatterns = config.tests.describeOperationPatterns.map((p) => new RegExp(p));
  const prefixes = [...Object.values(config.tests.prefixes), ...config.tests.titlePrefixes];
  const tests: TestCase[] = [];
  const unlinked: TestExtraction["unlinked"] = [];
  const cases: TestBody[] = [];
  const mocks: ModuleMock[] = [];

  for (const file of files) {
    if (config.tests.generatedSuffixes.some((s) => file.endsWith(s))) continue;
    const text = readFileSync(file, "utf8");
    // The program's own source file when there is one, so that the checker resolves its nodes.
    const programFile = linking?.host.program.getSourceFile(file);
    const sf =
      programFile !== undefined && programFile.text === text
        ? programFile
        : ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const relFile = relativeTo(config.root, file);
    const bodies = bodyScanner(sf, config.root, sf === programFile ? linking : undefined);
    mocks.push(...moduleMocks(sf, file, relFile, config.root, resolveImport));
    const reqIds = requirementIds(text.slice(0, 2000), config);
    const stack: string[] = [];
    const describeTables: ts.Node[] = [];
    const scope = testFileScope(sf, file, config.root, resolveImport);
    const describeConsts: Array<ReadonlyMap<string, ts.Expression>> = [];

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const parts = calleeParts(node.expression);
        const head = parts?.[0];
        const isPlaywrightDescribe = adapter === "playwright" && parts?.[0] === "test" && parts[1] === "describe";
        if (parts && head && (DESCRIBE_CALLEES.has(head) || isPlaywrightDescribe)) {
          const title = titleOf(node.arguments[0]);
          const callback = node.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
          stack.push(title ?? "");
          const tables = eachTables(node.expression);
          describeTables.push(...tables);
          describeConsts.push(callback ? constsOf(callback.body) : new Map());
          if (callback) ts.forEachChild(callback, visit);
          describeConsts.pop();
          describeTables.length -= tables.length;
          stack.pop();
          return;
        }
        if (parts && head && TEST_CALLEES.has(head) && !(adapter === "playwright" && parts[1] === "describe")) {
          const title = titleOf(node.arguments[0]);
          const titleArg = node.arguments[0];
          const modifier = parts[1];
          const caseBody = node.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
          const caseStatus: TestCase["status"] =
            modifier === "todo"
              ? "todo"
              : modifier === "failing" || modifier === "fails"
                ? "failing"
                : modifier === "skip"
                  ? "skip"
                  : modifier === "each" || ts.isCallExpression(node.expression)
                    ? "each"
                    : "test";
          if (titleArg !== undefined) {
            const caseTitle = title ?? titleArg.getText(sf);
            const scan = bodies.scan(caseBody, [...eachTables(node.expression), ...describeTables]);
            cases.push({
              file: relFile,
              line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
              titles: [...stack, caseTitle],
              status: caseStatus,
              hasBody: caseBody !== undefined,
              ...scan,
            });
          }
          if (title !== undefined) {
            const status = caseStatus;
            const body = caseBody;
            const bodyHash = textHash(body ? body.getText(sf) : "");
            const tables = [...eachTables(node.expression), ...describeTables];
            // Fixtures of the enclosing describe callbacks count like module-level ones; inner wins.
            const consts = new Map(scope.consts);
            for (const level of describeConsts) for (const [k, v] of level) consts.set(k, v);
            const used = usedValues(
              { ...scope, consts },
              body ? [body, ...tables] : tables,
              tables,
              config.tests.literalLimit,
            );
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            const match = matchTitle(stripTitlePrefix(title, prefixes), idPattern);
            if (match) {
              const context = describeContext(stack, describePatterns);
              // "op.id" names a free function unless an enclosing describe names a different target (a class).
              const operation = match.operation ?? context.operation;
              // A describe title names the target only when such a target exists, or when the title
              // itself names no operation (#58): `describe("rules") > it("isPosition.ok.x")` is a
              // group of free functions, not a class called rules.
              const contextTarget =
                context.target !== undefined &&
                context.target !== operation &&
                (match.operation === undefined || knownTargets === undefined || knownTargets.has(context.target))
                  ? context.target
                  : undefined;
              const target = match.target ?? contextTarget;
              const unitId = operation ? (target ? `${target}#${operation}` : operation) : target;
              // A lone kind word ("ok", "err") with nothing to qualify it is ordinary prose, not a key.
              if (unitId === undefined && !match.id.includes(".")) {
                unlinked.push({ file: relFile, line, title });
                return;
              }
              tests.push({
                key: unitId ? `${unitId}.${match.id}` : match.id,
                ...(unitId ? { unitId } : {}),
                guaranteeId: match.id,
                file: relFile,
                line,
                title,
                status,
                bodyHash,
                literals: used.literals,
                keys: used.keys,
                iterates: used.iterates,
                ...(used.builds.length > 0 ? { builds: used.builds } : {}),
                ...(used.reads.length > 0 ? { reads: used.reads } : {}),
                ...(used.lengths.length > 0 ? { lengths: used.lengths } : {}),
                requirementIds: reqIds,
              });
            } else {
              unlinked.push({ file: relFile, line, title });
            }
          }
          return;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { tests, unlinked, cases, mocks };
}

interface TestFileScope {
  /** Module-level `const` initialisers of the test file, by name */
  consts: ReadonlyMap<string, ts.Expression>;
  /** Imported local name → exported name and the module it comes from */
  imports: ReadonlyMap<string, { name: string; from: string }>;
  /** Repository root, to read the modules imports resolve to */
  root: string;
  /**
   * Factories of the file's module-level mocks (`vi.mock("m", () => …)`): they set up the
   * environment every test of the file runs in, so their literals count for each of them.
   */
  mocks: readonly ts.Node[];
}

/** `const` declarations directly in a callback body (a describe's shared fixtures). */
function constsOf(body: ts.ConciseBody): Map<string, ts.Expression> {
  const out = new Map<string, ts.Expression>();
  if (!ts.isBlock(body)) return out;
  for (const st of body.statements)
    if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const) !== 0)
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer) out.set(d.name.text, d.initializer);
  return out;
}

const MOCK_CALLEES = new Set(["vi.mock", "vi.doMock", "jest.mock", "jest.doMock", "mock.module"]);

function testFileScope(sf: ts.SourceFile, file: string, root: string, resolveImport: ImportResolver): TestFileScope {
  const consts = new Map<string, ts.Expression>();
  const imports = new Map<string, { name: string; from: string }>();
  const mocks: ts.Node[] = [];
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isCallExpression(st.expression)) {
      const factory = st.expression.arguments[1];
      if (
        MOCK_CALLEES.has(calleeParts(st.expression.expression)?.join(".") ?? "") &&
        factory &&
        (ts.isArrowFunction(factory) || ts.isFunctionExpression(factory))
      )
        mocks.push(factory);
    }
    if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const) !== 0) {
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
    }
    if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
      const from = resolveImport(st.moduleSpecifier.text, file) ?? moduleFile(st.moduleSpecifier.text, file, root);
      const bindings = st.importClause.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const el of bindings.elements)
          imports.set(el.name.text, { name: (el.propertyName ?? el.name).text, from });
    }
  }
  return { consts, imports, root, mocks };
}

type ImportResolver = (specifier: string, file: string) => string | undefined;

/**
 * Resolves a test's import the way the program does (`paths`, `baseUrl`, package `exports`,
 * workspace links), to a source file of the repository relative to root. A declaration file, or a
 * file outside root or under `node_modules` after following links, is a package: `undefined`.
 */
function importResolver(root: string, options: ts.CompilerOptions | undefined): ImportResolver {
  if (!options) return () => undefined;
  const absRoot = resolve(root);
  const cache = new Map<string, string | undefined>();
  return (specifier, file) => {
    const key = `${dirname(file)}\0${specifier}`;
    if (cache.has(key)) return cache.get(key);
    let out: string | undefined;
    const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule;
    if (resolved && !resolved.resolvedFileName.endsWith(".d.ts")) {
      const real = ts.sys.realpath?.(resolved.resolvedFileName) ?? resolved.resolvedFileName;
      const rel = relativeTo(absRoot, real);
      if (!rel.startsWith("..") && !rel.split("/").includes("node_modules") && RESOLVED_MODULE.test(rel)) out = rel;
    }
    cache.set(key, out);
    return out;
  };
}

/**
 * The file a relative import resolves to (relative to root), tried with the extensions a
 * TypeScript project uses; a bare or aliased specifier is returned as written. The fallback when
 * the tsconfig cannot be read.
 */
function moduleFile(specifier: string, file: string, root: string): string {
  if (!specifier.startsWith(".")) return specifier;
  const base = resolve(dirname(file), specifier);
  const stem = base.replace(/\.(?:m|c)?js$/, "");
  for (const candidate of [
    base,
    `${stem}.ts`,
    `${stem}.tsx`,
    `${stem}.mts`,
    `${stem}.cts`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (/\.(?:m|c)?tsx?$/.test(candidate) && fileExists(candidate)) return relativeTo(root, candidate);
  }
  return specifier;
}

const ITERATING_METHODS = new Set(["forEach", "map", "flatMap", "every", "some", "filter"]);

/**
 * The literal values and object keys a test uses, and the imported constants it iterates.
 *
 * @remarks
 * A value counts as used when it is written in the test body or its `each` tables, or in a
 * module-level `const` of the same test file that they reference by name (one hop, so a
 * fixture `const paths = [...]` counts), or in the factory of a module-level mock of the file
 * (`vi.mock("next/navigation", () => …)`), which sets up every test of the file. The test title
 * is not a source: it describes the test,
 * it does not exercise anything. Iterating an imported constant (`it.each(LIST)`,
 * `for (const x of LIST)`) is recorded separately: such a test covers whatever the constant
 * holds, so it cannot fail when an element is removed.
 */
function usedValues(
  scope: TestFileScope,
  roots: readonly ts.Node[],
  tables: readonly ts.Node[],
  limit: number,
): {
  literals: string[];
  keys: string[];
  iterates: Array<{ name: string; from: string }>;
  builds: Array<{ name: string; from: string; literals: string[] }>;
  reads: Array<{ name: string; from: string }>;
  lengths: number[];
} {
  const literals = new Set<string>();
  const lengths = new Set<number>();
  const reads = new Map<string, { name: string; from: string }>();
  const builds = new Map<string, { name: string; from: string }>();
  const keys = new Set<string>();
  const iterates = new Map<string, { name: string; from: string }>();
  const followed = new Set<string>();
  const add = (value: string): void => {
    if (literals.size < limit) literals.add(value);
  };
  // Off while walking mock factories: a mock is not the unit's module and iterates nothing.
  let recording = true;
  const iterated = (expr: ts.Expression): void => {
    if (!recording) return;
    let e = expr;
    // Object.keys(X) / Object.values(X) / Object.entries(X)
    if (
      ts.isCallExpression(e) &&
      ts.isPropertyAccessExpression(e.expression) &&
      ts.isIdentifier(e.expression.expression) &&
      e.expression.expression.text === "Object" &&
      e.arguments[0]
    )
      e = e.arguments[0];
    if (!ts.isIdentifier(e)) return;
    const imported = scope.imports.get(e.text);
    if (imported) iterates.set(`${imported.from}#${imported.name}`, imported);
  };
  const walk = (n: ts.Node, hop: boolean): void => {
    // Object keys: a test pins `claim === "iss"` by writing `{ iss: … }`.
    if (
      (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isMethodDeclaration(n)) &&
      ts.isObjectLiteralExpression(n.parent) &&
      (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name) || ts.isNoSubstitutionTemplateLiteral(n.name)) &&
      n.name.text.length > 0 &&
      keys.size < limit
    )
      keys.add(n.name.text);
    // A call to an imported function of the project builds an input (`toTargetHref(APP, true)`).
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const imported = scope.imports.get(n.expression.text);
      if (recording && imported && RESOLVED_MODULE.test(imported.from))
        builds.set(`${imported.from}#${imported.name}`, imported);
    }
    if (ts.isArrayLiteralExpression(n) && !n.elements.some(ts.isSpreadElement) && lengths.size < limit)
      lengths.add(n.elements.length);
    // An imported value of the project read, not called: `"a".repeat(NAME_MAX)` (#57).
    if (
      recording &&
      ts.isIdentifier(n) &&
      !(ts.isCallExpression(n.parent) && n.parent.expression === n) &&
      !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
    ) {
      const imported = scope.imports.get(n.text);
      if (imported && RESOLVED_MODULE.test(imported.from)) reads.set(`${imported.from}#${imported.name}`, imported);
    }
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.length > 0) add(n.text);
    else if (ts.isTemplateExpression(n)) {
      for (const part of [n.head.text, ...n.templateSpans.map((t) => t.literal.text)])
        if (/[\p{L}\p{N}]/u.test(part)) add(part);
    } else if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      // parts are read from the enclosing template expression
    } else if (ts.isNumericLiteral(n)) {
      const value = Number(n.text);
      if (value !== 0 && value !== 1 && value !== -1) add(String(value));
    } else if (ts.isIdentifier(n) && hop && !followed.has(n.text)) {
      const init = scope.consts.get(n.text);
      if (init) {
        followed.add(n.text);
        walk(init, false);
      }
    }
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand)) {
      const value = -Number(n.operand.text);
      if (value !== -1) add(String(value));
    }
    if (ts.isForOfStatement(n)) iterated(n.expression);
    // Expected values derived from the constant: new Set(X), new Map(X), Array.from(X), [...X]
    if (
      ts.isNewExpression(n) &&
      ts.isIdentifier(n.expression) &&
      (n.expression.text === "Set" || n.expression.text === "Map") &&
      n.arguments?.[0]
    )
      iterated(n.arguments[0]);
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === "Array" &&
      n.expression.name.text === "from" &&
      n.arguments[0]
    )
      iterated(n.arguments[0]);
    if (ts.isSpreadElement(n) && ts.isArrayLiteralExpression(n.parent)) iterated(n.expression);
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ITERATING_METHODS.has(n.expression.name.text)
    )
      iterated(n.expression.expression);
    ts.forEachChild(n, (c) => walk(c, hop));
  };
  for (const root of roots) walk(root, true);
  for (const table of tables) if (ts.isExpression(table)) iterated(table);
  recording = false;
  for (const factory of scope.mocks) walk(factory, true);
  return {
    literals: [...literals],
    keys: [...keys],
    iterates: [...iterates.values()],
    builds: [...builds.values()].map((b) => ({ ...b, literals: functionLiterals(scope.root, b.from, b.name, limit) })),
    reads: [...reads.values()],
    lengths: [...lengths],
  };
}

const RESOLVED_MODULE = /\.(?:m|c)?tsx?$/;
const moduleCache = new Map<string, ts.SourceFile | undefined>();

/**
 * The string literals, template parts and non-trivial numbers in the body of a function exported
 * by a project module (`export function f` or `export const f = () => …`). A test that builds its
 * input with it gets these values from the implementation's side, not from its own text.
 */
function functionLiterals(root: string, from: string, name: string, limit: number): string[] {
  const path = resolve(root, from);
  if (!moduleCache.has(path)) {
    let sf: ts.SourceFile | undefined;
    try {
      sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
    } catch {
      sf = undefined;
    }
    moduleCache.set(path, sf);
  }
  const sf = moduleCache.get(path);
  if (!sf) return [];
  let body: ts.Node | undefined;
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) body = st.body;
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.name.text === name &&
          d.initializer &&
          (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
        )
          body = d.initializer.body;
  }
  if (!body) return [];
  const out = new Set<string>();
  const walk = (n: ts.Node): void => {
    if (out.size >= limit) return;
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.length > 0) out.add(n.text);
    else if (ts.isTemplateExpression(n)) {
      for (const part of [n.head.text, ...n.templateSpans.map((t) => t.literal.text)])
        if (/[\p{L}\p{N}]/u.test(part)) out.add(part);
    } else if (ts.isNumericLiteral(n)) {
      const value = Number(n.text);
      if (value !== 0 && value !== 1 && value !== -1) out.add(String(value));
    }
    ts.forEachChild(n, walk);
  };
  walk(body);
  return [...out];
}

const ASSERTION_CALLEES = new Set(["expect", "assert", "expectTypeOf", "assertType"]);
const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate", "queueMicrotask", "requestAnimationFrame"]);
const CLOCK_CALLS = new Set(["Date.now", "performance.now"]);
const RANDOM_CALLS = new Set([
  "Math.random",
  "crypto.randomUUID",
  "crypto.getRandomValues",
  "globalThis.crypto.randomUUID",
  "globalThis.crypto.getRandomValues",
]);
const NETWORK_CALLS = new Set(["fetch", "globalThis.fetch", "window.fetch"]);
/** Calls that replace the clock and the timers with fakes for the whole file. */
const FAKE_CLOCK = new Set(["useFakeTimers", "setSystemTime"]);

type BodyFacts = Pick<TestBody, "calls" | "asserts" | "properties" | "nondeterministic" | "expected">;

/** The dotted name of a callee, `undefined` past anything but identifiers and property names. */
function dottedName(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    const inner = dottedName(expr.expression);
    return inner === undefined ? undefined : `${inner}.${expr.name.text}`;
  }
  return undefined;
}

/** The name node a call or `new` resolves through: `f` in `f()`, `m` in `a.b.m()`. */
function calleeName(expr: ts.Expression): ts.Node | undefined {
  if (ts.isIdentifier(expr)) return expr;
  if (ts.isPropertyAccessExpression(expr)) return expr.name;
  if (ts.isParenthesizedExpression(expr)) return calleeName(expr.expression);
  return undefined;
}

/** `expect(...)` (or `t.expect(...)`, `expect.soft(...)`) at the root of a matcher chain. */
function isExpectCall(node: ts.Expression): boolean {
  if (!ts.isCallExpression(node)) return false;
  const name = dottedName(node.expression);
  return name !== undefined && /(?:^|\.)expect(?:\.soft)?$/.test(name);
}

/**
 * The arguments that hold an expected value: those of a matcher on `expect(…)`
 * (`expect(x).not.toBe(<here>)`) and every argument after the first of `assert.*(…)`.
 */
function expectedArguments(call: ts.CallExpression): readonly ts.Expression[] {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return [];
  const name = dottedName(callee);
  if (name !== undefined && /^assert\.\w+$/.test(name)) return call.arguments.slice(1);
  let receiver: ts.Expression = callee.expression;
  for (;;) {
    if (isExpectCall(receiver)) return call.arguments;
    if (ts.isPropertyAccessExpression(receiver)) receiver = receiver.expression;
    else return [];
  }
}

/**
 * Scans test bodies of one file. With call linking, calls are resolved by the checker: a unit's
 * declaration links the test, a function of the test file is followed into its body.
 */
function bodyScanner(
  sf: ts.SourceFile,
  root: string,
  linking: CallLinking | undefined,
): { scan(body: ts.Node | undefined, tables: readonly ts.Node[]): BodyFacts } {
  let fakeClock = false;
  const findFakes = (n: ts.Node): void => {
    if (fakeClock) return;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && FAKE_CLOCK.has(n.expression.name.text))
      fakeClock = true;
    else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && FAKE_CLOCK.has(n.expression.text))
      fakeClock = true;
    ts.forEachChild(n, findFakes);
  };
  findFakes(sf);
  const absRoot = resolve(root);

  /** A function of the test file a name resolves to: its body, to walk as part of the test. */
  const localFunctionBody = (decl: ts.Declaration): ts.Node | undefined => {
    if (decl.getSourceFile() !== sf) return undefined;
    if ((ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) && decl.body) return decl.body;
    if (ts.isVariableDeclaration(decl) && decl.initializer) {
      const init = decl.initializer;
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init.body;
    }
    return undefined;
  };
  /** Whether an identifier names something the test file declares (an injected fake), not a global. */
  const declaredHere = (name: ts.Node): boolean =>
    linking?.host.declarationsOf(name).some((d) => d.getSourceFile() === sf) ?? false;
  /** The project module a value is declared in, relative to root; `undefined` for the test file, a package, a lib. */
  const projectModule = (decl: ts.Declaration): string | undefined => {
    const file = decl.getSourceFile();
    if (file === sf || file.isDeclarationFile) return undefined;
    const rel = relativeTo(absRoot, file.fileName);
    return rel.startsWith("..") || rel.split("/").includes("node_modules") ? undefined : rel;
  };

  return {
    scan(body, tables) {
      const calls = new Set<string>();
      let asserts = false;
      let properties = false;
      const nondeterministic: BodyFacts["nondeterministic"] = [];
      const expected = new Map<string, BodyFacts["expected"][number]>();
      const followed = new Set<ts.Node>();
      const at = (n: ts.Node): number => lineOf(sf, n);
      const linkUnits = (name: ts.Node): ts.Declaration[] => {
        if (!linking) return [];
        const decls = linking.host.declarationsOf(name);
        for (const d of decls) {
          const id = linking.unitOf.get(d);
          if (id !== undefined) calls.add(id);
        }
        return decls;
      };
      const follow = (decls: readonly ts.Declaration[]): void => {
        for (const d of decls) {
          const fn = localFunctionBody(d);
          if (fn !== undefined && !followed.has(fn)) {
            followed.add(fn);
            walk(fn);
          }
        }
      };
      /** Names in an expected argument, through the test file's own constants. */
      const collectExpected = (n: ts.Node, seen: Set<ts.Node>): void => {
        if (!linking) return;
        if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
          for (const d of linking.host.declarationsOf(n)) {
            const from = valueOrFunction(d) ? projectModule(d) : undefined;
            if (from !== undefined) {
              const name = ts.getNameOfDeclaration(d)?.getText() ?? n.text;
              expected.set(`${from}#${name}`, { name, from, line: at(n) });
            } else if (d.getSourceFile() === sf && ts.isVariableDeclaration(d) && d.initializer && !seen.has(d)) {
              seen.add(d);
              collectExpected(d.initializer, seen);
            }
          }
        } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
          // `m.LIMIT` through a namespace import names LIMIT of m's module.
          for (const d of linking.host.declarationsOf(n.name)) {
            const from = valueOrFunction(d) ? projectModule(d) : undefined;
            if (from !== undefined) expected.set(`${from}#${n.name.text}`, { name: n.name.text, from, line: at(n) });
          }
        }
        ts.forEachChild(n, (c) => collectExpected(c, seen));
      };
      const walk = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
          const name = dottedName(n.expression);
          const parts = calleeParts(n.expression);
          if (parts?.some((p) => ASSERTION_CALLEES.has(p))) asserts = true;
          if (name === "fc.assert" || name === "fc.check") properties = true;
          if (name !== undefined) {
            const nameNode = calleeName(n.expression);
            const isGlobal =
              nameNode === undefined ||
              !declaredHere(ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : nameNode);
            if (isGlobal && RANDOM_CALLS.has(name)) nondeterministic.push({ expression: `${name}()`, line: at(n) });
            else if (isGlobal && NETWORK_CALLS.has(name))
              nondeterministic.push({ expression: `${name}()`, line: at(n) });
            else if (isGlobal && !fakeClock && (CLOCK_CALLS.has(name) || TIMERS.has(name) || name === "Date"))
              nondeterministic.push({ expression: `${name}()`, line: at(n) });
          }
          for (const arg of expectedArguments(n)) collectExpected(arg, new Set());
          const nameNode = calleeName(n.expression);
          if (nameNode) follow(linkUnits(nameNode));
        } else if (ts.isNewExpression(n)) {
          if (
            !fakeClock &&
            ts.isIdentifier(n.expression) &&
            n.expression.text === "Date" &&
            (n.arguments?.length ?? 0) === 0 &&
            !declaredHere(n.expression)
          )
            nondeterministic.push({ expression: "new Date()", line: at(n) });
          const nameNode = calleeName(n.expression);
          if (nameNode) follow(linkUnits(nameNode));
        }
        ts.forEachChild(n, walk);
      };
      /** An `each` table: any name in it that is a unit links the test (`[[parse, "1"]]`). */
      const walkTable = (n: ts.Node): void => {
        if (ts.isIdentifier(n)) follow(linkUnits(n));
        else if (ts.isCallExpression(n) || ts.isNewExpression(n)) walk(n);
        ts.forEachChild(n, walkTable);
      };
      if (body) walk(body);
      for (const table of tables) walkTable(table);
      return {
        calls: [...calls].sort(),
        asserts,
        properties,
        nondeterministic,
        expected: [...expected.values()],
      };
    },
  };
}

/** A constant or a function: what a test may take its expected value from. Classes, types and enums are the contract's names. */
function valueOrFunction(decl: ts.Declaration): boolean {
  return ts.isVariableDeclaration(decl) || ts.isFunctionDeclaration(decl);
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/** `vi.mock("./m")`, `jest.mock("./m")`, `mock.module("./m")`, and `vi.mock(import("./m"))`, anywhere in the file. */
function moduleMocks(
  sf: ts.SourceFile,
  file: string,
  relFile: string,
  root: string,
  resolveImport: ImportResolver,
): ModuleMock[] {
  const out: ModuleMock[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && MOCK_CALLEES.has(calleeParts(n.expression)?.join(".") ?? "")) {
      const first = n.arguments[0];
      const literal =
        first && ts.isStringLiteralLike(first)
          ? first
          : first &&
              ts.isCallExpression(first) &&
              first.expression.kind === ts.SyntaxKind.ImportKeyword &&
              first.arguments[0] &&
              ts.isStringLiteralLike(first.arguments[0])
            ? first.arguments[0]
            : undefined;
      if (literal) {
        const specifier = literal.text;
        const resolved = resolveImport(specifier, file) ?? moduleFile(specifier, file, root);
        out.push({
          file: relFile,
          line: lineOf(sf, n),
          specifier,
          ...(RESOLVED_MODULE.test(resolved) && resolved !== specifier ? { target: resolved } : {}),
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
