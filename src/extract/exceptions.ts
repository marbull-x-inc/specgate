import ts from "typescript";
import type { Config } from "../config/schema.ts";
import { relativeTo } from "../util/paths.ts";
import { docCommentOf, docCommentsOf, lineOf, type ProgramHost } from "./program.ts";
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

/**
 * Calls to globals that throw, keyed by the call as written (`new URL`) or `Type.method`. For a
 * call the table names, the table is the source: the `@throws` on its declaration in the default
 * library is not read as well, so the arguments can clear the entry.
 */
const BUILTIN_THROWS: ReadonlyMap<string, readonly string[]> = new Map([
  ["JSON.parse", ["SyntaxError"]],
  ["JSON.stringify", ["TypeError"]],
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

/**
 * A record's own entry: `record[key]` alone would also find `Object.prototype` members, so a
 * config key `valueOf` absent from the record reads as `Object.prototype.valueOf`.
 */
function ownEntry<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function unparenthesized(expression: ts.Expression): ts.Expression {
  let e = expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

function lastSegment(name: string): string {
  return name.split(".").pop() ?? name;
}

/** The function a declaration is or holds (`const f = () => …`), if any. */
function functionOf(declaration: ts.Node): ts.FunctionLikeDeclaration | undefined {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration) ||
    ts.isConstructorDeclaration(declaration) ||
    ts.isFunctionExpression(declaration) ||
    ts.isArrowFunction(declaration) ||
    ts.isGetAccessorDeclaration(declaration) ||
    ts.isSetAccessorDeclaration(declaration)
  )
    return declaration;
  if (
    (ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)) &&
    declaration.initializer !== undefined &&
    (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))
  )
    return declaration.initializer;
  return undefined;
}

/** The function body a declaration runs, if it has one in source. */
function bodyOf(declaration: ts.Node): ts.Node | undefined {
  return functionOf(declaration)?.body;
}

/** Whether a declaration is a generator function (`function*`, `async function*`, `*method()`). */
function isGenerator(declaration: ts.Node): boolean {
  const fn = functionOf(declaration);
  return fn !== undefined && !ts.isArrowFunction(fn) && fn.asteriskToken !== undefined;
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
    // Every doc comment before the declaration counts, not only the last.
    return docCommentsOf(sf, owner).flatMap((comment) =>
      parseDocComment(parser, comment.text, { jsdoc: config.tsdoc.jsdoc }).throws.flatMap((t) =>
        t.errorType === undefined ? [] : [lastSegment(t.errorType)],
      ),
    );
  };

  /** `throws` from `pure.allow` for a declaration inside an allowed package. */
  const packageThrows = (declaration: ts.Node): string[] => {
    const fileName = declaration.getSourceFile().fileName;
    const at = fileName.lastIndexOf("/node_modules/");
    if (at < 0) return [];
    const pkg = packageName(fileName.slice(at + "/node_modules/".length));
    const allowance =
      ownEntry(pure.allow, pkg) ??
      (pkg.startsWith("@types/") ? ownEntry(pure.allow, pkg.slice("@types/".length)) : undefined);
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
    const thrown =
      (owner !== undefined ? ownEntry(allowance.throws, owner) : undefined) ?? ownEntry(allowance.throws, name);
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

  /**
   * Whether a call runs a function passed to it as `argument`. Only a callee whose implementation
   * is in a `pure` file is read: there, the argument runs when the parameter it binds is called
   * (`fn()`, `fn.call(…)`) or passed on to another call; a parameter only stored (`config.write =
   * write`) or returned does not run. A callee outside `pure` files (`Array#map`, a package) is
   * taken to run it, unless its declared signature hands the argument back (`returnsArgument`). A
   * callee the checker cannot resolve is taken to run it.
   */
  const runsAtCall = (call: ts.CallExpression, argument: ts.Expression): boolean => {
    const callee = host.calleeOf(call);
    if (callee === undefined) return true;
    const implementation = implementationOf(callee);
    if (implementation === undefined || !isPureSource(implementation))
      return !returnsArgument(callee, call.arguments.indexOf(argument));
    if (isGenerator(implementation)) return false;
    const fn = functionOf(implementation);
    if (fn === undefined || fn.body === undefined) return true;
    const index = call.arguments.indexOf(argument);
    const parameter = fn.parameters[index];
    if (parameter === undefined || parameter.dotDotDotToken !== undefined || !ts.isIdentifier(parameter.name))
      return true;
    return invokesParameter(fn.body, parameter.name.text);
  };

  /**
   * Whether a declared signature returns its argument at `index` as it is: the parameter's type is
   * one of the signature's own type parameters and the return type is that same type parameter
   * (`useCallback<T extends Function>(callback: T, deps): T`). Such a callee stores the function
   * or hands it back; nothing in the signature lets it call the function to make its result.
   * A callback typed as a function (`map(fn: (v: T) => U): U[]`, `useMemo(factory: () => T): T`)
   * stays taken to run.
   */
  const returnsArgument = (declaration: ts.Declaration, index: number): boolean => {
    const signature = signatureOf(declaration);
    if (signature === undefined || signature.type === undefined) return false;
    const parameter = signature.parameters[index];
    if (parameter === undefined || parameter.dotDotDotToken !== undefined || parameter.type === undefined) return false;
    const typeParameterName = (type: ts.TypeNode): string | undefined => {
      if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || type.typeArguments !== undefined)
        return undefined;
      const name = type.typeName.text;
      return (signature.typeParameters ?? []).some((t) => t.name.text === name) ? name : undefined;
    };
    const parameterType = typeParameterName(parameter.type);
    return parameterType !== undefined && typeParameterName(signature.type) === parameterType;
  };

  /** The call signature a declaration is or holds (`const f: <T>(x: T) => T`), if any. */
  const signatureOf = (declaration: ts.Declaration): ts.SignatureDeclaration | undefined => {
    if (ts.isFunctionLike(declaration)) return declaration;
    if (
      ts.isVariableDeclaration(declaration) ||
      ts.isPropertySignature(declaration) ||
      ts.isPropertyDeclaration(declaration)
    ) {
      if (declaration.type !== undefined && ts.isFunctionTypeNode(declaration.type)) return declaration.type;
      return functionOf(declaration);
    }
    return undefined;
  };

  /** The declaration with the body of an overloaded function or method, or the declaration itself. */
  const implementationOf = (declaration: ts.Declaration): ts.Node | undefined => {
    if (!(ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration))) return declaration;
    if (declaration.body !== undefined || declaration.name === undefined) return declaration;
    return host
      .declarationsOf(declaration.name)
      .find((d) => (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) && d.body !== undefined);
  };

  /** Whether `name` (a parameter) is called, or passed to a call, in `body`. */
  const invokesParameter = (body: ts.Node, name: string): boolean => {
    const isName = (e: ts.Expression): boolean => {
      const u = unparenthesized(e);
      return ts.isIdentifier(u) && u.text === name;
    };
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found) return;
      // A nested function stored for later does not run the parameter now.
      if (
        n !== body &&
        (ts.isFunctionDeclaration(n) ||
          ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
            !(ts.isCallExpression(n.parent) && n.parent.arguments.some((a) => a === n))))
      )
        return;
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const callee = n.expression;
        if (
          isName(callee) ||
          (ts.isPropertyAccessExpression(callee) &&
            isName(callee.expression) &&
            ["call", "apply", "bind"].includes(callee.name.text)) ||
          (n.arguments ?? []).some((a) => isName(a) || (ts.isSpreadElement(a) && isName(a.expression)))
        ) {
          found = true;
          return;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    return found;
  };

  /**
   * The declarations of an overloaded function or method that has an implementation in source:
   * its signatures and the implementation. Any other declaration stands alone.
   */
  const overloadsOf = (declaration: ts.Node): readonly ts.Node[] => {
    if (!(ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration))) return [declaration];
    if (declaration.name === undefined) return [declaration];
    const overloads = host
      .declarationsOf(declaration.name)
      .filter(
        (d) =>
          (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) &&
          d.kind === declaration.kind &&
          d.parent === declaration.parent,
      );
    const implemented = overloads.some(
      (d) => (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) && d.body !== undefined,
    );
    return implemented && overloads.length > 1 ? overloads : [declaration];
  };

  /**
   * What calling a resolved declaration can throw. A call to an overload signature runs the
   * implementation. In a `pure` file its body is scanned, and the `@throws` of the signatures and
   * of the implementation are not read, as for any function of a `pure` file with a body. Outside
   * `pure` files the body is not scanned: the `@throws` of every signature and of the
   * implementation count, whichever signature the call resolves to.
   */
  const throwsOfDeclaration = (resolved: ts.Node): ThrownSet => {
    const out: ThrownSet = new Map();
    const declaration =
      isPureSource(resolved) && (ts.isFunctionDeclaration(resolved) || ts.isMethodDeclaration(resolved))
        ? (implementationOf(resolved) ?? resolved)
        : resolved;
    // Calling a generator only creates it: its body, and what it throws, runs as it is iterated.
    if (isGenerator(declaration)) return out;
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
    for (const overload of overloadsOf(declaration)) addNames(out, documentedThrows(overload));
    addNames(out, packageThrows(declaration));
    return out;
  };

  /** The table's entry for a call to a global or a primitive method, by name only. */
  const builtinEntry = (node: ts.CallExpression | ts.NewExpression): { key: string; names: readonly string[] } => {
    const callee = node.expression;
    const isNew = ts.isNewExpression(node);
    const lookup = (key: string): { key: string; names: readonly string[] } => ({
      key,
      names: BUILTIN_THROWS.get(key) ?? [],
    });
    if (ts.isIdentifier(callee) && host.isAmbient(callee)) {
      const key = isNew ? `new ${callee.text}` : callee.text;
      return lookup(key);
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const root = callee.expression;
      if (ts.isIdentifier(root) && host.isAmbient(root)) {
        const found = lookup(`${root.text}.${callee.name.text}`);
        if (found.names.length > 0) return found;
      }
      const receiver = host.typeToString(root);
      const primitive =
        receiver === "string" || /^".*"$/.test(receiver) ? "string" : receiver === "number" ? "number" : "";
      if (primitive !== "") return lookup(`${primitive}.${callee.name.text}`);
    }
    return { key: "", names: [] };
  };

  /**
   * The built-in errors a call can throw. The arguments clear an entry when they show the call
   * cannot throw (`builtinArgumentsSafe`); otherwise the table's names stand.
   */
  const builtinThrows = (node: ts.CallExpression | ts.NewExpression): readonly string[] => {
    const { key, names } = builtinEntry(node);
    if (names.length === 0) return names;
    return builtinArgumentsSafe(key, node.arguments ?? []) ? [] : names;
  };

  /**
   * Whether the arguments of a call to a table entry rule its error out. Kept to forms read off
   * the code without data flow: literals, `.length` of a string or array, a `const` bound to one,
   * and for `repeat` a difference `a - b` under a guard that `a >= b` or `a > b` (a ternary or
   * `if` around it, or an earlier `if (…) return` in the same block). A guard is trusted on its
   * comparison: `Infinity` or `NaN` operands are not followed. For `JSON.stringify`, the types of
   * the value and the replacer decide.
   */
  const builtinArgumentsSafe = (key: string, args: readonly ts.Expression[]): boolean => {
    const first = args[0];
    switch (key) {
      case "string.repeat":
        return first === undefined || isCount(first, true);
      case "new Array":
        // With other than one argument, or one that is not a number, `new Array` lists its arguments.
        return args.length !== 1 || first === undefined || !mayBeNumber(first) || isCount(first, false);
      case "number.toFixed":
        return first === undefined || literalIn(first, 0, 100);
      case "number.toPrecision":
        return first === undefined || literalIn(first, 1, 100);
      case "JSON.stringify":
        // A BigInt or a cycle in the value throws; a replacer function can return either.
        return (first === undefined || holdsNoObject(first)) && (args[1] === undefined || !mayBeCallable(args[1]));
      default:
        return false;
    }
  };

  /** The constituents of an expression's type: the members of a union, or the type itself. */
  const constituents = (expression: ts.Expression): readonly ts.Type[] => {
    const type = host.typeOf(expression);
    return type.isUnion() ? type.types : [type];
  };

  /**
   * Whether every value of an expression's type is a primitive other than a BigInt: strings,
   * numbers, booleans, enums, `null`, `undefined` and their literals (`never` has no value).
   * An object type is never taken as safe, since a value of it can carry more properties than it
   * names.
   */
  const holdsNoObject = (expression: ts.Expression): boolean => {
    const safe =
      ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.EnumLike |
      ts.TypeFlags.Null |
      ts.TypeFlags.Undefined |
      ts.TypeFlags.Void |
      ts.TypeFlags.Never;
    return constituents(expression).every((t) => (t.flags & safe) !== 0);
  };

  const mayBeCallable = (expression: ts.Expression): boolean =>
    constituents(expression).some(
      (t) =>
        (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !== 0 ||
        t.getCallSignatures().length > 0,
    );

  const mayBeNumber = (expression: ts.Expression): boolean => {
    const type = host.typeOf(expression);
    const flags = ts.TypeFlags.NumberLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter;
    return type.isUnion() ? type.types.some((t) => (t.flags & flags) !== 0) : (type.flags & flags) !== 0;
  };

  const literalIn = (expression: ts.Expression, min: number, max: number): boolean => {
    const e = unparenthesized(expression);
    if (!ts.isNumericLiteral(e)) return false;
    const value = Number(e.text);
    return Number.isInteger(value) && value >= min && value <= max;
  };

  /** Whether an expression is a valid count: a non-negative integer below 2^32. */
  const isCount = (expression: ts.Expression, guardedDifference: boolean, depth = 0): boolean => {
    const e = unparenthesized(expression);
    if (ts.isNumericLiteral(e)) return literalIn(e, 0, 2 ** 32 - 1);
    if (ts.isPropertyAccessExpression(e) && e.name.text === "length") {
      const type = host.typeOf(e.expression);
      return (
        (type.flags & ts.TypeFlags.StringLike) !== 0 ||
        host.checker.isArrayLikeType(type) ||
        (type.isUnion() && type.types.every((t) => (t.flags & ts.TypeFlags.StringLike) !== 0))
      );
    }
    if (ts.isIdentifier(e) && depth < 3) {
      const declaration = host.declarationsOf(e)[0];
      if (
        declaration !== undefined &&
        ts.isVariableDeclaration(declaration) &&
        declaration.initializer !== undefined &&
        ts.isVariableDeclarationList(declaration.parent) &&
        (declaration.parent.flags & ts.NodeFlags.Const) !== 0
      )
        return isCount(declaration.initializer, guardedDifference, depth + 1);
      return false;
    }
    if (guardedDifference && ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.MinusToken)
      return guardedNonNegative(e, e.left, e.right);
    return false;
  };

  /** Whether a guard around `at` establishes `left >= right`. */
  const guardedNonNegative = (at: ts.Node, left: ts.Expression, right: ts.Expression): boolean => {
    const same = (a: ts.Expression, b: ts.Expression): boolean =>
      unparenthesized(a).getText() === unparenthesized(b).getText();
    /** Whether `condition` being `holds` gives `left >= right`. */
    const gives = (condition: ts.Expression, holds: boolean): boolean => {
      const c = unparenthesized(condition);
      if (!ts.isBinaryExpression(c)) return false;
      const op = c.operatorToken.kind;
      const greater = op === ts.SyntaxKind.GreaterThanToken || op === ts.SyntaxKind.GreaterThanEqualsToken;
      const less = op === ts.SyntaxKind.LessThanToken || op === ts.SyntaxKind.LessThanEqualsToken;
      if (!greater && !less) return false;
      // Normalize to `big OP small` meaning `big >= small` when it holds.
      const [big, small] = greater === holds ? [c.left, c.right] : [c.right, c.left];
      return same(big, left) && same(small, right);
    };
    let child: ts.Node = at;
    for (let node = at.parent; node !== undefined && !ts.isFunctionLike(node); child = node, node = node.parent) {
      if (ts.isConditionalExpression(node)) {
        if (child === node.whenTrue && gives(node.condition, true)) return true;
        if (child === node.whenFalse && gives(node.condition, false)) return true;
      }
      if (ts.isIfStatement(node)) {
        if (child === node.thenStatement && gives(node.expression, true)) return true;
        if (child === node.elseStatement && gives(node.expression, false)) return true;
      }
      if (ts.isBlock(node) || ts.isSourceFile(node)) {
        // An earlier `if (cond) return …` (or throw) without `else`: what follows runs when cond fails.
        for (const statement of node.statements) {
          if (statement === child) break;
          if (
            ts.isIfStatement(statement) &&
            statement.elseStatement === undefined &&
            exits(statement.thenStatement) &&
            gives(statement.expression, false)
          )
            return true;
        }
      }
    }
    return false;
  };

  const exits = (statement: ts.Statement): boolean => {
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
    if (ts.isBlock(statement)) {
      const last = statement.statements[statement.statements.length - 1];
      return last !== undefined && exits(last);
    }
    return false;
  };

  const scanCall = (node: ts.CallExpression | ts.NewExpression, set: ThrownSet): void => {
    addNames(set, builtinThrows(node), node);
    // The table speaks for the calls it names (see `BUILTIN_THROWS`).
    if (builtinEntry(node).names.length > 0) return;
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
      // A function expression runs here only when it is passed to a call that runs it
      // (`items.map(x => …)`); one stored or returned runs when its holder is called, which is
      // followed by name.
      if (
        node !== root &&
        (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
        !(
          ts.isCallExpression(node.parent) &&
          node.parent.arguments.some((a) => a === node) &&
          runsAtCall(node.parent, node)
        )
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
