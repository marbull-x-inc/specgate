import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import type { Config, TestAdapter } from "../../config/schema.ts";
import type { TestCase } from "../../ir/schema.ts";
import { textHash } from "../../util/hash.ts";
import { fileExists, relativeTo } from "../../util/paths.ts";
import { compilerOptionsOf, type ProgramHost } from "../program.ts";

/**
 * Reads the tests and links each to the units its body calls.
 *
 * @remarks
 * All supported runners (bun test, vitest, jest, Playwright) share the `describe` / `test` /
 * `it` call shape, so one syntax walker serves every adapter; the adapter only changes which
 * identifiers count (`test.describe` for Playwright). A test is linked to a unit when its body, a
 * function of the test file the body calls (transitively), the `each` table of the test or an
 * enclosing `describe`, or the setup of an enclosing scope (a `describe` body or the file's top
 * level outside its tests, and `beforeEach` / `beforeAll` / `afterEach` / `afterAll` callbacks)
 * reaches the unit's declaration, resolved by the checker. Titles carry
 * nothing. Without a program (`extractTests` called with no linking) `calls` and `expected` stay
 * empty.
 */
export interface TestExtraction {
  /** Every test of the files, with what its body does. */
  cases: TestBody[];
  /** `vi.mock` / `jest.mock` / `mock.module` calls in the test files. */
  mocks: ModuleMock[];
}

/** One test as its body is written: the IR test plus what only the rules read. */
export interface TestBody extends TestCase {
  /** Whether the test has a function body (`test.todo("x")` has none) */
  hasBody: boolean;
  /** Clock, random, timer and network reads in the body or a test-file function it calls */
  nondeterministic: Array<{ expression: string; line: number }>;
  /**
   * Project values the test compares against: names in the expected argument of a matcher
   * (`expect(x).toBe(<here>)`) or of `assert.*(actual, <here>)`, followed through local
   * constants of the test file, with the module (relative to root) that declares them and the
   * units the actual side of those assertions calls (`units`, sorted). A name whose assertions
   * call no unit on the actual side is not listed.
   */
  expected: Array<{ name: string; from: string; line: number; units: string[] }>;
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
  /** Link tests to units by call; without it, `cases[].calls` and `expected` stay empty. */
  linking?: CallLinking,
): TestExtraction {
  const resolveImport = importResolver(config.root, compilerOptionsOf(config.root, config.tsconfig));
  const cases: TestBody[] = [];
  const mocks: ModuleMock[] = [];

  for (const file of files) {
    const text = readFileSync(file, "utf8");
    // The program's own source file when there is one, so that the checker resolves its nodes.
    const programFile = linking?.host.program.getSourceFile(file);
    const sf =
      programFile !== undefined && programFile.text === text
        ? programFile
        : ts.createSourceFile(
            file,
            text,
            ts.ScriptTarget.Latest,
            true,
            /\.(?:[cm]?tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
          );
    const relFile = relativeTo(config.root, file);
    const bodies = bodyScanner(sf, config.root, sf === programFile ? linking : undefined);
    mocks.push(...moduleMocks(sf, file, relFile, config.root, resolveImport));
    const reqIds = requirementIds(text.slice(0, 2000), config);
    const stack: string[] = [];
    const describeTables: ts.Node[] = [];
    const scope = testFileScope(sf, file, config.root, resolveImport);
    const describeConsts: Array<ReadonlyMap<string, ts.Expression>> = [];
    // Units the setup of the file and of each enclosing describe calls: they run for every test inside.
    const scopeCalls: string[][] = [bodies.setupCalls(sf)];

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
          scopeCalls.push(callback ? bodies.setupCalls(callback.body) : []);
          if (callback) ts.forEachChild(callback, visit);
          scopeCalls.pop();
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
            const tables = [...eachTables(node.expression), ...describeTables];
            const scan = bodies.scan(caseBody, tables);
            // Fixtures of the enclosing describe callbacks count like module-level ones; inner wins.
            const consts = new Map(scope.consts);
            for (const level of describeConsts) for (const [k, v] of level) consts.set(k, v);
            cases.push({
              file: relFile,
              line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
              titles: [...stack, caseTitle],
              status: caseStatus,
              bodyHash: textHash(caseBody ? caseBody.getText(sf) : ""),
              hasBody: caseBody !== undefined,
              ...scan,
              calls: [...new Set([...scan.calls, ...scopeCalls.flat()])].sort(),
              iterates: iteratedConstants({ ...scope, consts }, caseBody ? [caseBody, ...tables] : tables, tables),
              requirementIds: reqIds,
            });
          }
          return;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { cases, mocks };
}

interface TestFileScope {
  /** Module-level `const` initialisers of the test file, by name */
  consts: ReadonlyMap<string, ts.Expression>;
  /** Imported local name → exported name and the module it comes from */
  imports: ReadonlyMap<string, { name: string; from: string }>;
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
  for (const st of sf.statements) {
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
  return { consts, imports };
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
 * The imported constants a test takes its cases from (`it.each(LIST)`, `for (const x of LIST)`,
 * `LIST.forEach(…)`, `new Set(LIST)`, `[...LIST]`, `Array.from(LIST)`), in the test body, its
 * `each` tables and the module-level and `describe` constants they name (one hop). Such a test
 * covers whatever the constant holds, so it cannot fail when an element is removed.
 */
function iteratedConstants(
  scope: TestFileScope,
  roots: readonly ts.Node[],
  tables: readonly ts.Node[],
): Array<{ name: string; from: string }> {
  const iterates = new Map<string, { name: string; from: string }>();
  const followed = new Set<string>();
  const iterated = (expr: ts.Expression): void => {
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
    if (ts.isIdentifier(n) && hop && !followed.has(n.text)) {
      const init = scope.consts.get(n.text);
      if (init) {
        followed.add(n.text);
        walk(init, false);
      }
    }
    if (ts.isForOfStatement(n)) iterated(n.expression);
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
  return [...iterates.values()];
}

const RESOLVED_MODULE = /\.(?:m|c)?tsx?$/;
const ASSERTION_CALLEES = new Set(["expect", "assert", "expectTypeOf", "assertType"]);
/**
 * Testing Library queries that throw when nothing matches (`getByText`, `findAllByRole`): an
 * implicit assertion. `queryBy*` returns `null` instead, so it is none.
 */
const THROWING_QUERY = /^(?:get|getAll|find|findAll)By[A-Z]\w*$/;
const TESTING_LIBRARY = /(?:^|\/)@testing-library\//;

/** Whether a declaration comes from a `@testing-library/*` package (its files, or a `declare module` of it). */
function fromTestingLibrary(decl: ts.Declaration): boolean {
  if (TESTING_LIBRARY.test(decl.getSourceFile().fileName.replaceAll("\\", "/"))) return true;
  for (let n: ts.Node | undefined = decl.parent; n !== undefined; n = n.parent)
    if (ts.isModuleDeclaration(n) && ts.isStringLiteral(n.name) && TESTING_LIBRARY.test(n.name.text)) return true;
  return false;
}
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

/** Setup hooks: their callbacks run around every test of their scope. */
const HOOKS = new Set(["beforeEach", "beforeAll", "afterEach", "afterAll"]);
/** Assertions a helper of another file may make; `assert` there only when the helper is no unit (an invariant of the code under test is not a test's assertion). */
const HELPER_EXPECTS = new Set(["expect", "expectTypeOf", "assertType"]);
/** `vi.fn(impl)`, `jest.fn(impl)`, `mock(impl)`: the implementation runs only when the mock is called. */
const MOCK_FUNCTION = /(?:^|\.)fn$|^mock$/;
/** The name the checker gives a property keyed by `Symbol.iterator` or `Symbol.asyncIterator`. */
const ITERATOR_KEY = /^__@(?:iterator|asyncIterator)@/;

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
function isExpectCall(node: ts.CallExpression): boolean {
  const name = dottedName(node.expression);
  return name !== undefined && /(?:^|\.)expect(?:\.soft)?$/.test(name);
}

/**
 * The two sides of an assertion: for a matcher on `expect(…)` (`expect(<actual>).not.toBe(<expected>)`)
 * the argument of `expect` and the matcher's arguments; for `assert.*(<actual>, <expected>…)` the
 * first argument and the rest. `undefined` for any other call.
 */
function assertionOf(
  call: ts.CallExpression,
): { actual: ts.Expression | undefined; expected: readonly ts.Expression[] } | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  const name = dottedName(callee);
  if (name !== undefined && /^assert\.\w+$/.test(name))
    return { actual: call.arguments[0], expected: call.arguments.slice(1) };
  let receiver: ts.Expression = callee.expression;
  for (;;) {
    if (ts.isCallExpression(receiver) && isExpectCall(receiver))
      return { actual: receiver.arguments[0], expected: call.arguments };
    if (ts.isPropertyAccessExpression(receiver)) receiver = receiver.expression;
    else return undefined;
  }
}

/** The body of a function declaration, method, or constant holding a function. */
function functionBody(decl: ts.Declaration): ts.Node | undefined {
  if ((ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) && decl.body) return decl.body;
  if (ts.isVariableDeclaration(decl) && decl.initializer) {
    const init = decl.initializer;
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init.body;
  }
  return undefined;
}

/**
 * Scans test bodies of one file. With call linking, calls are resolved by the checker: a unit's
 * declaration links the test, a function of the test file is followed into its body, and a
 * function of another project file is looked into for an assertion (an imported `expectX` helper).
 * Rendering a component (`<Provider>`, a `renderHook` wrapper), `yield*` and `for … of` over a
 * value whose `[Symbol.iterator]` is a unit count as calls.
 */
function bodyScanner(
  sf: ts.SourceFile,
  root: string,
  linking: CallLinking | undefined,
): {
  scan(body: ts.Node | undefined, tables: readonly ts.Node[]): BodyFacts;
  /** Units the setup code of a scope calls (a describe body or the file's top level, and their hooks), outside its tests. */
  setupCalls(scope: ts.Node): string[];
} {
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
  const localFunctionBody = (decl: ts.Declaration): ts.Node | undefined =>
    decl.getSourceFile() === sf ? functionBody(decl) : undefined;
  /** Whether an identifier names something the test file declares (an injected fake), not a global. */
  const declaredHere = (name: ts.Node): boolean =>
    linking?.host.declarationsOf(name).some((d) => d.getSourceFile() === sf) ?? false;
  /** The project module a declaration is in, relative to root; `undefined` for a package or a lib. */
  const projectFile = (file: ts.SourceFile): string | undefined => {
    if (file.isDeclarationFile) return undefined;
    const rel = relativeTo(absRoot, file.fileName);
    return rel.startsWith("..") || rel.split("/").includes("node_modules") ? undefined : rel;
  };
  /** The project module a value is declared in, relative to root; `undefined` for the test file, a package, a lib. */
  const projectModule = (decl: ts.Declaration): string | undefined => {
    const file = decl.getSourceFile();
    return file === sf ? undefined : projectFile(file);
  };
  /** What a call or `new` resolves to: through its name, or for `x[Symbol.iterator]()` the signature the checker picks. */
  const calleeDecls = (n: ts.CallExpression | ts.NewExpression): ts.Declaration[] => {
    if (!linking) return [];
    const nameNode = calleeName(n.expression);
    if (nameNode) return linking.host.declarationsOf(nameNode);
    if (ts.isElementAccessExpression(n.expression)) {
      const decl = linking.host.calleeOf(n);
      return decl ? [decl] : [];
    }
    return [];
  };
  /** The `[Symbol.iterator]` / `[Symbol.asyncIterator]` methods `yield*` or `for … of` runs on a value. */
  const iteratorDecls = (expr: ts.Expression): ts.Declaration[] => {
    if (!linking) return [];
    const type = linking.host.typeOf(expr);
    const out: ts.Declaration[] = [];
    for (const t of type.isUnion() ? type.types : [type])
      for (const p of t.getProperties()) if (ITERATOR_KEY.test(p.getName())) out.push(...(p.declarations ?? []));
    return out;
  };

  const helperAsserts = new Map<ts.Node, boolean>();
  /** Whether a function of another project file asserts, itself or through the project functions it calls. */
  const assertsIn = (decl: ts.Declaration): boolean => {
    const file = decl.getSourceFile();
    const body = functionBody(decl);
    if (!linking || body === undefined || file === sf || projectFile(file) === undefined) return false;
    const known = helperAsserts.get(body);
    if (known !== undefined) return known;
    helperAsserts.set(body, false); // recursion
    const isUnit = linking.unitOf.has(decl);
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      if (ts.isCallExpression(n)) {
        const parts = calleeParts(n.expression);
        if (parts?.some((p) => HELPER_EXPECTS.has(p) || (!isUnit && p === "assert"))) found = true;
        else if (calleeDecls(n).some(assertsIn)) found = true;
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    helperAsserts.set(body, found);
    return found;
  };
  /**
   * Whether a call is a throwing Testing Library query: on `screen`, a `render()` result or
   * `within(…)`. Resolved by the checker to `@testing-library/*`; by name alone when the call does
   * not resolve (no program, or the package's types are missing).
   */
  const isThrowingQuery = (n: ts.CallExpression): boolean => {
    const nameNode = calleeName(n.expression);
    if (nameNode === undefined || !ts.isIdentifier(nameNode) || !THROWING_QUERY.test(nameNode.text)) return false;
    const decl = linking?.host.calleeOf(n);
    return decl === undefined || fromTestingLibrary(decl);
  };

  const collector = () => {
    const calls = new Set<string>();
    let asserts = false;
    let properties = false;
    const nondeterministic: BodyFacts["nondeterministic"] = [];
    const expected = new Map<string, { name: string; from: string; line: number; units: Set<string> }>();
    const followed = new Set<ts.Node>();
    const at = (n: ts.Node): number => lineOf(sf, n);
    const linkDecls = (decls: readonly ts.Declaration[]): readonly ts.Declaration[] => {
      if (!linking) return [];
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
    /**
     * The units the actual side of an assertion calls: in the expression, through the test file's
     * variables and functions it names. A method called on a union (`Result`, of `Ok | Err`)
     * resolves to every member's method, and which one runs is unknown: none is taken. Nor is a
     * mock's implementation, which runs only when the mock is called.
     */
    const actualUnits = (expr: ts.Expression): Set<string> => {
      const out = new Set<string>();
      if (!linking) return out;
      const seen = new Set<ts.Node>();
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
          const name = dottedName(n.expression);
          if (ts.isCallExpression(n) && name !== undefined && MOCK_FUNCTION.test(name)) return;
          const decls = calleeDecls(n);
          const ids = new Set(decls.flatMap((d) => linking.unitOf.get(d) ?? []));
          if (ids.size === 1) for (const id of ids) out.add(id);
          for (const d of decls) {
            const body = localFunctionBody(d);
            if (body !== undefined && !seen.has(body)) {
              seen.add(body);
              visit(body);
            }
          }
        } else if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
          for (const d of linking.host.declarationsOf(n))
            if (d.getSourceFile() === sf && ts.isVariableDeclaration(d) && d.initializer && !seen.has(d)) {
              seen.add(d);
              visit(d.initializer);
            }
        }
        ts.forEachChild(n, visit);
      };
      visit(expr);
      return out;
    };
    const addExpected = (name: string, from: string, line: number, units: ReadonlySet<string>): void => {
      const key = `${from}#${name}`;
      const known = expected.get(key);
      if (known) for (const u of units) known.units.add(u);
      else expected.set(key, { name, from, line, units: new Set(units) });
    };
    /** Names in an expected argument, through the test file's own constants, paired with the units of the actual side. */
    const collectExpected = (n: ts.Node, seen: Set<ts.Node>, units: ReadonlySet<string>): void => {
      if (!linking) return;
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        for (const d of linking.host.declarationsOf(n)) {
          const from = valueOrFunction(d) ? projectModule(d) : undefined;
          if (from !== undefined) addExpected(ts.getNameOfDeclaration(d)?.getText() ?? n.text, from, at(n), units);
          else if (d.getSourceFile() === sf && ts.isVariableDeclaration(d) && d.initializer && !seen.has(d)) {
            seen.add(d);
            collectExpected(d.initializer, seen, units);
          }
        }
      } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
        // `m.LIMIT` through a namespace import names LIMIT of m's module.
        for (const d of linking.host.declarationsOf(n.name)) {
          const from = valueOrFunction(d) ? projectModule(d) : undefined;
          if (from !== undefined) addExpected(n.name.text, from, at(n), units);
        }
      }
      ts.forEachChild(n, (c) => collectExpected(c, seen, units));
    };
    /** Syntax that runs a unit without a call expression: JSX, a `renderHook` wrapper, `yield*`, `for … of`. */
    const linkRendered = (n: ts.Node): void => {
      if (!linking) return;
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName;
        const nameNode = ts.isIdentifier(tag) || ts.isPropertyAccessExpression(tag) ? calleeName(tag) : undefined;
        if (nameNode) follow(linkDecls(linking.host.declarationsOf(nameNode)));
      } else if (
        ts.isPropertyAssignment(n) &&
        ts.isIdentifier(n.name) &&
        n.name.text === "wrapper" &&
        ts.isIdentifier(n.initializer)
      )
        follow(linkDecls(linking.host.declarationsOf(n.initializer)));
      else if (ts.isYieldExpression(n) && n.asteriskToken && n.expression) linkDecls(iteratorDecls(n.expression));
      else if (ts.isForOfStatement(n)) linkDecls(iteratorDecls(n.expression));
    };
    const walk = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const name = dottedName(n.expression);
        const parts = calleeParts(n.expression);
        if (parts?.some((p) => ASSERTION_CALLEES.has(p)) || isThrowingQuery(n)) asserts = true;
        if (name === "fc.assert" || name === "fc.check") properties = true;
        if (name !== undefined) {
          const nameNode = calleeName(n.expression);
          const isGlobal =
            nameNode === undefined ||
            !declaredHere(ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : nameNode);
          if (isGlobal && RANDOM_CALLS.has(name)) nondeterministic.push({ expression: `${name}()`, line: at(n) });
          else if (isGlobal && NETWORK_CALLS.has(name)) nondeterministic.push({ expression: `${name}()`, line: at(n) });
          else if (isGlobal && !fakeClock && (CLOCK_CALLS.has(name) || TIMERS.has(name) || name === "Date"))
            nondeterministic.push({ expression: `${name}()`, line: at(n) });
        }
        const assertion = assertionOf(n);
        if (assertion?.actual !== undefined && assertion.expected.length > 0) {
          const units = actualUnits(assertion.actual);
          if (units.size > 0) for (const arg of assertion.expected) collectExpected(arg, new Set(), units);
        }
        const decls = calleeDecls(n);
        if (!asserts && decls.some(assertsIn)) asserts = true;
        follow(linkDecls(decls));
      } else if (ts.isNewExpression(n)) {
        if (
          !fakeClock &&
          ts.isIdentifier(n.expression) &&
          n.expression.text === "Date" &&
          (n.arguments?.length ?? 0) === 0 &&
          !declaredHere(n.expression)
        )
          nondeterministic.push({ expression: "new Date()", line: at(n) });
        follow(linkDecls(calleeDecls(n)));
      } else linkRendered(n);
      ts.forEachChild(n, walk);
    };
    /** An `each` table: any name in it that is a unit links the test (`[[parse, "1"]]`). */
    const walkTable = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && linking) follow(linkDecls(linking.host.declarationsOf(n)));
      else if (ts.isCallExpression(n) || ts.isNewExpression(n)) walk(n);
      ts.forEachChild(n, walkTable);
    };
    /**
     * Setup code of a scope: what runs outside its tests and nested describes, and the callbacks
     * of its hooks. Other functions it declares run only when called, and are followed from there.
     */
    const walkSetup = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const parts = calleeParts(n.expression);
        const head = parts?.[0];
        const last = parts?.[parts.length - 1];
        if (last !== undefined && HOOKS.has(last)) {
          for (const a of n.arguments) if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) walk(a.body);
          return;
        }
        if (head !== undefined && (TEST_CALLEES.has(head) || DESCRIBE_CALLEES.has(head))) return;
        follow(linkDecls(calleeDecls(n)));
      } else if (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isImportDeclaration(n)) return;
      else if (ts.isNewExpression(n)) follow(linkDecls(calleeDecls(n)));
      else linkRendered(n);
      ts.forEachChild(n, walkSetup);
    };
    const facts = (): BodyFacts => ({
      calls: [...calls].sort(),
      asserts,
      properties,
      nondeterministic,
      expected: [...expected.values()].map((e) => ({
        name: e.name,
        from: e.from,
        line: e.line,
        units: [...e.units].sort(),
      })),
    });
    return { walk, walkTable, walkSetup, facts };
  };

  return {
    scan(body, tables) {
      const c = collector();
      if (body) c.walk(body);
      for (const table of tables) c.walkTable(table);
      return c.facts();
    },
    setupCalls(scope) {
      const c = collector();
      c.walkSetup(scope);
      return c.facts().calls;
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
