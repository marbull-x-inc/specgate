import { dirname, resolve } from "node:path";
import ts from "typescript";
import { fileExists } from "../util/paths.ts";

/**
 * The only module that touches the TypeScript type checker.
 *
 * @remarks
 * Public-surface detection ("is this export referenced from another module?") and identifier
 * resolution need type information, which syntax-only parsers do not provide. Keeping every
 * checker call behind this module lets the checker be swapped (for example for the native
 * TypeScript port once its API is stable) without touching extractors or rules.
 */
export interface ProgramHost {
  readonly root: string;
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  /** Project source files: not declaration files, not under node_modules. */
  readonly files: readonly ts.SourceFile[];
  typeToString(node: ts.Node): string;
  typeNodeToString(type: ts.TypeNode | undefined, fallbackNode: ts.Node): string;
  /** Names exported from a module, resolved to their local declaration nodes. */
  exportsOf(file: ts.SourceFile): Map<string, ts.Declaration[]>;
  /** Declarations the identifier ultimately refers to, following import aliases. */
  declarationsOf(node: ts.Node): ts.Declaration[];
  /** Every exported type-like name (class, interface, type alias, enum), enum member and string-literal union member in the program. */
  programTypeNames(): ReadonlySet<string>;
  /** Property and method names of the type a node has. */
  membersOf(node: ts.Node): string[];
  /** Whether a class or interface named `typeName` anywhere in the program declares a public member `member`. */
  hasPublicMember(typeName: string, member: string): boolean;
  /**
   * Where an import specifier written in `fromFile` resolves, with the program's compiler
   * options (paths aliases, workspaces). `external`: resolved inside a package (node_modules).
   */
  resolveModule(specifier: string, fromFile: string): { file: string; external: boolean } | undefined;
  /**
   * Whether an identifier names something only declaration files declare (a global of the
   * standard library or of `@types/*`), or nothing at all: no binding of the project shadows it.
   */
  isAmbient(identifier: ts.Node): boolean;
  /**
   * What a thrown expression is: `error` when every type it can have carries `name` and `message`,
   * `unknown` for `any` / `unknown` (a rethrown catch binding), `other` otherwise.
   */
  thrownKind(expression: ts.Expression): "error" | "unknown" | "other";
  /** Whether the checker resolves a call to a declared signature (not a call through `any`). */
  callResolved(call: ts.CallExpression | ts.NewExpression): boolean;
  /**
   * The declaration the checker resolves a call or `new` to (the overload it picked), if any; for a
   * `new` of a class with no constructor of its own, the nearest written base constructor or the class.
   */
  calleeOf(call: ts.CallExpression | ts.NewExpression): ts.Declaration | undefined;
  /** The type of a value; for a thrown expression, the error it throws. */
  typeOf(node: ts.Node): ts.Type;
  /** The name of the class or interface a type is an instance of (`ZodError`), if it has one. */
  nameOfType(type: ts.Type): string | undefined;
  /**
   * The result of a callable, awaited: whether it is `void`, and the values a `@returns` comment
   * must name (design 0005, `doc-returns-variant`). `declaration` is the function, method or
   * method signature; `nameNode` gives the type when the declaration has no signature (a constant
   * holding a function). `undefined` when neither is callable.
   */
  resultOf(declaration: ts.Node, nameNode: ts.Node): ResultShape | undefined;
  /**
   * Exported interfaces and object type aliases of this project that a callable takes or returns:
   * through unions, intersections, arrays, `Promise` and the type arguments of library aliases
   * such as `Readonly<T>` (design 0005, `doc-type-property`).
   */
  contractTypesOf(declaration: ts.Node, nameNode: ts.Node): ContractType[];
}

/** One value a `@returns` comment must name in a code span. */
export interface ResultVariant {
  kind: "literal" | "enum" | "discriminant" | "undefined" | "null";
  /** The value as messages quote it: `ok` for the string `"ok"`, `Color.Red`, `true`, `undefined`. */
  token: string;
  /** Every code span that names it, compared exactly. */
  spellings: string[];
}

export interface ResultShape {
  /** `void` or `Promise<void>` (also `never`): nothing for `@returns` to document. */
  void: boolean;
  variants: ResultVariant[];
}

/** An object type of the contract, with the members whose doc comments are checked. */
export interface ContractType {
  name: string;
  declaration: ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
  members: readonly ts.TypeElement[];
}

function parseTsconfig(root: string, tsconfigPath: string): ts.ParsedCommandLine | undefined {
  const configPath = resolve(root, tsconfigPath);
  if (!fileExists(configPath)) return undefined;
  const host: ts.ParseConfigFileHost = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  };
  return ts.getParsedCommandLineOfConfigFile(configPath, {}, host);
}

/**
 * The options with a module resolution that finds a directory's `index.ts`.
 *
 * @remarks
 * Without `moduleResolution`, TypeScript falls back to Classic for every `module` but CommonJS,
 * Node16, NodeNext and Preserve. Classic resolves no `import "../src"` barrel, so a repository
 * whose tsconfig says `module: "ESNext"` alone (it builds with a bundler, not tsc) would link no
 * test to any unit. Such a tsconfig gets Bundler (Node10 for AMD, UMD and System, which Bundler
 * refuses); a `moduleResolution` the tsconfig writes is kept.
 */
export function withModuleResolution(options: ts.CompilerOptions): ts.CompilerOptions {
  if (options.moduleResolution !== undefined) return options;
  const module = options.module;
  if (
    module === ts.ModuleKind.CommonJS ||
    module === ts.ModuleKind.Node16 ||
    module === ts.ModuleKind.Node18 ||
    module === ts.ModuleKind.NodeNext ||
    module === ts.ModuleKind.Preserve
  )
    return options;
  // With neither set, `target` decides `module`: CommonJS below ES2015, which resolves as Node10.
  if (module === undefined && (options.target ?? ts.ScriptTarget.ES5) < ts.ScriptTarget.ES2015) return options;
  const legacy = module === ts.ModuleKind.AMD || module === ts.ModuleKind.UMD || module === ts.ModuleKind.System;
  return {
    ...options,
    moduleResolution: legacy ? ts.ModuleResolutionKind.Node10 : ts.ModuleResolutionKind.Bundler,
  };
}

/**
 * The compiler options of the repo's tsconfig, for module resolution outside the program (test
 * files' imports). `undefined` without a tsconfig.
 */
export function compilerOptionsOf(root: string, tsconfigPath: string): ts.CompilerOptions | undefined {
  try {
    const options = parseTsconfig(root, tsconfigPath)?.options;
    return options === undefined ? undefined : withModuleResolution(options);
  } catch {
    return undefined;
  }
}

/**
 * Creates a program from the repo's tsconfig, adding `extraRootFiles` (surface and test files)
 * so that files outside the tsconfig's `include` still take part. Without a tsconfig a
 * permissive default is used so that `check` can run on an unconfigured repo.
 */
export function createProgramHost(
  root: string,
  tsconfigPath: string,
  extraRootFiles: readonly string[] = [],
): ProgramHost {
  const parsed = parseTsconfig(root, tsconfigPath);
  const options: ts.CompilerOptions = parsed
    ? withModuleResolution(parsed.options)
    : {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        allowJs: false,
        skipLibCheck: true,
        noEmit: true,
      };
  const rootNames = Array.from(new Set([...(parsed?.fileNames ?? []), ...extraRootFiles]));
  const { tsBuildInfoFile: _ignoredBuildInfo, ...baseOptions } = options;
  const program = ts.createProgram({
    rootNames,
    options: {
      ...baseOptions,
      noEmit: true,
      skipLibCheck: true,
      composite: false,
      incremental: false,
      declaration: false,
    },
    // Project references are deliberately not passed: with them, a source file that belongs to a
    // referenced project is replaced by that project's declaration output, and a solution-style
    // tsconfig (`files: []` + `references`) yields no source file at all. specgate reads sources.
  });
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter((sf) => !sf.isDeclarationFile && !sf.fileName.includes("/node_modules/"));

  let typeNames: Set<string> | undefined;
  let publicMembers: Map<string, Set<string>> | undefined;
  const collectPublicMembers = (): Map<string, Set<string>> => {
    const map = new Map<string, Set<string>>();
    for (const sf of files) {
      const visit = (node: ts.Node): void => {
        if ((ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name) {
          const set = map.get(node.name.text) ?? new Set<string>();
          for (const member of node.members) {
            if (!member.name || ts.isPrivateIdentifier(member.name)) continue;
            if (
              ts.isClassElement(member) &&
              (ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0
            )
              continue;
            set.add(member.name.getText(sf));
          }
          map.set(node.name.text, set);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    return map;
  };

  const projectFiles = new Set(files.map((f) => f.fileName));

  const signatureOf = (declaration: ts.Node, nameNode: ts.Node): ts.Signature | undefined => {
    if (ts.isFunctionLike(declaration)) {
      const signature = checker.getSignatureFromDeclaration(declaration);
      if (signature) return signature;
    }
    return checker.getTypeAtLocation(nameNode).getCallSignatures()[0];
  };
  /**
   * The declaration of the signature the checker resolves a call or `new` to. A class with no
   * constructor of its own gets one the checker makes up, with no declaration: a derived class's
   * forwards to the base constructor, which the checker returns when one is written somewhere up
   * the chain; otherwise the class itself stands for it.
   */
  const calleeDeclarationOf = (call: ts.CallExpression | ts.NewExpression): ts.Declaration | undefined => {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    if (declaration !== undefined) return declaration;
    if (!ts.isNewExpression(call)) return undefined;
    const klass = checker.getTypeAtLocation(call.expression).getSymbol()?.valueDeclaration;
    return klass !== undefined && (ts.isClassDeclaration(klass) || ts.isClassExpression(klass)) ? klass : undefined;
  };
  const isReference = (type: ts.Type): type is ts.TypeReference =>
    checker.isArrayType(type) || checker.isTupleType(type);
  const constituents = (type: ts.Type): readonly ts.Type[] => (type.isUnion() ? type.types : [type]);

  /** The literal value a unit type stands for, with its spellings; `undefined` for any other type. */
  const literalOf = (type: ts.Type): Omit<ResultVariant, "kind"> | undefined => {
    const written = checker.typeToString(type);
    if (type.flags & ts.TypeFlags.EnumLiteral && type.symbol !== undefined) {
      const value = type.isStringLiteral() ? JSON.stringify(type.value) : type.isNumberLiteral() ? `${type.value}` : "";
      return { token: written, spellings: [...new Set([written, type.symbol.name, ...(value ? [value] : [])])] };
    }
    if (type.isStringLiteral())
      return { token: type.value, spellings: [JSON.stringify(type.value), `'${type.value}'`, type.value] };
    if (type.flags & (ts.TypeFlags.NumberLiteral | ts.TypeFlags.BigIntLiteral | ts.TypeFlags.BooleanLiteral))
      return { token: written, spellings: [written] };
    return undefined;
  };

  /** A property every object member of the union has, typed as a literal; the first in declaration order. */
  const discriminantOf = (objects: readonly ts.Type[]): ResultVariant[] => {
    const [first] = objects;
    if (first === undefined || objects.length < 2) return [];
    for (const property of first.getProperties()) {
      const values = objects.map((o) => {
        const p = o.getProperty(property.name);
        return p === undefined ? undefined : literalOf(checker.getTypeOfSymbol(p));
      });
      const known = values.flatMap((v) => (v === undefined ? [] : [v]));
      if (known.length !== objects.length || new Set(known.map((v) => v.token)).size < 2) continue;
      return known.map((v) => ({
        kind: "discriminant",
        token: v.token,
        spellings: [...v.spellings, ...v.spellings.map((s) => `${property.name}: ${s}`)],
      }));
    }
    return [];
  };

  const host: ProgramHost = {
    root,
    program,
    checker,
    files,
    typeToString(node) {
      const type = checker.getTypeAtLocation(node);
      return checker.typeToString(
        type,
        node,
        ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope,
      );
    },
    typeNodeToString(type, fallbackNode) {
      if (type) return type.getText();
      return host.typeToString(fallbackNode);
    },
    exportsOf(file) {
      const out = new Map<string, ts.Declaration[]>();
      const moduleSymbol = checker.getSymbolAtLocation(file);
      if (!moduleSymbol) return out;
      for (const exported of checker.getExportsOfModule(moduleSymbol)) {
        const resolved = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
        out.set(exported.name, resolved.declarations ?? []);
      }
      return out;
    },
    declarationsOf(node) {
      const symbol = checker.getSymbolAtLocation(node);
      if (!symbol) return [];
      const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      return resolved.declarations ?? [];
    },
    programTypeNames() {
      if (typeNames) return typeNames;
      const names = new Set<string>();
      for (const sf of files) {
        const visit = (node: ts.Node): void => {
          if (
            (ts.isClassDeclaration(node) ||
              ts.isInterfaceDeclaration(node) ||
              ts.isTypeAliasDeclaration(node) ||
              ts.isEnumDeclaration(node)) &&
            node.name
          ) {
            names.add(node.name.text);
            if (ts.isEnumDeclaration(node)) for (const member of node.members) names.add(member.name.getText(sf));
          }
          if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) names.add(node.literal.text);
          if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            // `export const Status = { DONE: "DONE" } as const` enum-like objects
            const literal = stripAsConst(node.initializer);
            if (ts.isObjectLiteralExpression(literal)) {
              names.add(node.name.text);
              for (const prop of literal.properties) if (prop.name) names.add(prop.name.getText(sf));
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }
      typeNames = names;
      return names;
    },
    hasPublicMember(typeName, member) {
      publicMembers ??= collectPublicMembers();
      return publicMembers.get(typeName)?.has(member) ?? false;
    },
    isAmbient(identifier) {
      return host.declarationsOf(identifier).every((d) => d.getSourceFile().isDeclarationFile);
    },
    calleeOf(call) {
      return calleeDeclarationOf(call);
    },
    typeOf(node) {
      return checker.getTypeAtLocation(node);
    },
    nameOfType(type) {
      return (type.aliasSymbol ?? type.getSymbol())?.getName();
    },
    callResolved(call) {
      return calleeDeclarationOf(call) !== undefined;
    },
    thrownKind(expression) {
      const type = checker.getTypeAtLocation(expression);
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return "unknown";
      const parts = type.isUnion() ? type.types : [type];
      // Primitives are never errors, though their apparent (wrapper) type is an object.
      const primitive =
        ts.TypeFlags.StringLike |
        ts.TypeFlags.NumberLike |
        ts.TypeFlags.BigIntLike |
        ts.TypeFlags.BooleanLike |
        ts.TypeFlags.ESSymbolLike |
        ts.TypeFlags.Null |
        ts.TypeFlags.Undefined |
        ts.TypeFlags.Void;
      const isError = (t: ts.Type): boolean => {
        if (t.flags & primitive) return false;
        const apparent = checker.getApparentType(t);
        return apparent.getProperty("name") !== undefined && apparent.getProperty("message") !== undefined;
      };
      return parts.every(isError) ? "error" : "other";
    },
    resolveModule(specifier, fromFile) {
      const resolved = ts.resolveModuleName(specifier, fromFile, program.getCompilerOptions(), ts.sys).resolvedModule;
      if (!resolved) return undefined;
      return {
        file: resolved.resolvedFileName,
        external: resolved.isExternalLibraryImport === true || resolved.resolvedFileName.includes("/node_modules/"),
      };
    },
    membersOf(node) {
      // Only what `keyof T` sees: a class type also lists its private / protected / `#` members
      // (constructor parameter properties included), which a stub must not name.
      const type = checker.getTypeAtLocation(node);
      return type
        .getProperties()
        .filter((p) =>
          (p.declarations ?? []).every(
            (d) =>
              !(ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) &&
              !(ts.isClassElement(d) && d.name !== undefined && ts.isPrivateIdentifier(d.name)),
          ),
        )
        .map((p) => p.name)
        .filter((n) => !n.startsWith("__"));
    },
    resultOf(declaration, nameNode) {
      const signature = signatureOf(declaration, nameNode);
      if (!signature) return undefined;
      const returned = signature.getReturnType();
      const result = checker.getAwaitedType(returned) ?? returned;
      const parts = constituents(result);
      if (parts.every((t) => t.flags & (ts.TypeFlags.Void | ts.TypeFlags.Never))) return { void: true, variants: [] };
      const variants: ResultVariant[] = [];
      const objects: ts.Type[] = [];
      // `boolean` is the union `true | false`: a plain boolean result names neither.
      const booleans = parts.filter((t) => t.flags & ts.TypeFlags.BooleanLiteral);
      for (const part of parts) {
        if (part.flags & ts.TypeFlags.Undefined)
          variants.push({ kind: "undefined", token: "undefined", spellings: ["undefined"] });
        else if (part.flags & ts.TypeFlags.Null) variants.push({ kind: "null", token: "null", spellings: ["null"] });
        else if (part.flags & ts.TypeFlags.BooleanLiteral && booleans.length > 1) continue;
        else if (part.flags & ts.TypeFlags.Object) objects.push(part);
        else {
          const literal = literalOf(part);
          if (literal) variants.push({ kind: part.flags & ts.TypeFlags.EnumLiteral ? "enum" : "literal", ...literal });
        }
      }
      variants.push(...discriminantOf(objects));
      const byToken = new Map<string, ResultVariant>();
      for (const v of variants) if (!byToken.has(v.token)) byToken.set(v.token, v);
      return { void: false, variants: [...byToken.values()] };
    },
    contractTypesOf(declaration, nameNode) {
      const signature = signatureOf(declaration, nameNode);
      if (!signature) return [];
      const out = new Map<ts.Node, ContractType>();
      const seen = new Set<ts.Type>();
      const exported = (d: ts.Declaration): boolean =>
        projectFiles.has(d.getSourceFile().fileName) &&
        (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export) !== 0;
      const add = (d: ts.Declaration | undefined): boolean => {
        if (d === undefined || !exported(d)) return false;
        if (ts.isInterfaceDeclaration(d)) out.set(d, { name: d.name.text, declaration: d, members: d.members });
        else if (ts.isTypeAliasDeclaration(d) && ts.isTypeLiteralNode(d.type))
          out.set(d, { name: d.name.text, declaration: d, members: d.type.members });
        else return false;
        return true;
      };
      const visit = (type: ts.Type): void => {
        if (seen.has(type)) return;
        seen.add(type);
        if (type.isUnionOrIntersection()) for (const t of type.types) visit(t);
        if (isReference(type)) for (const t of checker.getTypeArguments(type)) visit(t);
        const alias = type.aliasSymbol?.declarations?.[0];
        if (alias !== undefined && add(alias)) return;
        for (const t of type.aliasTypeArguments ?? []) visit(t);
        for (const d of type.getSymbol()?.declarations ?? []) add(d);
      };
      for (const parameter of signature.getParameters()) visit(checker.getTypeOfSymbol(parameter));
      const returned = signature.getReturnType();
      visit(checker.getAwaitedType(returned) ?? returned);
      return [...out.values()];
    },
  };
  return host;
}

function stripAsConst(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current))
    current = current.expression;
  return current;
}

/** The module's `/** … @packageDocumentation … *\/` comment, if any (before the first statement). */
export function packageDocCommentOf(sf: ts.SourceFile): { pos: number; end: number; text: string } | undefined {
  const first = sf.statements[0];
  const ranges = ts.getLeadingCommentRanges(sf.text, first ? first.getFullStart() : 0) ?? [];
  for (const range of ranges) {
    const text = sf.text.slice(range.pos, range.end);
    if (text.startsWith("/**") && /@packageDocumentation\b/.test(text)) return { pos: range.pos, end: range.end, text };
  }
  return undefined;
}

export function lineOf(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

/** The `/** ... *\/` comment immediately preceding `node`, if any. */
export function docCommentOf(sf: ts.SourceFile, node: ts.Node): { pos: number; end: number; text: string } | undefined {
  const all = docCommentsOf(sf, node);
  return all[all.length - 1];
}

/**
 * Every `/** ... *\/` comment before `node`, in source order. TypeScript attaches them all to
 * the declaration, not only the last.
 */
export function docCommentsOf(sf: ts.SourceFile, node: ts.Node): Array<{ pos: number; end: number; text: string }> {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? [];
  const out: Array<{ pos: number; end: number; text: string }> = [];
  for (const range of ranges) {
    const text = sf.text.slice(range.pos, range.end);
    // A module's @packageDocumentation comment precedes its first statement but documents the
    // module (an entry unit), never that statement.
    if (/@packageDocumentation\b/.test(text)) continue;
    if (text.startsWith("/**") && !text.startsWith("/***")) out.push({ pos: range.pos, end: range.end, text });
  }
  return out;
}

export function projectDir(root: string, tsconfigPath: string): string {
  return dirname(resolve(root, tsconfigPath));
}
