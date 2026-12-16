import ts from "typescript";
import type { Config } from "../config/schema.ts";
import { relativeTo } from "../util/paths.ts";
import type { ExceptionUnit } from "./exceptions.ts";
import { docCommentOf, lineOf, type ProgramHost } from "./program.ts";
import { fileClassifier } from "./structure.ts";
import type { ExtractedUnit } from "./surface.ts";
import { type ParsedDoc, parseDocComment, type TSDocParser } from "./tsdoc-parser.ts";

/**
 * The side effects of each unit of a `pure` file (design 0005, phase 5).
 *
 * @remarks
 * A side effect is a call to a `@command` method of a `@port` interface. The unit's set names the
 * port bindings those calls go through, as written at the call (`orders`, `deps.orders`; `this.`
 * dropped), reached directly or through functions of `pure` files, whose parameters are mapped to
 * the caller's arguments. `@sideEffect` declares the set with code spans. A partial side effect is
 * a path on which a command runs and then an error can leave the unit (the escape points of
 * phase 4), outside the callback of a `sideEffects.transactions` method.
 */
export interface SideEffectUnit {
  id: string;
  file: string;
  line: number;
  /** Port bindings with a reached `@command`, sorted. */
  computed: string[];
  /** Code spans of `@sideEffect` blocks; `undefined` when the unit has none. */
  declared: string[] | undefined;
  /** A command followed, on some path, by a point where an error can leave the unit. */
  partial: Array<{ command: string; commandLine: number; escape: string; escapeLine: number }>;
}

interface Command {
  /** Binding in the scanned function's own terms. */
  binding: string;
  /** The call in the scanned function that reaches it. */
  at: ts.CallExpression;
}

/** `this.orders` → `orders`; anything but a property chain on a name or `this` → undefined. */
function bindingOf(expression: ts.Expression): string | undefined {
  const text = expression.getText().replace(/\s+/g, "");
  if (!/^(this\.)?[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(text)) return undefined;
  return text.startsWith("this.") ? text.slice("this.".length) : text;
}

function bodyOf(declaration: ts.Node): ts.Node | undefined {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration) ||
    ts.isConstructorDeclaration(declaration) ||
    ts.isFunctionExpression(declaration) ||
    ts.isArrowFunction(declaration)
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

function parametersOf(declaration: ts.Node): readonly ts.ParameterDeclaration[] {
  if (ts.isFunctionLike(declaration)) return declaration.parameters;
  if (
    (ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)) &&
    declaration.initializer !== undefined &&
    ts.isFunctionLike(declaration.initializer)
  )
    return declaration.initializer.parameters;
  return [];
}

/** Whether a function expression runs where it is written: it is an argument of a call. */
function isCallback(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
  return (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isCallExpression(node.parent) &&
    node.parent.arguments.some((a) => a === node)
  );
}

export function extractSideEffects(
  host: ProgramHost,
  config: Config,
  parser: TSDocParser,
  extracted: readonly ExtractedUnit[],
  exceptions: readonly ExceptionUnit[],
): SideEffectUnit[] {
  if (config.pure === undefined) return [];
  const classOf = fileClassifier(config);
  const transactions = new Set(config.sideEffects.transactions);
  const isPureSource = (node: ts.Node): boolean => {
    const sf = node.getSourceFile();
    return (
      !sf.isDeclarationFile &&
      !sf.fileName.includes("/node_modules/") &&
      classOf(relativeTo(config.root, sf.fileName)) === "pure"
    );
  };

  const docs = new Map<ts.Node, ParsedDoc | undefined>();
  const docOf = (node: ts.Node): ParsedDoc | undefined => {
    if (docs.has(node)) return docs.get(node);
    const comment = docCommentOf(node.getSourceFile(), node);
    const doc = comment ? parseDocComment(parser, comment.text, { jsdoc: config.tsdoc.jsdoc }) : undefined;
    docs.set(node, doc);
    return doc;
  };
  /** A `@command` method of a `@port` interface. */
  const isCommand = (declaration: ts.Node): boolean =>
    (ts.isMethodSignature(declaration) || ts.isPropertySignature(declaration)) &&
    ts.isInterfaceDeclaration(declaration.parent) &&
    docOf(declaration.parent)?.isPort === true &&
    docOf(declaration)?.isCommand === true;

  const calleeOf = (call: ts.CallExpression): ts.Node | undefined => host.calleeOf(call);
  const isTransaction = (call: ts.CallExpression): boolean => {
    if (transactions.size === 0) return false;
    const declaration = calleeOf(call);
    const method = ts.isPropertyAccessExpression(call.expression)
      ? call.expression.name.text
      : call.expression.getText();
    const owner =
      declaration !== undefined &&
      (ts.isInterfaceDeclaration(declaration.parent) || ts.isClassDeclaration(declaration.parent)) &&
      declaration.parent.name !== undefined
        ? declaration.parent.name.text
        : undefined;
    return transactions.has(method) || (owner !== undefined && transactions.has(`${owner}.${method}`));
  };

  const memo = new Map<ts.Node, Command[]>();
  const inProgress = new Set<ts.Node>();

  /** The commands a call reaches, in the caller's terms. */
  const commandsOfCall = (call: ts.CallExpression): Command[] => {
    const declaration = calleeOf(call);
    if (declaration === undefined) return [];
    if (isCommand(declaration) && ts.isPropertyAccessExpression(call.expression)) {
      const binding = bindingOf(call.expression.expression);
      return binding === undefined ? [] : [{ binding, at: call }];
    }
    if (!isPureSource(declaration)) return [];
    const body = bodyOf(declaration);
    if (body === undefined) return [];
    const params = parametersOf(declaration).map((p) => (ts.isIdentifier(p.name) ? p.name.text : ""));
    const sameInstance =
      ts.isPropertyAccessExpression(call.expression) && call.expression.expression.kind === ts.SyntaxKind.ThisKeyword;
    const out: Command[] = [];
    for (const c of commandsOfFunction(declaration, body)) {
      const [head = "", ...rest] = c.binding.split(".");
      const index = params.indexOf(head);
      const argument = index >= 0 ? call.arguments[index] : undefined;
      if (argument !== undefined) {
        const mapped = bindingOf(argument);
        if (mapped !== undefined) out.push({ binding: [mapped, ...rest].join("."), at: call });
      } else if (index < 0 && sameInstance) out.push({ binding: c.binding, at: call });
    }
    return out;
  };

  const commandsOfFunction = (declaration: ts.Node, body: ts.Node): Command[] => {
    const known = memo.get(declaration);
    if (known !== undefined) return known;
    if (inProgress.has(declaration)) return [];
    inProgress.add(declaration);
    const out: Command[] = [];
    const visit = (node: ts.Node): void => {
      if (node !== body && ts.isFunctionLike(node) && !isCallback(node)) return;
      if (ts.isCallExpression(node)) out.push(...commandsOfCall(node));
      ts.forEachChild(node, visit);
    };
    visit(body);
    inProgress.delete(declaration);
    memo.set(declaration, out);
    return out;
  };

  const escapesOf = new Map(exceptions.map((u) => [u.id, new Set(u.escapes)]));

  return extracted
    .filter((e) => (e.unit.kind === "function" || e.unit.kind === "method") && classOf(e.unit.file) === "pure")
    .map((e) => {
      const sf = e.sourceFile;
      const body = bodyOf(e.declaration);
      const commands = body === undefined ? [] : commandsOfFunction(e.declaration, body);
      const comment = docCommentOf(sf, e.declaration);
      const declared =
        e.doc && e.doc.sideEffects.length > 0 ? e.doc.sideEffects.flatMap((s) => s.codeSpans) : undefined;
      const partial = body === undefined ? [] : partialPaths(body, escapesOf.get(e.unit.id) ?? new Set());
      return {
        id: e.unit.id,
        file: e.unit.file,
        line: comment === undefined ? e.unit.line : lineOf(sf, comment.pos),
        computed: [...new Set(commands.map((c) => c.binding))].sort(),
        declared,
        partial: partial.map((p) => ({
          command: p.command.getText(sf).split("\n")[0] ?? "",
          commandLine: lineOf(sf, p.command.getStart(sf)),
          escape: p.escape.getText(sf).split("\n")[0] ?? "",
          escapeLine: lineOf(sf, p.escape.getStart(sf)),
        })),
      };
    });

  /**
   * Walks a body in evaluation order (children before the call or `throw` they belong to),
   * branches each on a copy of the state, loop bodies twice, and reports an escape point reached
   * after a command on the same path. Commands inside a transaction callback do not count.
   */
  function partialPaths(
    body: ts.Node,
    escapes: ReadonlySet<ts.Node>,
  ): Array<{ command: ts.CallExpression; escape: ts.Node }> {
    interface State {
      command: ts.CallExpression | undefined;
      dead: boolean;
    }
    const found = new Map<ts.Node, ts.CallExpression>();
    const join = (a: State, b: State): State => ({
      command: (a.dead ? undefined : a.command) ?? (b.dead ? undefined : b.command),
      dead: a.dead && b.dead,
    });
    const at = (node: ts.Node, state: State): void => {
      if (state.command !== undefined && escapes.has(node) && !found.has(node)) found.set(node, state.command);
    };

    const walk = (node: ts.Node, state: State): State => {
      if (state.dead) return state;
      if (node !== body && ts.isFunctionLike(node)) {
        if (!isCallback(node)) return state;
        // A transaction's callback commits or rolls back as a whole.
        if (ts.isCallExpression(node.parent) && isTransaction(node.parent)) return state;
        // Another callback runs inside the call; its `return` ends the callback, not the unit.
        const inside = walk(node.body, { ...state });
        return { command: inside.command ?? state.command, dead: false };
      }
      if (ts.isIfStatement(node)) {
        const cond = walk(node.expression, state);
        const then = walk(node.thenStatement, { ...cond });
        const other = node.elseStatement !== undefined ? walk(node.elseStatement, { ...cond }) : cond;
        return join(then, other);
      }
      if (ts.isConditionalExpression(node)) {
        const cond = walk(node.condition, state);
        return join(walk(node.whenTrue, { ...cond }), walk(node.whenFalse, { ...cond }));
      }
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      ) {
        const left = walk(node.left, state);
        return join(walk(node.right, { ...left }), left);
      }
      if (ts.isIterationStatement(node, false)) {
        let entered = { ...state };
        const header: ts.Node[] = [];
        ts.forEachChild(node, (child) => {
          if (child !== node.statement) header.push(child);
        });
        for (const h of header) entered = walk(h, entered);
        const once = walk(node.statement, { ...entered });
        const twice = walk(node.statement, { ...join(once, entered), dead: false });
        return join(join(twice, once), entered);
      }
      if (ts.isTryStatement(node)) {
        const tried = walk(node.tryBlock, { ...state });
        // A catch runs after some prefix of the try block: assume the commands in it ran.
        const reached = { command: tried.command ?? state.command, dead: false };
        const caught = node.catchClause !== undefined ? walk(node.catchClause.block, { ...reached }) : tried;
        const after = node.catchClause !== undefined ? join(tried, caught) : tried;
        if (node.finallyBlock === undefined) return after;
        // `finally` runs on every path, including those that left with a return or an error.
        const final = walk(node.finallyBlock, { command: after.command ?? reached.command, dead: false });
        return { command: final.command, dead: final.dead || after.dead };
      }
      let current = state;
      ts.forEachChild(node, (child) => {
        current = walk(child, current);
      });
      if (current.dead) return current;
      if (ts.isThrowStatement(node)) {
        at(node, current);
        return { ...current, dead: true };
      }
      if (ts.isReturnStatement(node)) return { ...current, dead: true };
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        at(node, current);
        if (ts.isCallExpression(node) && current.command === undefined) {
          // Once a transaction returns, what its callback commanded is committed.
          const committed =
            isTransaction(node) &&
            node.arguments.some((a) => isCallback(a) && commandsOfFunction(a, a.body).length > 0);
          if (committed || commandsOfCall(node).length > 0) return { ...current, command: node };
        }
      }
      return current;
    };
    walk(body, { command: undefined, dead: false });
    return [...found].map(([point, command]) => ({ command, escape: point }));
  }
}
