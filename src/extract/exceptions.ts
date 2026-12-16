import ts from "typescript";
import type { Config } from "../config/schema.ts";
import { relativeTo } from "../util/paths.ts";
import { docCommentOf, lineOf, type ProgramHost } from "./program.ts";
import { fileClassifier, packageName } from "./structure.ts";
import type { ExtractedUnit } from "./surface.ts";
import { parseDocComment, type TSDocParser } from "./tsdoc-parser.ts";

/**
 * The error types that can leave each unit of a `pure` file (design 0005, phase 4).
 *
 * @remarks
 * Computed from the code, never from prose. Sources: `throw` statements, calls into functions of
 * `pure` files (transitively, to a fixed point), `@throws` on the declarations of everything else
 * (port methods, `io` functions, declaration files), the built-in table below, and the `throws`
 * that `pure.allow` declares for a package. `try` / `catch` removes what a clause handles. A call
 * the checker cannot resolve adds nothing: `call-unresolved` reports it.
 */
export interface ExceptionUnit {
  id: string;
  file: string;
  line: number;
  /** Error type names that can leave the unit, sorted. */
  computed: string[];
  /** Error type names its `@throws {@link X}` tags name, in order (the last segment of `X`). */
  documented: string[];
  /**
   * The nodes of the unit's own body where an error can leave it: `throw` statements and calls,
   * in source order. Phase 5 orders them against `@command` calls.
   */
  escapes: ts.Node[];
}

/** An error that can be thrown: its name, and its type when the checker knows it. */
interface Thrown {
  name: string;
  type?: ts.Type;
  /** Where, in the function being scanned, it can be thrown (a `throw` or a call). */
  points: ts.Node[];
}

type ThrownSet = Map<string, Thrown>;

/** Calls to globals that throw, keyed by the call as written (`new URL`) or `Type.method`. */
const BUILTIN_THROWS: ReadonlyMap<string, readonly string[]> = new Map([
  ["JSON.parse", ["SyntaxError"]],
  ["new URL", ["TypeError"]],
  ["decodeURIComponent", ["URIError"]],
  ["encodeURIComponent", ["URIError"]],
  ["decodeURI", ["URIError"]],
  ["encodeURI", ["URIError"]],
  ["BigInt", ["RangeError", "SyntaxError"]],
  ["structuredClone", ["DOMException"]],
  ["string.repeat", ["RangeError"]],
  ["number.toFixed", ["RangeError"]],
  ["number.toPrecision", ["RangeError"]],
  ["new Array", ["RangeError"]],
]);

function lastSegment(name: string): string {
  return name.split(".").pop() ?? name;
}

/** The function body a declaration runs, if it has one in source. */
function bodyOf(declaration: ts.Node): ts.Node | undefined {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration) ||
    ts.isConstructorDeclaration(declaration) ||
    ts.isFunctionExpression(declaration) ||
    ts.isArrowFunction(declaration) ||
    ts.isGetAccessorDeclaration(declaration) ||
    ts.isSetAccessorDeclaration(declaration)
  )
    return declaration.body;
  if (
    (ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)) &&
    declaration.initializer !== undefined &&
    (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))
  )
    return declaration.initializer.body;
  return undefined;
}

/** Whether a node contains `throw <name>` (outside nested functions). */
function rethrows(node: ts.Node, name: string): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found || (ts.isFunctionLike(n) && n !== node)) return;
    if (ts.isThrowStatement(n) && ts.isIdentifier(n.expression) && n.expression.text === name) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

export function extractExceptions(
  host: ProgramHost,
  config: Config,
  parser: TSDocParser,
  extracted: readonly ExtractedUnit[],
): ExceptionUnit[] {
  const pure = config.pure;
  if (pure === undefined) return [];
  const classOf = fileClassifier(config);
  const fileOf = (node: ts.Node): string => relativeTo(config.root, node.getSourceFile().fileName);
  const isPureSource = (node: ts.Node): boolean => {
    const sf = node.getSourceFile();
    return !sf.isDeclarationFile && !sf.fileName.includes("/node_modules/") && classOf(fileOf(node)) === "pure";
  };

  const documentedThrows = (declaration: ts.Node): string[] => {
    const sf = declaration.getSourceFile();
    // A variable's comment sits on its statement.
    const owner =
      ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent)
        ? declaration.parent.parent
        : declaration;
    const comment = docCommentOf(sf, owner);
    if (comment === undefined) return [];
    const doc = parseDocComment(parser, comment.text, { jsdoc: config.tsdoc.jsdoc });
    return doc.throws.flatMap((t) => (t.errorType === undefined ? [] : [lastSegment(t.errorType)]));
  };

  /** `throws` from `pure.allow` for a declaration inside an allowed package. */
  const packageThrows = (declaration: ts.Node): string[] => {
    const fileName = declaration.getSourceFile().fileName;
    const at = fileName.lastIndexOf("/node_modules/");
    if (at < 0) return [];
    const pkg = packageName(fileName.slice(at + "/node_modules/".length));
    const allowance =
      pure.allow[pkg] ?? (pkg.startsWith("@types/") ? pure.allow[pkg.slice("@types/".length)] : undefined);
    if (allowance === undefined) return [];
    const named =
      ts.isFunctionDeclaration(declaration) ||
      ts.isMethodDeclaration(declaration) ||
      ts.isMethodSignature(declaration) ||
      ts.isPropertySignature(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isVariableDeclaration(declaration)
        ? declaration.name
        : undefined;
    const name = named?.getText();
    if (name === undefined) return [];
    const container = declaration.parent;
    const owner =
      (ts.isClassDeclaration(container) || ts.isInterfaceDeclaration(container)) && container.name !== undefined
        ? `${container.name.text}.${name}`
        : undefined;
    const thrown = (owner !== undefined ? allowance.throws[owner] : undefined) ?? allowance.throws[name];
    return thrown === undefined ? [] : [thrown];
  };

  const memo = new Map<ts.Node, ThrownSet>();
  const inProgress = new Set<ts.Node>();
  /** Functions already scanned in this round: later calls read the memo. */
  const doneThisRound = new Set<ts.Node>();
  let changed = false;

  const add = (set: ThrownSet, thrown: Thrown): void => {
    const known = set.get(thrown.name);
    if (known === undefined) set.set(thrown.name, { ...thrown, points: [...thrown.points] });
    else for (const p of thrown.points) if (!known.points.includes(p)) known.points.push(p);
  };
  const addNames = (set: ThrownSet, names: readonly string[], at?: ts.Node): void => {
    for (const name of names) add(set, { name, points: at === undefined ? [] : [at] });
  };

  /** What a function body can throw; recursion reads the partial result, then iterates. */
  const throwsOfFunction = (declaration: ts.Node, body: ts.Node): ThrownSet => {
    const known = memo.get(declaration);
    if (inProgress.has(declaration) || doneThisRound.has(declaration)) return known ?? new Map();
    inProgress.add(declaration);
    const set = scan(body);
    inProgress.delete(declaration);
    if (known === undefined || [...set.keys()].some((k) => !known.has(k))) changed = true;
    const merged = new Map([...(known ?? new Map<string, Thrown>()), ...set]);
    memo.set(declaration, merged);
    doneThisRound.add(declaration);
    return merged;
  };

  /** What calling a resolved declaration can throw. */
  const throwsOfDeclaration = (declaration: ts.Node): ThrownSet => {
    const out: ThrownSet = new Map();
    if (isPureSource(declaration)) {
      const body = bodyOf(declaration);
      if (body !== undefined) return throwsOfFunction(declaration, body);
      // A class without a constructor: its field initializers run on `new`.
      if (ts.isClassDeclaration(declaration)) {
        for (const member of declaration.members)
          if (ts.isPropertyDeclaration(member) && member.initializer !== undefined)
            for (const t of throwsOfFunction(member, member.initializer).values()) add(out, t);
        return out;
      }
    }
    addNames(out, documentedThrows(declaration));
    addNames(out, packageThrows(declaration));
    return out;
  };

  const builtinThrows = (node: ts.CallExpression | ts.NewExpression): readonly string[] => {
    const callee = node.expression;
    const isNew = ts.isNewExpression(node);
    if (ts.isIdentifier(callee) && host.isAmbient(callee)) {
      const key = isNew ? `new ${callee.text}` : callee.text;
      if (key === "new Array" && (node.arguments?.length ?? 0) !== 1) return [];
      return BUILTIN_THROWS.get(key) ?? [];
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const root = callee.expression;
      if (ts.isIdentifier(root) && host.isAmbient(root)) {
        const found = BUILTIN_THROWS.get(`${root.text}.${callee.name.text}`);
        if (found !== undefined) return found;
      }
      const receiver = host.typeToString(root);
      const primitive =
        receiver === "string" || /^".*"$/.test(receiver) ? "string" : receiver === "number" ? "number" : "";
      if (primitive !== "") return BUILTIN_THROWS.get(`${primitive}.${callee.name.text}`) ?? [];
    }
    return [];
  };

  const scanCall = (node: ts.CallExpression | ts.NewExpression, set: ThrownSet): void => {
    addNames(set, builtinThrows(node), node);
    // `Promise.reject(new X())` rejects with X.
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.getText() === "Promise.reject" &&
      node.arguments[0] !== undefined
    )
      addThrownValue(node.arguments[0], set, node);
    let declaration: ts.Node | undefined = host.calleeOf(node);
    if (declaration === undefined && ts.isNewExpression(node))
      declaration = host.declarationsOf(node.expression).find((d) => ts.isClassDeclaration(d));
    // A method signature of a class resolves to the class member; an implicit constructor to the class.
    if (declaration !== undefined && ts.isConstructorDeclaration(declaration) && declaration.body === undefined)
      declaration = declaration.parent;
    // In the caller, the call is where the callee's errors come from.
    if (declaration !== undefined)
      for (const t of throwsOfDeclaration(declaration).values()) add(set, { ...t, points: [node] });
  };

  const addThrownValue = (expression: ts.Expression, set: ThrownSet, at: ts.Node): void => {
    const kind = host.thrownKind(expression);
    if (kind !== "error") return; // `unknown` rethrows are handled by the catch; the rest is `throw-non-error`
    const type = host.typeOf(expression);
    const name = host.nameOfType(type);
    if (name !== undefined) add(set, { name, type, points: [at] });
  };

  /**
   * Whether the class of an error type is one of `classes` or extends one, by its `extends`
   * clauses: nominal, since two `Error` subclasses with no members of their own are structurally
   * the same type.
   */
  const extendsAny = (type: ts.Type, classes: readonly ts.Declaration[]): boolean => {
    const seen = new Set<ts.Node>();
    const walk = (declaration: ts.Node): boolean => {
      if (seen.has(declaration)) return false;
      seen.add(declaration);
      if (classes.some((c) => c === declaration)) return true;
      if (!ts.isClassDeclaration(declaration)) return false;
      for (const clause of declaration.heritageClauses ?? [])
        if (clause.token === ts.SyntaxKind.ExtendsKeyword)
          for (const base of clause.types) if (host.declarationsOf(base.expression).some(walk)) return true;
      return false;
    };
    return (type.getSymbol()?.declarations ?? []).some(walk);
  };

  /** What a catch clause lets through of `inner`, plus what the clause itself throws. */
  const throughCatch = (inner: ThrownSet, clause: ts.CatchClause): ThrownSet => {
    const out: ThrownSet = new Map();
    const binding = clause.variableDeclaration?.name;
    const name = binding !== undefined && ts.isIdentifier(binding) ? binding.text : undefined;
    if (name !== undefined && rethrows(clause.block, name)) {
      // Branches `if (e instanceof X)` that do not rethrow handle X and its subclasses.
      const handled: Array<{ name: string; classes: ts.Declaration[] }> = [];
      const visit = (n: ts.Node): void => {
        if (ts.isFunctionLike(n)) return;
        if (
          ts.isIfStatement(n) &&
          ts.isBinaryExpression(n.expression) &&
          n.expression.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
          ts.isIdentifier(n.expression.left) &&
          n.expression.left.text === name &&
          !rethrows(n.thenStatement, name)
        ) {
          const target = n.expression.right;
          handled.push({ name: target.getText(), classes: host.declarationsOf(target) });
        }
        ts.forEachChild(n, visit);
      };
      visit(clause.block);
      for (const t of inner.values()) {
        const caught = handled.some(
          (h) => h.name === t.name || h.name === "Error" || (t.type !== undefined && extendsAny(t.type, h.classes)),
        );
        if (!caught) add(out, t);
      }
    }
    for (const t of scan(clause.block, name).values()) add(out, t);
    return out;
  };

  /** What a piece of code can throw. `binding`: a catch variable whose rethrow `throughCatch` counts. */
  const scan = (root: ts.Node, binding?: string): ThrownSet => {
    const set: ThrownSet = new Map();
    const visit = (node: ts.Node): void => {
      // Nested function declarations run when called; the call is followed by name.
      if (node !== root && (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))) return;
      // A function expression runs here only when it is passed to a call (`items.map(x => …)`);
      // one stored or returned runs when its holder is called, which is followed by name.
      if (
        node !== root &&
        (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
        !(ts.isCallExpression(node.parent) && node.parent.arguments.some((a) => a === node))
      )
        return;
      if (ts.isTryStatement(node)) {
        const inner = scan(node.tryBlock, binding);
        const after = node.catchClause !== undefined ? throughCatch(inner, node.catchClause) : inner;
        for (const t of after.values()) add(set, t);
        if (node.finallyBlock !== undefined) for (const t of scan(node.finallyBlock, binding).values()) add(set, t);
        return;
      }
      if (ts.isThrowStatement(node)) {
        if (!(binding !== undefined && ts.isIdentifier(node.expression) && node.expression.text === binding))
          addThrownValue(node.expression, set, node);
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) scanCall(node, set);
      ts.forEachChild(node, visit);
    };
    visit(root);
    return set;
  };

  const targets = extracted.filter(
    (e) => (e.unit.kind === "function" || e.unit.kind === "method") && classOf(e.unit.file) === "pure",
  );
  const computeAll = (): Map<string, ThrownSet> => {
    doneThisRound.clear();
    const out = new Map<string, ThrownSet>();
    for (const e of targets) {
      const body = bodyOf(e.declaration);
      out.set(e.unit.id, body === undefined ? new Map() : throwsOfFunction(e.declaration, body));
    }
    return out;
  };
  // Recursion reads partial sets; repeat until no set grows (sets only grow, so this ends).
  let result = new Map<string, ThrownSet>();
  for (let round = 0; round < 50; round++) {
    changed = false;
    result = computeAll();
    if (!changed) break;
  }

  return targets.map((e) => {
    const sf = e.sourceFile;
    const comment = docCommentOf(sf, e.declaration);
    return {
      id: e.unit.id,
      file: e.unit.file,
      line: comment === undefined ? e.unit.line : lineOf(sf, comment.pos),
      computed: [...(result.get(e.unit.id)?.keys() ?? [])].sort(),
      escapes: [...new Set([...(result.get(e.unit.id)?.values() ?? [])].flatMap((t) => t.points))].sort(
        (a, b) => a.getStart() - b.getStart(),
      ),
      documented: (e.doc?.throws ?? []).flatMap((t) => (t.errorType === undefined ? [] : [lastSegment(t.errorType)])),
    };
  });
}
