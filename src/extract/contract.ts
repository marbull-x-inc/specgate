import ts from "typescript";
import type { Config } from "../config/schema.ts";
import type { Unit } from "../ir/schema.ts";
import { relativeTo } from "../util/paths.ts";
import { docCommentOf, lineOf, type ProgramHost, packageDocCommentOf, type ResultShape } from "./program.ts";
import { fileClassifier } from "./structure.ts";
import type { ExtractedUnit } from "./surface.ts";
import { type ParsedDoc, parseDocComment, type TSDocParser } from "./tsdoc-parser.ts";

/**
 * What a documented contract must cover, read from the code and the types (design 0005, phase 3).
 *
 * @remarks
 * The list of items comes from the signature and the checker, never from the comment's prose. The
 * comment is read only for its tags, `@param` names and the code spans of `@returns`; the rules
 * compare those as exact tokens.
 */
export interface ContractExtraction {
  units: ContractUnit[];
  types: ContractTypeFacts[];
  portMethods: PortMethodFacts[];
  /** `io` surface files, with whether they carry a `@packageDocumentation` comment. */
  ioFiles: Array<{ file: string; documented: boolean }>;
}

export interface ContractUnit {
  id: string;
  kind: Unit["kind"];
  file: string;
  line: number;
  hasDoc: boolean;
  summary: string;
  /** Parameter names written as identifiers, in order. */
  params: string[];
  /** A parameter is destructured, so a `@param` name that matches none may still document it. */
  destructured: boolean;
  /** `@param` names, in the order the comment gives them. */
  documentedParams: string[];
  /** Absent for a port, whose methods are checked by `port-method-kind`. */
  result: ResultShape | undefined;
  hasReturns: boolean;
  returnsCodeSpans: string[];
}

export interface ContractTypeFacts {
  name: string;
  file: string;
  line: number;
  /** The first unit, in extraction order, that takes or returns the type. */
  usedBy: string;
  undocumented: Array<{ property: string; line: number }>;
}

export interface PortMethodFacts {
  port: string;
  method: string;
  file: string;
  line: number;
  query: boolean;
  command: boolean;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function isPortMethod(member: ts.TypeElement): boolean {
  if (ts.isMethodSignature(member)) return true;
  return ts.isPropertySignature(member) && member.type !== undefined && ts.isFunctionTypeNode(member.type);
}

/** Collects the contract facts of units in `pure` files and the `io` files' module comments. */
export function extractContract(
  host: ProgramHost,
  config: Config,
  parser: TSDocParser,
  extracted: readonly ExtractedUnit[],
  surfaceFiles: readonly string[],
): ContractExtraction {
  const classOf = fileClassifier(config);
  const parse = (sf: ts.SourceFile, node: ts.Node): { doc: ParsedDoc; line: number } | undefined => {
    const comment = docCommentOf(sf, node);
    return comment
      ? { doc: parseDocComment(parser, comment.text, { jsdoc: config.tsdoc.jsdoc }), line: lineOf(sf, comment.pos) }
      : undefined;
  };

  const units: ContractUnit[] = [];
  const types = new Map<ts.Node, ContractTypeFacts>();
  const portMethods: PortMethodFacts[] = [];
  for (const e of extracted) {
    const { unit, doc, sourceFile: sf } = e;
    if (classOf(unit.file) !== "pure") continue;
    if (unit.kind !== "function" && unit.kind !== "method" && unit.kind !== "port") continue;
    const isPort = unit.kind === "port";
    const result = isPort ? undefined : host.resultOf(e.declaration, e.nameNode);
    units.push({
      id: unit.id,
      kind: unit.kind,
      file: unit.file,
      line: unit.line,
      hasDoc: doc !== undefined,
      summary: unit.summary,
      params: unit.params.map((p) => p.name).filter((n) => IDENTIFIER.test(n)),
      destructured: unit.params.some((p) => !IDENTIFIER.test(p.name)),
      documentedParams: doc ? [...doc.params.keys()] : [],
      result,
      hasReturns: doc?.returns !== undefined,
      returnsCodeSpans: doc?.returnsCodeSpans ?? [],
    });

    if (isPort && ts.isInterfaceDeclaration(e.declaration)) {
      const byName = new Map<string, ts.TypeElement[]>();
      for (const m of e.declaration.members)
        if (isPortMethod(m) && m.name) byName.set(m.name.getText(sf), [...(byName.get(m.name.getText(sf)) ?? []), m]);
      for (const [method, group] of byName) {
        const docs = group.flatMap((m) => parse(sf, m)?.doc ?? []);
        const first = group[0];
        if (first === undefined) continue;
        portMethods.push({
          port: unit.id,
          method,
          file: unit.file,
          line: lineOf(sf, first.getStart(sf)),
          query: docs.some((d) => d.isQuery),
          command: docs.some((d) => d.isCommand),
        });
      }
      continue;
    }

    for (const t of host.contractTypesOf(e.declaration, e.nameNode)) {
      if (types.has(t.declaration)) continue;
      const tsf = t.declaration.getSourceFile();
      const file = relativeTo(config.root, tsf.fileName);
      const undocumented = t.members.flatMap((m) =>
        m.name !== undefined && docCommentOf(tsf, m) === undefined
          ? [{ property: m.name.getText(tsf), line: lineOf(tsf, m.getStart(tsf)) }]
          : [],
      );
      types.set(t.declaration, {
        name: t.name,
        file,
        line: lineOf(tsf, t.declaration.getStart(tsf)),
        usedBy: unit.id,
        undocumented,
      });
    }
  }

  const ioFiles: ContractExtraction["ioFiles"] = [];
  for (const absolute of [...surfaceFiles].sort()) {
    const file = relativeTo(config.root, absolute);
    if (classOf(file) !== "io") continue;
    const sf = host.program.getSourceFile(absolute);
    ioFiles.push({ file, documented: sf !== undefined && packageDocCommentOf(sf) !== undefined });
  }

  return { units, types: [...types.values()], portMethods, ioFiles };
}
