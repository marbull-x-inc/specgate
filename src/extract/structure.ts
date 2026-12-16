import { isBuiltin } from "node:module";
import ts from "typescript";
import type { Config } from "../config/schema.ts";
import type { FileClass, FileEntry } from "../ir/schema.ts";
import { globToRegExp, relativeTo } from "../util/paths.ts";
import { lineOf, type ProgramHost } from "./program.ts";

/**
 * File classes and the imports between them (design 0005, phase 1).
 *
 * @remarks
 * A file is `io` or `composition` when a glob of `files` matches it, and `pure` otherwise.
 * Classifying whole files makes "pure code never reaches I/O" a property of the import graph:
 * it holds when no `pure` file imports a value from an `io` file, an I/O module or a package
 * outside `pure.allow`, with no need to follow calls.
 */

/** Where an import leads. A relative or aliased specifier that resolves to no file is left out. */
export type ImportTarget =
  | { kind: "file"; path: string; class: FileClass }
  | { kind: "package"; name: string }
  | { kind: "builtin"; name: string };

export interface ImportEdge {
  /** The importing file, relative to root. */
  file: string;
  line: number;
  specifier: string;
  /** Erased at compile time: `import type`, `export type`, or named imports that are all `type`. */
  typeOnly: boolean;
  target: ImportTarget;
}

export interface StructureExtraction {
  /** The class of every surface file, sorted by path. */
  files: FileEntry[];
  /** Imports written in surface files, in file and line order. */
  imports: ImportEdge[];
}

/** Built-in modules that perform I/O; a `pure` file imports none of them (subpaths included). */
export const IO_BUILTINS: readonly string[] = [
  "node:child_process",
  "node:cluster",
  "node:dgram",
  "node:dns",
  "node:fs",
  "node:http",
  "node:http2",
  "node:https",
  "node:net",
  "node:readline",
  "node:tls",
  "node:worker_threads",
];

export function fileClassifier(config: Config): (relativePath: string) => FileClass {
  const io = config.files.io.map(globToRegExp);
  const composition = config.files.composition.map(globToRegExp);
  return (path) => {
    if (io.some((re) => re.test(path))) return "io";
    if (composition.some((re) => re.test(path))) return "composition";
    return "pure";
  };
}

/** `node:fs/promises` and `fs/promises` → `node:fs/promises`. */
export function builtinName(specifier: string): string {
  return specifier.startsWith("node:") ? specifier : `node:${specifier}`;
}

/** `node:fs/promises` → `node:fs`; the module a subpath belongs to. */
export function builtinModule(name: string): string {
  return name.split("/")[0] ?? name;
}

/** `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
export function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier);
}

/** Whether an import or export declaration binds only types. */
function isTypeOnlyDeclaration(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    const clause = node.exportClause;
    return clause !== undefined && ts.isNamedExports(clause) && clause.elements.length > 0
      ? clause.elements.every((e) => e.isTypeOnly)
      : false;
  }
  const clause = node.importClause;
  if (clause === undefined) return false; // `import "x"` runs the module
  if (clause.isTypeOnly) return true;
  if (clause.name !== undefined) return false;
  const bindings = clause.namedBindings;
  if (bindings === undefined || ts.isNamespaceImport(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every((e) => e.isTypeOnly);
}

/** The module specifiers a file names, with whether each binds only types. */
function specifiersOf(sf: ts.SourceFile): Array<{ specifier: string; typeOnly: boolean; pos: number }> {
  const out: Array<{ specifier: string; typeOnly: boolean; pos: number }> = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      out.push({ specifier: node.moduleSpecifier.text, typeOnly: isTypeOnlyDeclaration(node), pos: node.getStart(sf) });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      out.push({ specifier: node.moduleReference.expression.text, typeOnly: node.isTypeOnly, pos: node.getStart(sf) });
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const [first] = node.arguments;
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if ((isImport || isRequire) && first !== undefined && ts.isStringLiteralLike(first))
        out.push({ specifier: first.text, typeOnly: false, pos: node.getStart(sf) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

export function extractStructure(
  host: ProgramHost,
  config: Config,
  surfaceFiles: readonly string[],
): StructureExtraction {
  const classOf = fileClassifier(config);
  const files: FileEntry[] = [];
  const imports: ImportEdge[] = [];
  for (const absolute of [...surfaceFiles].sort()) {
    const path = relativeTo(config.root, absolute);
    files.push({ path, class: classOf(path) });
    const sf = host.program.getSourceFile(absolute);
    if (sf === undefined) continue;
    for (const { specifier, typeOnly, pos } of specifiersOf(sf)) {
      const target = targetOf(host, config.root, classOf, specifier, absolute);
      if (target !== undefined) imports.push({ file: path, line: lineOf(sf, pos), specifier, typeOnly, target });
    }
  }
  return { files, imports };
}

function targetOf(
  host: ProgramHost,
  root: string,
  classOf: (path: string) => FileClass,
  specifier: string,
  fromFile: string,
): ImportTarget | undefined {
  if (isBuiltin(specifier)) return { kind: "builtin", name: builtinName(specifier) };
  const resolved = host.resolveModule(specifier, fromFile);
  const bare = !specifier.startsWith(".") && !specifier.startsWith("/");
  if (resolved !== undefined && !resolved.external) {
    const path = relativeTo(root, resolved.file);
    // A workspace package outside root is a package, as anything under node_modules is.
    if (!path.startsWith("../")) return { kind: "file", path, class: classOf(path) };
  }
  return bare ? { kind: "package", name: packageName(specifier) } : undefined;
}
