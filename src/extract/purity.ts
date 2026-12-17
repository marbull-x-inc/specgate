import ts from "typescript";
import type { Config } from "../config/schema.ts";
import type { Unit } from "../ir/schema.ts";
import { absoluteFrom, relativeTo } from "../util/paths.ts";
import { lineOf, type ProgramHost } from "./program.ts";
import { builtinName, fileClassifier, packageName } from "./structure.ts";

/**
 * Anti-patterns in `pure` files (design 0005, phase 2).
 *
 * @remarks
 * Every node of a `pure` file is checked, not only unit bodies, so module-level code counts too.
 * Globals are matched only when no binding of the project shadows them (`ProgramHost.isAmbient`):
 * a local `const fetch = …` or a parameter named `clock` is an injected value, not a global.
 * Each violation names the expression as written, so `@acceptFinding <rule> "<expression>" <reason>`
 * on the enclosing unit accepts it.
 */
export type PurityRuleId =
  | "pure-clock"
  | "pure-locale"
  | "pure-random"
  | "pure-env"
  | "pure-io-global"
  | "pure-timer"
  | "pure-log"
  | "pure-module-state"
  | "pure-hidden-injection"
  | "pure-param-mutation"
  | "pure-instance-mutation"
  | "pure-react-hook"
  | "throw-non-error"
  | "call-unresolved";

export interface PurityViolation {
  rule: PurityRuleId;
  file: string;
  line: number;
  /** The expression as written, quoted by the finding. */
  expression: string;
  /** Why it is a violation, when the rule has more than one reason. */
  detail?: string;
  /** The unit whose lines hold the violation; absent at module level outside every unit. */
  unit?: string;
}

/** Property paths on globals, by rule. A longer access (`process.env.PORT`) is reported at its prefix. */
const AMBIENT_PATHS: ReadonlyArray<readonly [string, PurityRuleId]> = [
  ["Date.now", "pure-clock"],
  ["performance.now", "pure-clock"],
  ["process.hrtime", "pure-clock"],
  ["Temporal.Now", "pure-clock"],
  ["Math.random", "pure-random"],
  ["crypto.randomUUID", "pure-random"],
  ["crypto.getRandomValues", "pure-random"],
  ["process.env", "pure-env"],
  ["process.argv", "pure-env"],
  ["process.cwd", "pure-env"],
  ["import.meta.env", "pure-env"],
  ["Bun.env", "pure-env"],
  ["Deno.env", "pure-env"],
];

/** Globals that are I/O, timers or logging wherever they are referenced. */
const AMBIENT_NAMES: ReadonlyMap<string, PurityRuleId> = new Map<string, PurityRuleId>([
  ...[
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "localStorage",
    "sessionStorage",
    "indexedDB",
    "document",
    "window",
    "navigator",
  ].map((n): [string, PurityRuleId] => [n, "pure-io-global"]),
  ...["setTimeout", "setInterval", "setImmediate", "queueMicrotask", "requestAnimationFrame"].map(
    (n): [string, PurityRuleId] => [n, "pure-timer"],
  ),
  ["console", "pure-log"],
]);

/** Exports of `node:crypto` that produce random values. */
const CRYPTO_RANDOM: ReadonlySet<string> = new Set([
  "randomUUID",
  "randomBytes",
  "randomInt",
  "randomFill",
  "randomFillSync",
  "getRandomValues",
]);

/** `Date` methods that read or write local time (the time zone of the machine). */
const LOCAL_DATE_METHODS: ReadonlySet<string> = new Set([
  "getFullYear",
  "getYear",
  "getMonth",
  "getDate",
  "getDay",
  "getHours",
  "getMinutes",
  "getTimezoneOffset",
  "setFullYear",
  "setYear",
  "setMonth",
  "setDate",
  "setHours",
  "setMinutes",
  "toString",
  "toDateString",
  "toTimeString",
]);

const LOCALE_METHODS: ReadonlySet<string> = new Set(["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]);

/** `Intl` constructors that take a locale; `DateTimeFormat` also needs `timeZone`. */
const INTL_CONSTRUCTORS: ReadonlySet<string> = new Set([
  "DateTimeFormat",
  "NumberFormat",
  "Collator",
  "PluralRules",
  "RelativeTimeFormat",
  "ListFormat",
  "Segmenter",
  "DisplayNames",
  "DurationFormat",
]);

/**
 * Packages whose `use*` exports are hooks: React, `react-dom` (`useFormStatus`) and Preact, whose
 * `preact/hooks` and `preact/compat` follow the same model. `@types/react` counts as `react`.
 */
const HOOK_PACKAGES: ReadonlySet<string> = new Set(["react", "react-dom", "preact"]);
/** `use`, `useState`, `useId`; not `user` or `usage`. */
const HOOK_NAME = /^use(?:[A-Z0-9]|$)/;

const ARRAY_MUTATORS: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);
const COLLECTION_MUTATORS: ReadonlySet<string> = new Set(["set", "add", "delete", "clear"]);

/** Top-level statements a `pure` module may hold: declarations, nothing that runs. */
function isDeclarationStatement(statement: ts.Statement): boolean {
  return (
    ts.isImportDeclaration(statement) ||
    ts.isImportEqualsDeclaration(statement) ||
    ts.isExportDeclaration(statement) ||
    ts.isExportAssignment(statement) ||
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement) ||
    ts.isVariableStatement(statement) ||
    ts.isEmptyStatement(statement) ||
    (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) // a directive
  );
}

/** Whether an identifier is read as a value here, rather than naming a declaration or a property. */
function isReference(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;
  if (ts.isQualifiedName(parent)) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if ("name" in parent && parent.name === id) return false;
  return true;
}

function isThis(node: ts.Node): node is ts.ThisExpression {
  return node.kind === ts.SyntaxKind.ThisKeyword;
}

/** `a.b[c].d` → `a`; `this.x.y` → `this`. */
function rootIdentifier(expression: ts.Expression): ts.Identifier | ts.ThisExpression | undefined {
  let current: ts.Expression = expression;
  for (;;) {
    if (ts.isIdentifier(current) || isThis(current)) return current;
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) current = current.expression;
    else if (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current)) current = current.expression;
    else return undefined;
  }
}

/** A date string read in local time: anything but a bare ISO date or a date-time with an offset. */
function isLocalDateString(text: string): boolean {
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(text)) return false; // ISO date only: UTC by the spec
  return !/(Z|[+-]\d{2}:?\d{2})$/i.test(text.trim());
}

function givesLocale(argument: ts.Expression | undefined): boolean {
  return argument !== undefined && !(ts.isIdentifier(argument) && argument.text === "undefined");
}

export function extractPurity(
  host: ProgramHost,
  config: Config,
  pureFiles: readonly string[],
  units: readonly Unit[],
  portNames: ReadonlySet<string>,
): PurityViolation[] {
  const pure = config.pure;
  const randomModules = new Set(pure.random);
  const logModules = new Set(pure.log);
  const locators = new Set(pure.locators);
  const out: PurityViolation[] = [];
  const classOf = fileClassifier(config);
  const hookCallers = functionsReachingHooks(
    host,
    pureFiles.flatMap((file) => host.program.getSourceFile(absoluteFrom(config.root, file)) ?? []),
    (sf) => {
      if (sf.isDeclarationFile || sf.fileName.includes("/node_modules/")) return false;
      const path = relativeTo(config.root, sf.fileName);
      return !path.startsWith("../") && classOf(path) === "pure";
    },
  );

  for (const file of pureFiles) {
    const sf = host.program.getSourceFile(absoluteFrom(config.root, file));
    if (sf === undefined) continue;
    const unitsHere = units.filter((u) => u.file === file).sort((a, b) => a.endLine - a.line - (b.endLine - b.line));
    const report = (rule: PurityRuleId, node: ts.Node, expression: string, detail?: string): void => {
      const line = lineOf(sf, node.getStart(sf));
      const unit = unitsHere.find((u) => u.line <= line && line <= u.endLine)?.id;
      out.push({
        rule,
        file,
        line,
        expression: oneLine(expression),
        ...(detail !== undefined ? { detail } : {}),
        ...(unit !== undefined ? { unit } : {}),
      });
    };
    const ambient = (id: ts.Identifier): boolean => host.isAmbient(id);
    /** `Date.now` for an access on an unshadowed global; `import.meta.env` too. */
    const ambientPath = (expression: ts.Expression): string | undefined => {
      if (ts.isIdentifier(expression)) return ambient(expression) ? expression.text : undefined;
      if (ts.isMetaProperty(expression)) return expression.getText(sf);
      if (ts.isPropertyAccessExpression(expression)) {
        const base = ambientPath(expression.expression);
        return base === undefined ? undefined : `${base}.${expression.name.text}`;
      }
      return undefined;
    };
    const isTopLevelBinding = (id: ts.Identifier): boolean =>
      host
        .declarationsOf(id)
        .some(
          (d) =>
            ts.isVariableDeclaration(d) &&
            d.getSourceFile() === sf &&
            ts.isVariableDeclarationList(d.parent) &&
            ts.isVariableStatement(d.parent.parent) &&
            d.parent.parent.parent === sf,
        );
    const typeText = (node: ts.Node): string => host.typeToString(node);
    /**
     * Whether options always carry a `timeZone`: written in an object literal, spread into one,
     * held by a `const` whose initializer carries it, or required by the options' type (a
     * `reduce` seed, a function result). An optional `timeZone`, or one that may be
     * `undefined`, does not count: the zone may still be the machine's.
     */
    const hasTimeZoneOption = (options: ts.Expression | undefined, depth = 0): boolean => {
      if (options === undefined || depth > 8) return false;
      let expression = options;
      while (ts.isParenthesizedExpression(expression) || ts.isSatisfiesExpression(expression))
        expression = expression.expression;
      if (ts.isObjectLiteralExpression(expression)) {
        const written = expression.properties.some(
          (p) =>
            (ts.isSpreadAssignment(p) && hasTimeZoneOption(p.expression, depth + 1)) ||
            (p.name !== undefined &&
              (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
              p.name.text === "timeZone"),
        );
        if (written) return true;
      }
      if (ts.isIdentifier(expression)) {
        const initializers = host
          .declarationsOf(expression)
          .flatMap((d) =>
            ts.isVariableDeclaration(d) &&
            d.initializer !== undefined &&
            ts.isVariableDeclarationList(d.parent) &&
            (ts.getCombinedNodeFlags(d.parent) & ts.NodeFlags.Const) !== 0
              ? [d.initializer]
              : [],
          );
        if (initializers.length > 0 && initializers.every((init) => hasTimeZoneOption(init, depth + 1))) return true;
      }
      return requiresTimeZone(host.typeOf(expression));
    };
    const requiresTimeZone = (type: ts.Type): boolean => {
      const members = type.isUnion() ? type.types : [type];
      return members.every((member) => {
        const property = member.getProperty("timeZone");
        if (property === undefined || (property.flags & ts.SymbolFlags.Optional) !== 0) return false;
        const valueType = host.checker.getTypeOfSymbol(property);
        const values = valueType.isUnion() ? valueType.types : [valueType];
        return !values.some(
          (v) => (v.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0,
        );
      });
    };
    /** The parameter an identifier names, when it names one (destructured names included). */
    const parameterOf = (id: ts.Identifier): ts.ParameterDeclaration | undefined => {
      for (const d of host.declarationsOf(id)) {
        let current: ts.Node = d;
        while (ts.isBindingElement(current) || ts.isObjectBindingPattern(current) || ts.isArrayBindingPattern(current))
          current = current.parent;
        if (ts.isParameter(current) && current.getSourceFile() === sf) return current;
      }
      return undefined;
    };
    /** `rebinds`: an assignment or `++`, which on a bare name changes the binding, not the value. */
    const reportStateChange = (target: ts.Expression, at: ts.Node, rebinds = false): void => {
      const root = rootIdentifier(target);
      if (root === undefined) return;
      if (!ts.isIdentifier(root)) {
        if (!inConstructor(root))
          report("pure-instance-mutation", at, at.getText(sf), "changes the instance outside its constructor");
        return;
      }
      if (isTopLevelBinding(root)) {
        // A top-level statement that is not a declaration is already reported as running on import.
        if (!inImportStatement(at))
          report("pure-module-state", at, at.getText(sf), `changes the module-level \`${root.text}\``);
      }
      // Rebinding the parameter itself changes nothing the caller holds.
      else if (!(rebinds && root === target) && parameterOf(root) !== undefined)
        report("pure-param-mutation", at, at.getText(sf), `changes the caller's \`${root.text}\``);
    };

    // Module level: bindings that can change, and statements that run on import.
    for (const statement of sf.statements) {
      if (!isDeclarationStatement(statement)) {
        report("pure-module-state", statement, statement.getText(sf), "runs when the module is imported");
      } else if (
        ts.isVariableStatement(statement) &&
        (ts.getCombinedNodeFlags(statement.declarationList) & ts.NodeFlags.Const) === 0
      ) {
        for (const d of statement.declarationList.declarations)
          report("pure-module-state", d, d.name.getText(sf), "a module-level binding that can be reassigned");
      }
    }

    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
      if (ts.isImportDeclaration(node)) {
        importViolations(node);
        return;
      }

      if (ts.isPropertyAccessExpression(node) || ts.isMetaProperty(node)) {
        const path = ambientPath(node);
        const hit = path === undefined ? undefined : AMBIENT_PATHS.find(([p]) => p === path);
        if (hit !== undefined) report(hit[1], node, path ?? hit[0]);
        if (ts.isPropertyAccessExpression(node) && path?.startsWith("globalThis.")) {
          const rule = AMBIENT_NAMES.get(node.name.text);
          if (rule !== undefined) report(rule, node, path);
        }
      }

      // `typeof x !== "undefined"` only asks whether the global exists; it does not use it.
      const isTypeofOperand =
        ts.isIdentifier(node) && ts.isTypeOfExpression(node.parent) && node.parent.expression === node;
      if (ts.isIdentifier(node) && isReference(node) && !isTypeofOperand) {
        const rule = AMBIENT_NAMES.get(node.text);
        if (rule !== undefined && ambient(node)) {
          const shown =
            ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node ? node.parent : node;
          report(rule, node, shown.getText(sf));
        }
      }

      if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
        callViolations(node);
        // `import()` and `super()` resolve differently; the I/O rules cover dynamic imports.
        const special =
          node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.kind === ts.SyntaxKind.SuperKeyword;
        if (!special && !host.callResolved(node))
          report(
            "call-unresolved",
            node,
            node.expression.getText(sf),
            "calls through `any`, so what it does and throws is unknown",
          );
      }

      if (ts.isThrowStatement(node) && host.thrownKind(node.expression) === "other")
        report("throw-non-error", node, node.expression.getText(sf));

      if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind))
        reportStateChange(node.left, node, true);
      if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
      )
        reportStateChange(node.operand, node, true);
      if (ts.isDeleteExpression(node)) reportStateChange(node.expression, node);

      if (ts.isParameter(node) && node.initializer !== undefined) hiddenInjection(node, node.initializer);

      ts.forEachChild(node, visit);
    };

    const callViolations = (node: ts.CallExpression | ts.NewExpression): void => {
      const callee = node.expression;
      const args = node.arguments ?? [];
      const isNew = ts.isNewExpression(node);
      // Clock: `new Date()` and `Date()` read now; `new Date(y, m, …)` and date strings read local time.
      if (ts.isIdentifier(callee) && callee.text === "Date" && ambient(callee)) {
        if (!isNew || args.length === 0) report("pure-clock", node, node.getText(sf));
        else if (args.length >= 2)
          report("pure-locale", node, node.getText(sf), "builds a date in the local time zone");
        else if (args[0] !== undefined && ts.isStringLiteralLike(args[0]) && isLocalDateString(args[0].text))
          report(
            "pure-locale",
            node,
            node.getText(sf),
            "parses a date string without an offset in the local time zone",
          );
      }
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const path = ambientPath(callee);
        if (
          path === "Date.parse" &&
          args[0] !== undefined &&
          ts.isStringLiteralLike(args[0]) &&
          isLocalDateString(args[0].text)
        )
          report(
            "pure-locale",
            node,
            node.getText(sf),
            "parses a date string without an offset in the local time zone",
          );
        if (path?.startsWith("Intl.") && INTL_CONSTRUCTORS.has(method)) {
          const needsZone = method === "DateTimeFormat";
          if (!givesLocale(args[0]) || (needsZone && !hasTimeZoneOption(args[1])))
            report(
              "pure-locale",
              node,
              node.getText(sf),
              needsZone ? "needs an explicit locale and timeZone" : "needs an explicit locale",
            );
        }
        if (path === undefined) {
          const receiverIsDate = typeText(callee.expression) === "Date";
          if (receiverIsDate && LOCAL_DATE_METHODS.has(method))
            report("pure-locale", node, node.getText(sf), "reads or writes local time");
          if (LOCALE_METHODS.has(method)) {
            const needsZone = receiverIsDate || method !== "toLocaleString";
            if (!givesLocale(args[0]) || (needsZone && !hasTimeZoneOption(args[1])))
              report(
                "pure-locale",
                node,
                node.getText(sf),
                needsZone ? "needs an explicit locale and timeZone" : "needs an explicit locale",
              );
          }
          if (method === "localeCompare" && args.length < 2)
            report("pure-locale", node, node.getText(sf), "needs an explicit locale");
          // State: mutating a module-level array or collection.
          const receiverType = typeText(callee.expression);
          const isArray = /\[\]$/.test(receiverType) || /^Array</.test(receiverType);
          const isCollection = /^(Map|Set|WeakMap|WeakSet)</.test(receiverType);
          if ((isArray && ARRAY_MUTATORS.has(method)) || (isCollection && COLLECTION_MUTATORS.has(method)))
            reportStateChange(callee.expression, node);
        }
        if (path === "Object.assign" && args[0] !== undefined) reportStateChange(args[0], node);
      }
      // Hooks: a call that runs only while React renders a component.
      if (ts.isCallExpression(node)) {
        const hook = frameworkHookOf(host, node);
        const callee = host.calleeOf(node);
        if (hook !== undefined)
          report(
            "pure-react-hook",
            node,
            node.expression.getText(sf),
            `calls the hook \`${hook}\`, which runs only while React renders a component`,
          );
        else if (callee !== undefined && hookCallers.has(implementationOf(host, callee)))
          report(
            "pure-react-hook",
            node,
            node.expression.getText(sf),
            `calls \`${node.expression.getText(sf)}\`, which calls a React hook`,
          );
      }
      // Locators: a call that fetches an implementation from a container.
      const calleeText = callee.getText(sf);
      const calleeName = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isIdentifier(callee)
          ? callee.text
          : "";
      if (locators.has(calleeText) || locators.has(calleeName))
        report("pure-hidden-injection", node, calleeText, "fetches an implementation instead of receiving it");
    };

    const hiddenInjection = (param: ts.ParameterDeclaration, initializer: ts.Expression): void => {
      if (!ts.isNewExpression(initializer) && !ts.isCallExpression(initializer)) return;
      const typeName =
        param.type !== undefined && ts.isTypeReferenceNode(param.type)
          ? param.type.typeName.getText(sf)
          : typeText(param);
      if (portNames.has(typeName))
        report(
          "pure-hidden-injection",
          param,
          param.getText(sf),
          `builds a default \`${typeName}\` instead of receiving one from the caller`,
        );
    };

    const importViolations = (node: ts.ImportDeclaration): void => {
      if (!ts.isStringLiteral(node.moduleSpecifier)) return;
      const clause = node.importClause;
      if (clause?.isTypeOnly) return;
      const specifier = node.moduleSpecifier.text;
      const names = [specifier, packageName(specifier)];
      if (names.some((n) => randomModules.has(n)))
        report("pure-random", node, specifier, "generates ids or random values");
      if (names.some((n) => logModules.has(n))) report("pure-log", node, specifier);
      if (builtinName(specifier) === "node:crypto" && clause !== undefined) {
        const bindings = clause.namedBindings;
        if (clause.name !== undefined || (bindings !== undefined && ts.isNamespaceImport(bindings)))
          report("pure-random", node, specifier, "gives access to random values");
        else if (bindings !== undefined)
          for (const element of bindings.elements) {
            const imported = (element.propertyName ?? element.name).text;
            if (!element.isTypeOnly && CRYPTO_RANDOM.has(imported)) report("pure-random", element, imported);
          }
      }
    };

    visit(sf);
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
}

/** The package a file under `node_modules` belongs to; `@types/foo` is `foo`, `@types/a__b` is `@a/b`. */
function packageOfFile(fileName: string): string | undefined {
  const normalized = fileName.replaceAll("\\", "/");
  const marker = "/node_modules/";
  const at = normalized.lastIndexOf(marker);
  if (at < 0) return undefined;
  const name = packageName(normalized.slice(at + marker.length));
  if (!name.startsWith("@types/")) return name;
  const bare = name.slice("@types/".length);
  return bare.includes("__") ? `@${bare.replace("__", "/")}` : bare;
}

/**
 * The hook a call reaches when the checker resolves it to a `use*` export of a package in
 * `HOOK_PACKAGES`; decided from the declaration, so a local `useX` or another package's `useX`
 * is not one.
 */
function frameworkHookOf(host: ProgramHost, call: ts.CallExpression): string | undefined {
  const declaration = host.calleeOf(call);
  if (declaration === undefined) return undefined;
  const file = declaration.getSourceFile();
  if (!file.isDeclarationFile) return undefined;
  const pkg = packageOfFile(file.fileName);
  if (pkg === undefined || !HOOK_PACKAGES.has(pkg)) return undefined;
  const name = ts.getNameOfDeclaration(declaration);
  return name !== undefined && ts.isIdentifier(name) && HOOK_NAME.test(name.text) ? name.text : undefined;
}

/**
 * The declaration with the body of an overloaded function or method, for a call the checker
 * resolved to one of its signatures; any other declaration itself.
 */
function implementationOf(host: ProgramHost, declaration: ts.Node): ts.Node {
  if (!(ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration))) return declaration;
  if (declaration.body !== undefined || declaration.name === undefined) return declaration;
  return (
    host
      .declarationsOf(declaration.name)
      .find(
        (d) =>
          (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) &&
          d.parent === declaration.parent &&
          d.body !== undefined,
      ) ?? declaration
  );
}

/** The function, method or arrow function whose body holds `node`; undefined at module level. */
function enclosingFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent)
    if (ts.isFunctionLike(current)) return current;
  return undefined;
}

/**
 * Functions that call a hook, directly or through other functions (a custom hook built on
 * `useState`, and the hooks built on that one), found from the calls in `files`. A callee is
 * followed into its file when `follows` accepts that file: a project file of class `pure`,
 * whether or not it is in the surface, since a `pure` file may import it without a finding. The
 * walk reads only files reached that way, not the whole program. The nodes are the declarations
 * `ProgramHost.calleeOf` returns for calls to them, the implementation for an overloaded one.
 */
function functionsReachingHooks(
  host: ProgramHost,
  files: readonly ts.SourceFile[],
  follows: (sf: ts.SourceFile) => boolean,
): ReadonlySet<ts.Node> {
  const reaching = new Set<ts.Node>();
  const edges: Array<readonly [ts.Node, ts.Node]> = [];
  const queued = new Set<ts.SourceFile>(files);
  const queue = [...files];
  for (let sf = queue.pop(); sf !== undefined; sf = queue.pop()) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const caller = enclosingFunction(node);
        if (caller !== undefined) {
          const resolved = host.calleeOf(node);
          if (frameworkHookOf(host, node) !== undefined) reaching.add(caller);
          else if (resolved !== undefined) {
            const callee = implementationOf(host, resolved);
            const target = callee.getSourceFile();
            if (!queued.has(target) && follows(target)) {
              queued.add(target);
              queue.push(target);
            }
            if (queued.has(target)) edges.push([caller, callee]);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const [caller, callee] of edges)
      if (reaching.has(callee) && !reaching.has(caller)) {
        reaching.add(caller);
        changed = true;
      }
  }
  return reaching;
}

/** The first line of a multi-line expression, with "…" when the rest is cut. */
function oneLine(text: string): string {
  const [first = "", ...rest] = text.split("\n");
  return rest.length > 0 ? `${first.trimEnd()} …` : first;
}

/**
 * Whether `node` runs as part of a top-level statement that is not a declaration (those are
 * reported whole). The search stops at a function body: code in a function the statement defines
 * (a listener an IIFE registers) runs later, and its changes are reported on their own.
 */
function inImportStatement(node: ts.Node): boolean {
  let current = node;
  while (!ts.isSourceFile(current.parent)) {
    current = current.parent;
    if (ts.isFunctionLike(current)) return false;
  }
  return ts.isStatement(current) && !isDeclarationStatement(current);
}

/** Whether `this` here is the instance a constructor is building (arrow functions see through). */
function inConstructor(node: ts.Node): boolean {
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
    if (ts.isConstructorDeclaration(current)) return true;
    if (ts.isFunctionLike(current) && !ts.isArrowFunction(current)) return false;
    if (ts.isPropertyDeclaration(current) || ts.isClassStaticBlockDeclaration(current)) return true;
  }
  return false;
}

function isAssignment(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}
