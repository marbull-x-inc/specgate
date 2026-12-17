import ts from "typescript";
import type { Config } from "../config/schema.ts";
import type { FileClass, PortDecl, Unit } from "../ir/schema.ts";
import { textHash } from "../util/hash.ts";
import { relativeTo } from "../util/paths.ts";
import { collectDecisions, type DecisionOptions, type TruncatedCollection } from "./decisions.ts";
import { docCommentsOf, lineOf, type ProgramHost } from "./program.ts";
import { mergeDocs, type ParsedDoc, parseDocComment, type TSDocParser } from "./tsdoc-parser.ts";

/**
 * A specification unit together with the syntax it was extracted from.
 *
 * @remarks
 * `unit` is the language-neutral IR; the extra fields exist for later passes (test linking, the
 * contract, exception and side-effect extraction) that need positions and declarations. They are
 * never serialised.
 */
export interface ExtractedUnit {
  unit: Unit;
  doc: ParsedDoc | undefined;
  docComment: { pos: number; end: number; text: string } | undefined;
  declaration: ts.Node;
  nameNode: ts.Node;
  sourceFile: ts.SourceFile;
  /** Declarations of callees in the body; resolved to surface units in a second pass. */
  calleeDeclarations: ts.Declaration[];
}

export interface SurfaceExtraction {
  units: ExtractedUnit[];
  ports: PortDecl[];
  docMessages: Array<{ file: string; line: number; text: string }>;
  /** Collections whose `member` decisions were cut at `decisions.collectionLimit`. */
  truncatedCollections: TruncatedCollection[];
}

interface Context {
  host: ProgramHost;
  config: Config;
  parser: TSDocParser;
  testFiles: ReadonlySet<string>;
  referenceIndex: Map<string, Set<string>>;
}

const PRIVATE_FLAGS = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;

function hasPrivateName(node: ts.ClassElement): boolean {
  return node.name !== undefined && ts.isPrivateIdentifier(node.name);
}

function isNonPublic(member: ts.ClassElement): boolean {
  return hasPrivateName(member) || (ts.getCombinedModifierFlags(member) & PRIVATE_FLAGS) !== 0;
}

function isPublicMethod(member: ts.ClassElement): member is ts.MethodDeclaration {
  if (!ts.isMethodDeclaration(member)) return false;
  if (hasPrivateName(member)) return false;
  return (ts.getCombinedModifierFlags(member) & PRIVATE_FLAGS) === 0;
}

function referenceKey(file: string, name: string): string {
  return `${file}::${name}`;
}

/**
 * Adds, for a declaration of this module exported only as `default` (`const useCounter = …;
 * export default useCounter`, `export default function useBoolean(…)`), its declared name, so
 * that the unit is named after the declaration as test keys and default imports name it (#63).
 * An anonymous default export has no name to add and stays out of the surface.
 */
function withDefaultExportNames(
  exported: Map<string, ts.Declaration[]>,
  sf: ts.SourceFile,
): Map<string, ts.Declaration[]> {
  const declarations = exported.get("default");
  if (!declarations) return exported;
  const out = new Map(exported);
  for (const decl of declarations) {
    if (decl.getSourceFile() !== sf) continue;
    const name = ts.getNameOfDeclaration(decl);
    if (name && ts.isIdentifier(name) && !out.has(name.text)) out.set(name.text, [decl]);
  }
  return out;
}

/**
 * Indexes which files import which exported declaration, following import aliases.
 * Test files never count as referrers: a unit used only by its own tests is not part of a
 * module's public surface.
 */
const TEST_FILE_SHAPE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:\/(?:__tests__|__mocks__)\/)/;

function buildReferenceIndex(host: ProgramHost, testFiles: ReadonlySet<string>): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  const add = (decl: ts.Declaration, fromFile: string): void => {
    const declFile = decl.getSourceFile().fileName;
    if (declFile === fromFile) return;
    const name = ts.getNameOfDeclaration(decl)?.getText();
    if (!name) return;
    const key = referenceKey(declFile, name);
    let set = index.get(key);
    if (!set) {
      set = new Set();
      index.set(key, set);
    }
    set.add(fromFile);
  };
  for (const sf of host.files) {
    // A file shaped like a test never makes an export public, even outside `tests.include`.
    if (testFiles.has(sf.fileName) || TEST_FILE_SHAPE.test(sf.fileName)) continue;
    for (const statement of sf.statements) {
      if (ts.isImportDeclaration(statement) && statement.importClause) {
        const bindings = statement.importClause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const spec of bindings.elements)
            for (const decl of host.declarationsOf(spec.name)) add(decl, sf.fileName);
        } else if (bindings && ts.isNamespaceImport(bindings)) {
          const moduleSymbolDecls = host.declarationsOf(statement.moduleSpecifier);
          const target = moduleSymbolDecls[0];
          if (target && ts.isSourceFile(target)) {
            for (const decls of host.exportsOf(target).values()) for (const decl of decls) add(decl, sf.fileName);
          }
        }
        if (statement.importClause.name)
          for (const decl of host.declarationsOf(statement.importClause.name)) add(decl, sf.fileName);
      } else if (
        ts.isExportDeclaration(statement) &&
        statement.moduleSpecifier &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      ) {
        for (const spec of statement.exportClause.elements)
          for (const decl of host.declarationsOf(spec.name)) add(decl, sf.fileName);
      }
    }
  }
  return index;
}

interface BodyScan {
  portCalls: Map<string, Map<string, number>>;
  calleeDeclarations: ts.Declaration[];
}

const emptyScan = (): BodyScan => ({
  portCalls: new Map(),
  calleeDeclarations: [],
});

/**
 * The decisions of a unit body, and the lines of the helper bodies the walk followed (the parts
 * of the module that belong to the unit; mutants there count for it).
 */
function decisionsOf(
  body: ts.Node,
  sf: ts.SourceFile,
  host: ProgramHost,
  helpers: ReadonlyMap<string, ts.Node>,
  options: DecisionOptions,
): Pick<Unit, "decisions" | "helperRanges" | "constantRanges"> {
  const ranges: Array<{ line: number; endLine: number }> = [];
  const constants = new Map<ts.VariableDeclaration, NonNullable<Unit["constantRanges"]>[number]>();
  const decisions = collectDecisions(body, sf, host, helpers, {
    ...options,
    onFollow: (helper) => {
      const owner = ts.isBlock(helper) || ts.isExpression(helper) ? helper.parent : helper;
      ranges.push({ line: lineOf(sf, owner.getStart(sf)), endLine: lineOf(sf, owner.getEnd()) });
    },
    onConstant: (decl) => {
      if (constants.has(decl) || !ts.isIdentifier(decl.name)) return;
      const declSf = decl.getSourceFile();
      const statement = decl.parent.parent;
      constants.set(decl, {
        name: decl.name.text,
        file: relativeTo(options.root, declSf.fileName),
        line: lineOf(declSf, statement.getStart(declSf)),
        endLine: lineOf(declSf, statement.getEnd()),
      });
    },
  });
  ranges.sort((x, y) => x.line - y.line || x.endLine - y.endLine);
  const constantRanges = [...constants.values()].sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line);
  return {
    decisions,
    ...(ranges.length > 0 ? { helperRanges: ranges } : {}),
    ...(constantRanges.length > 0 ? { constantRanges } : {}),
  };
}

/**
 * Walks a body and, for class methods, the private helpers it calls on `this` (transitively,
 * cycle-safe). Private helpers are part of the operation, not units of their own, so the ports
 * they touch and the errors they throw belong to the public operation that reaches them.
 */
function scanBody(
  body: ts.Node,
  host: ProgramHost,
  portMembers: ReadonlySet<string>,
  portParams: ReadonlySet<string>,
  helpers: ReadonlyMap<string, ts.Node>,
): BodyScan {
  const portCalls = new Map<string, Map<string, number>>();
  const calleeDeclarations: ts.Declaration[] = [];
  const visitedHelpers = new Set<string>();
  const recordCall = (port: string, member: string): void => {
    let members = portCalls.get(port);
    if (!members) {
      members = new Map();
      portCalls.set(port, members);
    }
    members.set(member, (members.get(member) ?? 0) + 1);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        const receiver = callee.expression;
        if (
          ts.isPropertyAccessExpression(receiver) &&
          receiver.expression.kind === ts.SyntaxKind.ThisKeyword &&
          portMembers.has(receiver.name.text)
        ) {
          recordCall(receiver.name.text, callee.name.text);
        } else if (receiver.kind === ts.SyntaxKind.ThisKeyword && helpers.has(callee.name.text)) {
          const helperName = callee.name.text;
          if (!visitedHelpers.has(helperName)) {
            visitedHelpers.add(helperName);
            const helperBody = helpers.get(helperName);
            if (helperBody) visit(helperBody);
          }
        } else if (ts.isIdentifier(receiver) && portParams.has(receiver.text)) {
          recordCall(receiver.text, callee.name.text);
        } else {
          calleeDeclarations.push(...host.declarationsOf(callee.name));
        }
      } else if (ts.isIdentifier(callee)) {
        calleeDeclarations.push(...host.declarationsOf(callee));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return { portCalls, calleeDeclarations };
}

function paramsOf(host: ProgramHost, fn: ts.SignatureDeclaration, doc: ParsedDoc | undefined): Unit["params"] {
  return fn.parameters
    .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
    .map((p) => {
      const name = p.name.getText();
      const documented = doc?.params.get(name);
      return {
        name,
        type: host.typeNodeToString(p.type, p),
        optional: p.questionToken !== undefined || p.initializer !== undefined,
        ...(documented !== undefined ? { doc: documented } : {}),
      };
    });
}

function returnsOf(host: ProgramHost, fn: ts.SignatureDeclaration): string {
  if (fn.type) return fn.type.getText();
  const signature = host.checker.getSignatureFromDeclaration(fn);
  if (!signature) return "unknown";
  return host.checker.typeToString(signature.getReturnType(), fn, ts.TypeFormatFlags.NoTruncation);
}

function memberNames(
  node: ts.ClassDeclaration | ts.InterfaceDeclaration | ts.TypeLiteralNode,
  sf: ts.SourceFile,
): string[] {
  const names: string[] = [];
  for (const member of node.members) {
    if ("name" in member && member.name && !ts.isPrivateIdentifier(member.name)) {
      if (ts.isClassElement(member) && (ts.getCombinedModifierFlags(member) & PRIVATE_FLAGS) !== 0) continue;
      names.push(member.name.getText(sf));
    }
  }
  return names;
}

type DocComment = { pos: number; end: number; text: string };

interface DocExtraction {
  /** Each doc comment before the declaration, in source order, with its first line. */
  comments: Array<{ doc: ParsedDoc; comment: DocComment; docLine: number }>;
  /** The comments read as one doc, the nearest first (TypeScript attaches them all). */
  doc: ParsedDoc | undefined;
  /** The nearest comment. */
  comment: DocComment | undefined;
  docLine: number;
}

function describeExtraction(ctx: Context, sf: ts.SourceFile, node: ts.Node): DocExtraction {
  const comments = docCommentsOf(sf, node).map((comment) => ({
    doc: parseDocComment(ctx.parser, comment.text, { jsdoc: ctx.config.tsdoc.jsdoc }),
    comment,
    docLine: lineOf(sf, comment.pos),
  }));
  const nearest = comments[comments.length - 1];
  return {
    comments,
    doc: mergeDocs(comments.map((c) => c.doc).reverse()),
    comment: nearest?.comment,
    docLine: nearest?.docLine ?? 0,
  };
}

/** The separate comments of several declarations, for lines (`@acceptFinding`, messages). */
function commentsOf(docs: readonly DocExtraction[]): Array<{ doc: ParsedDoc; docLine: number }> {
  return docs.flatMap((d) => d.comments.map((c) => ({ doc: c.doc, docLine: c.docLine })));
}

/**
 * The doc of other declarations, merged in order: what a class method inherits from the
 * interface it implements, or a constant from the function it aliases (`export const x = Y.method`).
 * A variable's comment sits on its statement.
 *
 * @remarks
 * An inherited doc names the parameters of the declaration it is written on, not those of the
 * unit (`@param f` on the interface, `_f` in the class). So each `@param` that names a parameter
 * of its own declaration is renamed to the unit's parameter at the same position, in `params`.
 * A `@param` that names no parameter of its own declaration, or a position the unit lacks, keeps
 * its name and is checked as written. A unit's own doc comment is never renamed.
 */
function docOfDeclarations(
  ctx: Context,
  declarations: readonly ts.Node[],
  params: readonly string[],
): ParsedDoc | undefined {
  return mergeDocs(
    declarations.flatMap((declaration) => {
      const owner =
        ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent)
          ? declaration.parent.parent
          : declaration;
      const doc = describeExtraction(ctx, declaration.getSourceFile(), owner).doc;
      if (doc === undefined) return [];
      const own = parameterNamesOf(declaration);
      return own ? renameParams(doc, own, params) : doc;
    }),
  );
}

/** The parameter names of a function-like declaration (or of a variable or property holding one). */
function parameterNamesOf(declaration: ts.Node): string[] | undefined {
  if (ts.isFunctionLike(declaration)) return parameterNames(declaration);
  if (
    !ts.isVariableDeclaration(declaration) &&
    !ts.isPropertyDeclaration(declaration) &&
    !ts.isPropertySignature(declaration)
  )
    return undefined;
  const initializer = ts.isPropertySignature(declaration) ? undefined : declaration.initializer;
  const value = initializer ? unwrapExpression(initializer) : undefined;
  if (value && ts.isFunctionLike(value)) return parameterNames(value);
  let type = declaration.type;
  while (type && ts.isParenthesizedTypeNode(type)) type = type.type;
  return type && ts.isFunctionLike(type) ? parameterNames(type) : undefined;
}

/** Parameter names as `paramsOf` spells them: the source text, `this` left out. */
function parameterNames(fn: ts.SignatureDeclaration): string[] {
  return fn.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this")).map((p) => p.name.getText());
}

/**
 * `@param` names of `doc` moved from `from` to `to` by position. A property path
 * (`options.strict`) moves with its root. The first name to claim a target wins.
 */
function renameParams(doc: ParsedDoc, from: readonly string[], to: readonly string[]): ParsedDoc {
  const params = new Map<string, string>();
  for (const [name, text] of doc.params) {
    const root = name.split(/[.[]/, 1)[0] ?? name;
    const target = to[from.indexOf(root)];
    const renamed = from.includes(root) && target !== undefined ? target + name.slice(root.length) : name;
    if (!params.has(renamed)) params.set(renamed, text);
  }
  return { ...doc, params };
}

/**
 * The declarations of `name` on the types a class implements or extends, in clause order. A
 * class member without a doc comment takes theirs, as TypeScript's tooling does.
 */
function inheritedDeclarations(host: ProgramHost, cls: ts.ClassDeclaration, name: string): ts.Declaration[] {
  const out: ts.Declaration[] = [];
  for (const clause of cls.heritageClauses ?? [])
    for (const heritage of clause.types)
      out.push(...(host.checker.getTypeAtLocation(heritage).getProperty(name)?.declarations ?? []));
  return out;
}

/**
 * Extracts units and ports from the surface files.
 *
 * @remarks
 * A unit is an operation that another module can call: an exported function, a public method
 * of an exported class, or an interface marked `@port`. With `surface.mode = "referenced"` the
 * declaring export must also be imported by at least one non-test module; an export nobody
 * uses has no consumers to promise anything to and is left out. Internal helpers, private
 * methods and unexported functions never become units, which keeps how an operation is split
 * internally outside the specification.
 */
export function extractSurface(
  host: ProgramHost,
  config: Config,
  parser: TSDocParser,
  surfaceFiles: readonly string[],
  testFiles: readonly string[],
  /** The class of a surface file (design 0005) */
  classOf: (relFile: string) => FileClass,
): SurfaceExtraction {
  const testSet = new Set(testFiles);
  const ctx: Context = { host, config, parser, testFiles: testSet, referenceIndex: buildReferenceIndex(host, testSet) };
  const units: ExtractedUnit[] = [];
  const ports: PortDecl[] = [];
  const docMessages: SurfaceExtraction["docMessages"] = [];
  const truncatedCollections = new Map<string, TruncatedCollection>();
  const decisionOptions: DecisionOptions = {
    root: config.root,
    collectionLimit: config.decisions.collectionLimit,
    widen: config.decisions.widen,
    onTruncated: (c) => truncatedCollections.set(`${c.file}#${c.name}`, c),
  };
  const classPattern = config.surface.classPattern ? new RegExp(config.surface.classPattern) : undefined;
  const operationPattern = config.surface.operationPattern ? new RegExp(config.surface.operationPattern) : undefined;
  const operationIncluded = (name: string): boolean => operationPattern === undefined || operationPattern.test(name);

  for (const fileName of surfaceFiles) {
    const sf = host.program.getSourceFile(fileName);
    if (!sf) continue;
    const relFile = relativeTo(config.root, sf.fileName);
    const fileClass = classOf(relFile);
    const exported = withDefaultExportNames(host.exportsOf(sf), sf);

    const referencedBy = (name: string): string[] => {
      const set = ctx.referenceIndex.get(referenceKey(sf.fileName, name));
      return set ? [...set].map((f) => relativeTo(config.root, f)).sort() : [];
    };
    const inSurface = (name: string): boolean => {
      if (!exported.has(name)) return false;
      return config.surface.mode === "exported" || referencedBy(name).length > 0;
    };
    const recordDocMessages = (extraction: DocExtraction): void => {
      for (const { doc, docLine } of extraction.comments)
        for (const m of doc.messages) docMessages.push({ file: relFile, line: docLine + m.lineOffset, text: m.text });
    };

    /**
     * One unit per operation name. `docNodes` are every declaration that may carry its doc
     * (overload signatures and the implementation, in source order). `fn` is the declaration with the body, or `undefined` for a
     * callable produced by an expression (`export const defu = createDefu()`), whose signature
     * then comes from the checker. `inheritedDoc`: the doc of the function a constant aliases,
     * used when the unit's own declarations carry none.
     */
    const addFunctionUnit = (
      name: string,
      fn: ts.SignatureDeclaration | undefined,
      docNodes: readonly ts.Node[],
      nameNode: ts.Node,
      referencers: string[],
      target?: string,
      impl?: ts.SignatureDeclaration,
      inheritedDoc?: () => ParsedDoc | undefined,
    ): void => {
      const docs = docNodes.map((n) => describeExtraction(ctx, sf, n));
      for (const d of docs) recordDocMessages(d);
      // Every overload's comments count (an overload may document a parameter only it has).
      const doc = mergeDocs(docs.flatMap((d) => d.doc ?? [])) ?? inheritedDoc?.();
      const comment = docs.find((d) => d.comment !== undefined)?.comment;
      const unitId = target ? `${target}#${name}` : name;
      // `impl`: the function a cast-exported constant renames. Its body is walked, its lines count as
      // a helper's, while the signature and the unit's position stay those of the export.
      const bodyFn = fn ?? impl;
      const body: ts.Node | undefined = bodyFn && "body" in bodyFn && bodyFn.body ? bodyFn.body : undefined;
      const portParams = new Set((bodyFn?.parameters ?? []).map((p) => p.name.getText()));
      const scan = body ? scanBody(body, host, new Set(), portParams, new Map()) : emptyScan();
      const first = docNodes[0] ?? nameNode;
      const last = fn ?? docNodes[docNodes.length - 1] ?? nameNode;
      const allDocs = commentsOf(docs);
      const unit: Unit = {
        id: unitId,
        kind: target ? "method" : "function",
        ...(target ? { target } : {}),
        operation: name,
        file: relFile,
        fileClass,
        line: lineOf(sf, first.getStart(sf)),
        endLine: lineOf(sf, last.getEnd()),
        referencedBy: referencers,
        summary: doc?.summary ?? "",
        ...(doc?.remarks ? { remarks: doc.remarks } : {}),
        params: fn ? paramsOf(host, fn, doc) : callableParams(host, nameNode),
        returns: fn ? returnsOf(host, fn) : callableReturns(host, nameNode),
        injectedPorts: [],
        portCalls: [...scan.portCalls].flatMap(([port, members]) =>
          [...members].map(([member, count]) => ({ port, member, count })),
        ),
        operationCalls: [],
        ...(body
          ? withImplRange(decisionsOf(body, sf, host, new Map(), decisionOptions), impl, sf)
          : { decisions: [] }),
        implHash: textHash(body ? body.getText(sf) : (last.getText(sf) ?? "")),
        ...(doc?.supersedes ? { supersedes: doc.supersedes } : {}),
        ...acceptsOf(allDocs),
        hasDoc: doc !== undefined,
      };
      units.push({
        unit,
        doc,
        docComment: comment,
        declaration: fn ?? last,
        nameNode,
        sourceFile: sf,
        calleeDeclarations: scan.calleeDeclarations,
      });
    };

    // Overload signatures and their implementation are one operation.
    const functionGroups = new Map<string, ts.FunctionDeclaration[]>();
    for (const statement of sf.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name)
        functionGroups.set(statement.name.text, [...(functionGroups.get(statement.name.text) ?? []), statement]);
    }
    const handledFunctions = new Set<string>();
    for (const statement of sf.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        const name = statement.name.text;
        if (handledFunctions.has(name)) continue;
        handledFunctions.add(name);
        const group = functionGroups.get(name) ?? [statement];
        const implementation = group.find((d) => d.body !== undefined) ?? group[group.length - 1] ?? statement;
        if (inSurface(name) && operationIncluded(name))
          addFunctionUnit(name, implementation, group, statement.name, referencedBy(name));
        continue;
      }
      if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
          const name = decl.name.text;
          const init = decl.initializer;
          if (!inSurface(name) || !operationIncluded(name)) continue;
          const fnInit = unwrapExpression(init);
          if (ts.isArrowFunction(fnInit) || ts.isFunctionExpression(fnInit)) {
            addFunctionUnit(name, fnInit, [statement], decl.name, referencedBy(name));
          } else if (isCallable(host, decl.name)) {
            // A function produced by an expression (`createDefu()`, `memoize(fn)`, `fn as T`).
            // When the expression only renames a function of this module (`impl as unknown as T`),
            // that function's body belongs to the unit (#64).
            const impl = ts.isIdentifier(fnInit) ? sameModuleFunction(host, fnInit, sf) : undefined;
            // `export const x = Y.method` (or `= y`) takes the aliased function's doc (#12 of benchmark 0004).
            const aliased = ts.isPropertyAccessExpression(fnInit)
              ? fnInit.name
              : ts.isIdentifier(fnInit)
                ? fnInit
                : undefined;
            const inheritedDoc = aliased
              ? () =>
                  docOfDeclarations(
                    ctx,
                    host.declarationsOf(aliased),
                    callableParams(host, decl.name).map((p) => p.name),
                  )
              : undefined;
            addFunctionUnit(name, undefined, [statement], decl.name, referencedBy(name), undefined, impl, inheritedDoc);
          }
        }
        continue;
      }
      if (ts.isClassDeclaration(statement) && statement.name) {
        const className = statement.name.text;
        if (!exported.has(className)) continue;
        recordDocMessages(describeExtraction(ctx, sf, statement));
        if (classPattern && !classPattern.test(className)) continue;
        if (!inSurface(className)) continue;
        const referencers = referencedBy(className);
        const injected: Unit["injectedPorts"] = [];
        const ctor = statement.members.find(ts.isConstructorDeclaration);
        if (ctor) {
          for (const p of ctor.parameters) {
            const flags = ts.getCombinedModifierFlags(p);
            if ((flags & ts.ModifierFlags.ParameterPropertyModifier) !== 0 && ts.isIdentifier(p.name)) {
              injected.push({
                member: p.name.text,
                type: host.typeNodeToString(p.type, p),
                members: host.membersOf(p.type ?? p),
              });
            }
          }
        }
        for (const member of statement.members) {
          if (
            ts.isPropertyDeclaration(member) &&
            ts.isIdentifier(member.name) &&
            member.type &&
            (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) === 0
          ) {
            injected.push({
              member: member.name.text,
              type: member.type.getText(sf),
              members: host.membersOf(member.type),
            });
          }
        }
        const portMembers = new Set(injected.map((i) => i.member));
        // Non-public methods (and arrow-function properties) reachable through `this.x()`.
        const helpers = new Map<string, ts.Node>();
        for (const member of statement.members) {
          if (ts.isMethodDeclaration(member) && isNonPublic(member) && member.body && member.name) {
            helpers.set(member.name.getText(sf), member.body);
          } else if (
            ts.isPropertyDeclaration(member) &&
            member.name &&
            member.initializer &&
            (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer))
          ) {
            helpers.set(member.name.getText(sf), member.initializer.body);
          }
        }
        const methodGroups = new Map<string, ts.MethodDeclaration[]>();
        for (const m of statement.members) {
          if (!isPublicMethod(m) || !m.name) continue;
          const key = m.name.getText(sf);
          methodGroups.set(key, [...(methodGroups.get(key) ?? []), m]);
        }
        for (const [methodName, group] of methodGroups) {
          // Overload signatures and the implementation are one operation.
          const member = group.find((m) => m.body !== undefined) ?? group[group.length - 1];
          if (!member?.name || !operationIncluded(methodName)) continue;
          const docs = group.map((m) => describeExtraction(ctx, sf, m));
          for (const d of docs) recordDocMessages(d);
          // Every overload's comments count; without any, the doc of the implemented interface's
          // (or base class's) member, as TypeScript's tooling shows it.
          const doc =
            mergeDocs(docs.flatMap((d) => d.doc ?? [])) ??
            docOfDeclarations(ctx, inheritedDeclarations(host, statement, methodName), parameterNames(member));
          const comment = docs.find((d) => d.comment !== undefined)?.comment;
          const allDocs = commentsOf(docs);
          const firstSignature = group[0] ?? member;
          const unitId = `${className}#${methodName}`;
          const scan = member.body ? scanBody(member.body, host, portMembers, new Set(), helpers) : emptyScan();
          const unit: Unit = {
            id: unitId,
            kind: "method",
            target: className,
            operation: methodName,
            file: relFile,
            fileClass,
            line: lineOf(sf, firstSignature.getStart(sf)),
            endLine: lineOf(sf, member.getEnd()),
            referencedBy: referencers,
            summary: doc?.summary ?? "",
            ...(doc?.remarks ? { remarks: doc.remarks } : {}),
            params: paramsOf(host, member, doc),
            returns: returnsOf(host, member),
            injectedPorts: injected,
            portCalls: [...scan.portCalls].flatMap(([port, members]) =>
              [...members].map(([m, count]) => ({ port, member: m, count })),
            ),
            operationCalls: [],
            ...(member.body
              ? decisionsOf(member.body, sf, host, helpers, { ...decisionOptions, ports: portMembers })
              : { decisions: [] }),
            implHash: textHash(member.body ? member.body.getText(sf) : ""),
            ...(doc?.supersedes ? { supersedes: doc.supersedes } : {}),
            ...acceptsOf(allDocs),
            hasDoc: doc !== undefined,
          };
          units.push({
            unit,
            doc,
            docComment: comment,
            declaration: member,
            nameNode: member.name,
            sourceFile: sf,
            calleeDeclarations: scan.calleeDeclarations,
          });
        }
        continue;
      }
      if (ts.isTypeAliasDeclaration(statement)) {
        if (!exported.has(statement.name.text)) continue;
        recordDocMessages(describeExtraction(ctx, sf, statement));
        continue;
      }
      if (ts.isInterfaceDeclaration(statement)) {
        const name = statement.name.text;
        if (!exported.has(name)) continue;
        const extraction = describeExtraction(ctx, sf, statement);
        const { doc, comment } = extraction;
        recordDocMessages(extraction);
        if (!doc?.isPort) continue;
        ports.push({
          name,
          file: relFile,
          line: lineOf(sf, statement.getStart(sf)),
          members: memberNames(statement, sf),
          description: doc.summary,
        });
        if (!inSurface(name)) continue;
        const unit: Unit = {
          id: name,
          kind: "port",
          operation: name,
          file: relFile,
          fileClass,
          line: lineOf(sf, statement.getStart(sf)),
          endLine: lineOf(sf, statement.getEnd()),
          referencedBy: referencedBy(name),
          summary: doc.summary,
          ...(doc.remarks ? { remarks: doc.remarks } : {}),
          params: [],
          returns: "",
          injectedPorts: [],
          portCalls: [],
          operationCalls: [],
          decisions: [],
          implHash: textHash(statement.getText(sf)),
          ...acceptsOf(commentsOf([extraction])),
          hasDoc: true,
        };
        units.push({
          unit,
          doc,
          docComment: comment,
          declaration: statement,
          nameNode: statement.name,
          sourceFile: sf,
          calleeDeclarations: [],
        });
      }
    }
  }

  // Second pass: callee declarations → surface unit ids ("how" for docs, composition for resolution).
  const byDeclaration = new Map<ts.Node, string>();
  for (const u of units) byDeclaration.set(u.declaration, u.unit.id);
  for (const u of units) {
    const calls = new Set<string>();
    for (const decl of u.calleeDeclarations) {
      const id = byDeclaration.get(decl);
      if (id && id !== u.unit.id) calls.add(id);
    }
    u.unit.operationCalls = [...calls].sort();
  }
  return {
    units,
    ports,
    docMessages,
    truncatedCollections: [...truncatedCollections.values()].sort(
      (a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name),
    ),
  };
}

/** Strips `as T`, `satisfies T`, `!` and parentheses around an initializer. */
/**
 * The function of `sf` an identifier names: a function declaration with a body, or a `const`
 * initialised with an arrow or function expression. Anything else (an import, a call result)
 * gives `undefined`.
 */
function sameModuleFunction(
  host: ProgramHost,
  id: ts.Identifier,
  sf: ts.SourceFile,
): ts.SignatureDeclaration | undefined {
  for (const decl of host.declarationsOf(id)) {
    if (decl.getSourceFile() !== sf) continue;
    if (ts.isFunctionDeclaration(decl) && decl.body) return decl;
    if (ts.isVariableDeclaration(decl) && decl.initializer) {
      const init = unwrapExpression(decl.initializer);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
    }
  }
  return undefined;
}

/** Adds the lines of `impl`'s declaration to the unit's helper ranges, so mutants there map to it. */
function withImplRange(
  result: Pick<Unit, "decisions" | "helperRanges" | "constantRanges">,
  impl: ts.SignatureDeclaration | undefined,
  sf: ts.SourceFile,
): Pick<Unit, "decisions" | "helperRanges" | "constantRanges"> {
  if (!impl) return result;
  let owner: ts.Node = impl;
  while (!ts.isFunctionDeclaration(owner) && !ts.isVariableStatement(owner) && owner.parent && owner.parent !== sf)
    owner = owner.parent;
  const range = { line: lineOf(sf, owner.getStart(sf)), endLine: lineOf(sf, owner.getEnd()) };
  const ranges = [...(result.helperRanges ?? []), range].sort((x, y) => x.line - y.line || x.endLine - y.endLine);
  return { ...result, helperRanges: ranges };
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current)
  )
    current = current.expression;
  return current;
}

function callSignatureOf(host: ProgramHost, nameNode: ts.Node): ts.Signature | undefined {
  return host.checker.getTypeAtLocation(nameNode).getCallSignatures()[0];
}

function isCallable(host: ProgramHost, nameNode: ts.Node): boolean {
  return callSignatureOf(host, nameNode) !== undefined;
}

function callableParams(host: ProgramHost, nameNode: ts.Node): Unit["params"] {
  const signature = callSignatureOf(host, nameNode);
  if (!signature) return [];
  return signature.getParameters().map((symbol) => {
    const declaration = symbol.valueDeclaration;
    const optional =
      declaration !== undefined &&
      ts.isParameter(declaration) &&
      (declaration.questionToken !== undefined ||
        declaration.initializer !== undefined ||
        declaration.dotDotDotToken !== undefined);
    return {
      name: symbol.getName(),
      type: host.checker.typeToString(
        host.checker.getTypeOfSymbolAtLocation(symbol, nameNode),
        nameNode,
        ts.TypeFormatFlags.NoTruncation,
      ),
      optional,
    };
  });
}

function callableReturns(host: ProgramHost, nameNode: ts.Node): string {
  const signature = callSignatureOf(host, nameNode);
  if (!signature) return "unknown";
  return host.checker.typeToString(signature.getReturnType(), nameNode, ts.TypeFormatFlags.NoTruncation);
}

/** `@acceptFinding` tags of a unit's doc comments, with their source lines. */
function acceptsOf(docs: ReadonlyArray<{ doc: ParsedDoc; docLine: number }>): Pick<Unit, "accepts"> {
  const accepts = docs.flatMap((d) =>
    d.doc.acceptFindings.map((a) => ({
      rule: a.rule,
      target: a.target,
      reason: a.reason,
      line: d.docLine + a.lineOffset,
    })),
  );
  return accepts.length > 0 ? { accepts } : {};
}
