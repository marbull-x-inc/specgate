import type { ContractExtraction } from "../extract/contract.ts";

/**
 * Documented-contract rules (design 0005, phase 3).
 *
 * @remarks
 * Every rule compares exact tokens: `@param` names with parameter names, code spans of
 * `@returns` with the values the result type can take, tags with what the declaration is. No
 * rule reads the meaning of a sentence. A message quotes the missing item in double quotes, so
 * `@acceptFinding <rule> <item> <reason>` on the unit can accept it.
 */
export type ContractRuleId =
  | "doc-summary"
  | "doc-param"
  | "doc-returns"
  | "doc-returns-variant"
  | "doc-type-property"
  | "port-method-kind"
  | "doc-io-file";

export interface ContractDraft {
  message: string;
  file: string;
  line: number;
  unit?: string;
}

const KIND_NAME = { function: "function", method: "method", port: "port", type: "type", entry: "module" } as const;

export function evaluateContractRules(
  input: ContractExtraction,
  emit: (rule: ContractRuleId, draft: ContractDraft) => void,
): void {
  for (const u of input.units) {
    const at = { file: u.file, line: u.line, unit: u.id };
    const what = `${KIND_NAME[u.kind]} ${u.id}`;
    if (u.summary === "")
      emit("doc-summary", {
        ...at,
        message: u.hasDoc
          ? `the doc comment of ${what} has no summary; start it with what the ${KIND_NAME[u.kind]} does`
          : `${what} has no doc comment; write one with a summary`,
      });

    const documented = new Set(u.documentedParams);
    for (const name of u.params)
      if (!documented.has(name))
        emit("doc-param", { ...at, message: `${what} has no @param for parameter ${JSON.stringify(name)}` });
    if (!u.destructured) {
      const declared = new Set(u.params);
      // A JSDoc property path (`options.strict`, `items[].id`) documents a property of its root.
      for (const name of u.documentedParams)
        if (!declared.has(name.split(/[.[]/, 1)[0] ?? name))
          emit("doc-param", {
            ...at,
            message: `${what} documents @param ${JSON.stringify(name)}, but has no parameter of that name`,
          });
    }

    const result = u.result;
    if (result === undefined || result.void) continue;
    if (!u.hasReturns) {
      const listed = result.variants.map((v) => `\`${v.spellings[0] ?? v.token}\``).join(", ");
      emit("doc-returns", {
        ...at,
        message: `${what} returns a value but has no @returns${listed ? `; it must name ${listed}` : ""}`,
      });
      continue;
    }
    const spans = new Set(u.returnsCodeSpans);
    for (const v of result.variants)
      if (!v.spellings.some((s) => spans.has(s)))
        emit("doc-returns-variant", {
          ...at,
          message: `@returns of ${what} does not name ${JSON.stringify(v.token)} (${v.kind}) in a code span; write \`${v.spellings[0] ?? v.token}\``,
        });
  }

  for (const t of input.types)
    for (const p of t.undocumented)
      emit("doc-type-property", {
        file: t.file,
        line: p.line,
        unit: t.usedBy,
        message: `property ${JSON.stringify(p.property)} of ${t.name} has no doc comment; ${t.name} is part of the contract of ${t.usedBy}`,
      });

  for (const m of input.portMethods) {
    if (m.query !== m.command) continue;
    emit("port-method-kind", {
      file: m.file,
      line: m.line,
      unit: m.port,
      message: m.query
        ? `port method ${m.port}#${m.method} (${JSON.stringify(m.method)}) carries both @query and @command; keep the one it is`
        : `port method ${m.port}#${m.method} (${JSON.stringify(m.method)}) carries neither @query nor @command; mark whether it only reads or changes the state behind the port`,
    });
  }

  for (const f of input.ioFiles)
    if (!f.documented)
      emit("doc-io-file", {
        file: f.file,
        line: 1,
        message: `${f.file} is an io file without a @packageDocumentation comment; say what it connects to`,
      });
}
