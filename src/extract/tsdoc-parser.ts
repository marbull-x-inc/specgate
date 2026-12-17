import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type DocBlock,
  DocCodeSpan,
  DocErrorText,
  DocEscapedText,
  DocExcerpt,
  DocFencedCode,
  DocHtmlEndTag,
  DocHtmlStartTag,
  DocInlineTag,
  DocLinkTag,
  type DocNode,
  DocParagraph,
  DocPlainText,
  DocSoftBreak,
  type ParserContext,
  TSDocConfiguration,
  TSDocParser,
  TSDocTagDefinition,
  TSDocTagSyntaxKind,
} from "@microsoft/tsdoc";
import { fileExists } from "../util/paths.ts";

export interface DocTagged {
  text: string;
  /** Line offset inside the comment (0-based). */
  lineOffset: number;
}

export interface DocThrowsTag extends DocTagged {
  /** The type of the leading `{@link X}`, when there is one */
  errorType: string | undefined;
}

export interface ParsedDoc {
  summary: string;
  remarks: string | undefined;
  params: Map<string, string>;
  returns: string | undefined;
  /** The code spans (backticks) of `@returns`, verbatim; the only part of its prose specgate matches. */
  returnsCodeSpans: string[];
  throws: DocThrowsTag[];
  supersedes: string | undefined;
  /** `@acceptFinding <rule-id> <value> <reason>`; fields are empty when missing */
  acceptFindings: Array<{ rule: string; target: string; reason: string; lineOffset: number }>;
  isPort: boolean;
  /** `@query`: a port method that only reads. */
  isQuery: boolean;
  /** `@command`: a port method that changes the state behind the port. */
  isCommand: boolean;
  /** `@sideEffect` blocks: the prose, and its code spans naming ports. */
  sideEffects: Array<{ text: string; codeSpans: string[]; lineOffset: number }>;
  messages: Array<{ text: string; lineOffset: number }>;
}

/** Tag definitions shipped with the package; used when the repo has no tsdoc.json. */
export function builtinTagDefinitions(): TSDocTagDefinition[] {
  const block = (tagName: string, allowMultiple: boolean) =>
    new TSDocTagDefinition({ tagName, syntaxKind: TSDocTagSyntaxKind.BlockTag, allowMultiple });
  const modifier = (tagName: string) => new TSDocTagDefinition({ tagName, syntaxKind: TSDocTagSyntaxKind.ModifierTag });
  return [
    block("@supersedes", false),
    block("@acceptFinding", true),
    block("@sideEffect", true),
    modifier("@port"),
    modifier("@query"),
    modifier("@command"),
  ];
}

interface TsdocJson {
  extends?: string[];
  noStandardTags?: boolean;
  tagDefinitions?: Array<{ tagName: string; syntaxKind: "block" | "inline" | "modifier"; allowMultiple?: boolean }>;
  supportForTags?: Record<string, boolean>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTsdocJson(path: string): TsdocJson {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(raw)) throw new Error(`${path}: not an object`);
  const out: TsdocJson = {};
  if (Array.isArray(raw["extends"])) out.extends = raw["extends"].filter((e): e is string => typeof e === "string");
  if (typeof raw["noStandardTags"] === "boolean") out.noStandardTags = raw["noStandardTags"];
  if (Array.isArray(raw["tagDefinitions"])) {
    out.tagDefinitions = [];
    for (const def of raw["tagDefinitions"]) {
      if (!isRecord(def) || typeof def["tagName"] !== "string")
        throw new Error(`${path}: tagDefinitions entries need a tagName`);
      const kind = def["syntaxKind"];
      if (kind !== "block" && kind !== "inline" && kind !== "modifier")
        throw new Error(`${path}: ${def["tagName"]} has an invalid syntaxKind`);
      out.tagDefinitions.push({
        tagName: def["tagName"],
        syntaxKind: kind,
        ...(typeof def["allowMultiple"] === "boolean" ? { allowMultiple: def["allowMultiple"] } : {}),
      });
    }
  }
  if (isRecord(raw["supportForTags"])) {
    out.supportForTags = {};
    for (const [k, v] of Object.entries(raw["supportForTags"])) if (typeof v === "boolean") out.supportForTags[k] = v;
  }
  return out;
}

const SHIPPED_TSDOC_JSON = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "tsdoc.json");

function resolveExtends(entry: string, fromDir: string): string {
  if (entry.startsWith(".") || entry.startsWith("/")) return resolve(fromDir, entry);
  try {
    return createRequire(join(fromDir, "noop.js")).resolve(entry);
  } catch {
    // Inside this package (tests, fixtures) the package is not installed under node_modules.
    if (entry === "@marbull-x-inc/specgate/tsdoc.json") return SHIPPED_TSDOC_JSON;
    throw new Error(`Unable to resolve "extends" reference to "${entry}" from ${fromDir}`);
  }
}

/** Depth-first `extends` resolution, later files overriding earlier ones (TSDoc semantics). */
function loadTsdocChain(path: string, seen = new Set<string>()): TsdocJson[] {
  if (seen.has(path)) return [];
  seen.add(path);
  const json = readTsdocJson(path);
  const parents = (json.extends ?? []).flatMap((e) => loadTsdocChain(resolveExtends(e, dirname(path)), seen));
  return [...parents, json];
}

function applyTsdocJson(configuration: TSDocConfiguration, chain: TsdocJson[]): void {
  if (chain.some((c) => c.noStandardTags)) configuration.clear(true);
  const kinds = {
    block: TSDocTagSyntaxKind.BlockTag,
    inline: TSDocTagSyntaxKind.InlineTag,
    modifier: TSDocTagSyntaxKind.ModifierTag,
  } as const;
  for (const json of chain) {
    for (const def of json.tagDefinitions ?? []) {
      if (configuration.tryGetTagDefinition(def.tagName)) continue;
      configuration.addTagDefinition(
        new TSDocTagDefinition({
          tagName: def.tagName,
          syntaxKind: kinds[def.syntaxKind],
          allowMultiple: def.allowMultiple ?? false,
        }),
      );
    }
  }
  for (const json of chain) {
    for (const [tagName, supported] of Object.entries(json.supportForTags ?? {})) {
      const def = configuration.tryGetTagDefinition(tagName);
      if (def) configuration.setSupportForTag(def, supported);
    }
  }
}

/**
 * Builds the parser from `<root>/tsdoc.json` (with `extends` resolved through node resolution,
 * falling back to the shipped file for `@marbull-x-inc/specgate/tsdoc.json`) or from the built-in tags.
 * @returns The parser and the messages produced while loading the config, if any. A broken
 *   tsdoc.json still yields a parser with the built-in tags so that `check` can report the error
 *   instead of flagging every tag as undefined.
 */
export function createTsdocParser(root: string): { parser: TSDocParser; configMessages: string[] } {
  const configuration = new TSDocConfiguration();
  const configMessages: string[] = [];
  const configPath = resolve(root, "tsdoc.json");
  if (fileExists(configPath)) {
    try {
      applyTsdocJson(configuration, loadTsdocChain(configPath));
    } catch (error) {
      configMessages.push(error instanceof Error ? error.message : String(error));
      configuration.addTagDefinitions(builtinTagDefinitions());
    }
  } else {
    configuration.addTagDefinitions(builtinTagDefinitions());
  }
  return { parser: new TSDocParser(configuration), configMessages };
}

function firstExcerptPos(node: DocNode): number | undefined {
  if (node instanceof DocExcerpt) {
    const seq = node.content;
    const token = seq.tokens[0];
    return token?.range.pos;
  }
  for (const child of node.getChildNodes()) {
    const pos = firstExcerptPos(child);
    if (pos !== undefined) return pos;
  }
  return undefined;
}

function lineOffsetAt(context: ParserContext, pos: number | undefined): number {
  if (pos === undefined) return 0;
  const text = context.sourceRange.buffer;
  let line = 0;
  for (let i = context.sourceRange.pos; i < pos && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
}

/** Renders a node tree back to plain text. Links to code become the code's text. */
export function renderText(node: DocNode): string {
  if (node instanceof DocPlainText) return node.text;
  if (node instanceof DocSoftBreak) return " ";
  if (node instanceof DocEscapedText) return node.decodedText;
  if (node instanceof DocErrorText) return node.text;
  if (node instanceof DocCodeSpan) return `\`${node.code}\``;
  if (node instanceof DocFencedCode) return `\n${node.code}\n`;
  if (node instanceof DocHtmlStartTag || node instanceof DocHtmlEndTag) return node.emitAsHtml();
  if (node instanceof DocLinkTag) {
    if (node.codeDestination) return node.codeDestination.emitAsTsdoc();
    return node.linkText ?? node.urlDestination ?? "";
  }
  if (node instanceof DocInlineTag) return `{${node.tagName} ${node.tagContent}}`;
  if (node instanceof DocExcerpt) return "";
  const parts = node.getChildNodes().map(renderText);
  const joined = parts.join("");
  return node instanceof DocParagraph ? `${joined}\n` : joined;
}

/** The code of every code span under `node`, in order. Code spans are matched as exact tokens. */
export function codeSpansOf(node: DocNode): string[] {
  if (node instanceof DocCodeSpan) return [node.code];
  return node.getChildNodes().flatMap(codeSpansOf);
}

function blockText(block: DocBlock): string {
  return renderText(block.content).replace(/\s+/g, " ").trim();
}

function leadingLinkOf(block: DocBlock): { errorType: string | undefined; rest: DocNode[] } {
  const section = block.content;
  const firstParagraph = section.getChildNodes().find((n) => n instanceof DocParagraph);
  if (!(firstParagraph instanceof DocParagraph)) return { errorType: undefined, rest: [] };
  const children = firstParagraph.getChildNodes();
  for (const child of children) {
    if (child instanceof DocPlainText && child.text.trim() === "") continue;
    if (child instanceof DocSoftBreak) continue;
    if (child instanceof DocLinkTag && child.codeDestination) {
      return { errorType: child.codeDestination.emitAsTsdoc(), rest: [] };
    }
    break;
  }
  return { errorType: undefined, rest: [] };
}

function stripLeadingLink(text: string, errorType: string | undefined): string {
  if (!errorType) return text;
  return text.startsWith(errorType) ? text.slice(errorType.length).trim() : text;
}

/** A JSDoc type in braces, `{TypeError} when …`. */
const JSDOC_THROWS_TYPE = /^\{\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\}\s*/;
/** A plain-text error name as the first word, `Error if …`, `errors.ParseError when …`. */
const PLAIN_THROWS_TYPE = /^((?:[A-Za-z_$][\w$]*\.)*(?:[A-Z][\w$]*)?(?:Error|Exception))(?![\w$.])\s*/;

/**
 * The error a `@throws` names: a leading `{@link X}` (TSDoc), else a leading `{X}` (JSDoc), else
 * a first word that is an identifier ending in `Error` or `Exception` (`@throws Error if …`).
 */
function throwsTagOf(block: DocBlock, text: string): { errorType: string | undefined; text: string } {
  const { errorType } = leadingLinkOf(block);
  if (errorType !== undefined) return { errorType, text: stripLeadingLink(text, errorType) };
  const match = JSDOC_THROWS_TYPE.exec(text) ?? PLAIN_THROWS_TYPE.exec(text);
  const named = match?.[1];
  if (match === null || named === undefined) return { errorType: undefined, text };
  return { errorType: named, text: text.slice(match[0].length).trim() };
}

/**
 * `{type} [name.path=default] - text`: a JSDoc `@param` TSDoc gives no name for (a dotted or
 * defaulted name in brackets). The name keeps its path (`options.strict`).
 */
const JSDOC_PARAM =
  /^(?:\{[^}]*\}\s*)?(\[)?\s*([A-Za-z_$][\w$]*(?:\[\])?(?:\.[A-Za-z_$][\w$]*(?:\[\])?)*)\s*(?:=[^\]]*)?(\])?\s*(?:-\s*)?/;

function jsdocParamOf(text: string): { name: string; text: string } | undefined {
  const match = JSDOC_PARAM.exec(text);
  const name = match?.[2];
  if (match === null || name === undefined) return undefined;
  // An opening bracket needs its closing one; otherwise this is prose, not a name.
  if ((match[1] === undefined) !== (match[3] === undefined)) return undefined;
  return { name, text: text.slice(match[0].length).trim() };
}

/**
 * `<rule-id> <value> <reason>`. The value is one token; a double-quoted token may hold spaces
 * (`"amount > 100"`, `EqualityOperator:"amount > 100"`).
 */
export function splitAcceptFinding(text: string): { rule: string; target: string; reason: string } {
  const flat = text.replace(/\s+/g, " ").trim();
  const rule = /^\S*/.exec(flat)?.[0] ?? "";
  const rest = flat.slice(rule.length).trimStart();
  const target = /^(?:[^\s"]|"[^"]*")*/.exec(rest)?.[0] ?? "";
  return { rule, target, reason: rest.slice(target.length).trim() };
}

const JSDOC_MESSAGE_PREFIXES = ["tsdoc-undefined-tag", "tsdoc-param-tag-", "tsdoc-malformed-inline-tag"];

/**
 * Parses one doc comment.
 *
 * @param commentText - The full `/** ... *\/` text as it appears in the source.
 * @param options - `jsdoc`: drop the messages that only say the comment follows JSDoc rather
 *   than TSDoc (unknown block tags such as `@name` / `@category`, `{type}` and `[optional]` in
 *   `@param`, a missing hyphen, `{` in prose and examples). The content is still parsed.
 * @returns Structured tags. `messages` holds TSDoc syntax problems and unknown tags; the
 *   caller decides their severity.
 */
export function parseDocComment(
  parser: TSDocParser,
  commentText: string,
  options: { jsdoc?: boolean } = {},
): ParsedDoc {
  const context = parser.parseString(commentText);
  const comment = context.docComment;
  const params = new Map<string, string>();
  for (const p of comment.params.blocks) {
    const text = blockText(p);
    if (p.parameterName !== "") {
      params.set(p.parameterName, text);
      continue;
    }
    const recovered = jsdocParamOf(text);
    if (recovered !== undefined) params.set(recovered.name, recovered.text);
    else params.set("", text);
  }

  const throwsTags: DocThrowsTag[] = [];
  let supersedes: string | undefined;
  const sideEffects: ParsedDoc["sideEffects"] = [];
  const acceptFindings: ParsedDoc["acceptFindings"] = [];

  for (const block of comment.customBlocks) {
    const tag = block.blockTag.tagNameWithUpperCase;
    const lineOffset = lineOffsetAt(context, firstExcerptPos(block));
    const text = blockText(block);
    switch (tag) {
      case "@SUPERSEDES":
        supersedes = text;
        break;
      case "@ACCEPTFINDING":
        acceptFindings.push({ ...splitAcceptFinding(text), lineOffset });
        break;
      case "@THROWS":
        throwsTags.push({ ...throwsTagOf(block, text), lineOffset });
        break;
      case "@SIDEEFFECT":
        sideEffects.push({ text, codeSpans: codeSpansOf(block.content), lineOffset });
        break;
      default:
        break;
    }
  }
  // HTML and escaping pedantry is noise for prose such as "end < start" or "// =>"; keep structural problems.
  const IGNORED_MESSAGE_PREFIXES = [
    "tsdoc-html-",
    "tsdoc-malformed-html",
    "tsdoc-escape-",
    ...(options.jsdoc ? JSDOC_MESSAGE_PREFIXES : []),
  ];
  const messages = context.log.messages
    .filter((m) => !IGNORED_MESSAGE_PREFIXES.some((prefix) => m.messageId.startsWith(prefix)))
    .map((m) => ({ text: m.unformattedText, lineOffset: lineOffsetAt(context, m.textRange.pos) }));

  return {
    summary: renderText(comment.summarySection).replace(/\s+/g, " ").trim(),
    remarks: comment.remarksBlock ? blockText(comment.remarksBlock) : undefined,
    params,
    returns: comment.returnsBlock ? blockText(comment.returnsBlock) : undefined,
    returnsCodeSpans: comment.returnsBlock ? codeSpansOf(comment.returnsBlock.content) : [],
    throws: throwsTags,
    supersedes,
    acceptFindings,
    isPort: comment.modifierTagSet.hasTagName("@port"),
    isQuery: comment.modifierTagSet.hasTagName("@query"),
    isCommand: comment.modifierTagSet.hasTagName("@command"),
    sideEffects,
    messages,
  };
}

/**
 * One doc for several comments: the comments before one declaration (TypeScript attaches them
 * all) or those of an operation's overloads.
 *
 * @param docs - In priority order: a single value (summary, remarks, `@returns`, a `@param`'s text)
 *   comes from the first doc that has it. Lists (throws, side effects) and code spans are joined.
 * @returns `undefined` when `docs` is empty. Line offsets stay relative to each comment, so
 *   a caller that reports lines reads the separate docs.
 */
export function mergeDocs(docs: readonly ParsedDoc[]): ParsedDoc | undefined {
  const [first, ...rest] = docs;
  if (first === undefined) return undefined;
  if (rest.length === 0) return first;
  const params = new Map<string, string>();
  for (const d of docs) for (const [name, text] of d.params) if (!params.has(name)) params.set(name, text);
  return {
    summary: docs.find((d) => d.summary !== "")?.summary ?? "",
    remarks: docs.find((d) => d.remarks !== undefined)?.remarks,
    params,
    returns: docs.find((d) => d.returns !== undefined)?.returns,
    returnsCodeSpans: [...new Set(docs.flatMap((d) => d.returnsCodeSpans))],
    throws: docs.flatMap((d) => d.throws),
    supersedes: docs.find((d) => d.supersedes !== undefined)?.supersedes,
    acceptFindings: docs.flatMap((d) => d.acceptFindings),
    isPort: docs.some((d) => d.isPort),
    isQuery: docs.some((d) => d.isQuery),
    isCommand: docs.some((d) => d.isCommand),
    sideEffects: docs.flatMap((d) => d.sideEffects),
    messages: docs.flatMap((d) => d.messages),
  };
}

export type { TSDocParser } from "@microsoft/tsdoc";
