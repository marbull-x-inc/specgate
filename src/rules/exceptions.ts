import type { ExceptionUnit } from "../extract/exceptions.ts";

/**
 * `doc-throws` (design 0005, phase 4): the `@throws {@link X}` tags of a unit in a `pure` file
 * name exactly the error types the exception flow computes, matched by name.
 *
 * @remarks
 * The message quotes the type in double quotes, so `@acceptFinding doc-throws <Type> <reason>`
 * on the unit accepts it.
 */
export interface ExceptionDraft {
  message: string;
  file: string;
  line: number;
  unit: string;
}

export function evaluateExceptionRules(
  units: readonly ExceptionUnit[],
  emit: (rule: "doc-throws", draft: ExceptionDraft) => void,
): void {
  for (const u of units) {
    const documented = new Set(u.documented);
    const computed = new Set(u.computed);
    for (const name of u.computed)
      if (!documented.has(name))
        emit("doc-throws", {
          message: `${u.id} can throw "${name}" but no @throws {@link ${name}} names it`,
          file: u.file,
          line: u.line,
          unit: u.id,
        });
    for (const name of new Set(u.documented))
      if (!computed.has(name))
        emit("doc-throws", {
          message: `${u.id} has @throws {@link ${name}}, but nothing it runs throws "${name}"`,
          file: u.file,
          line: u.line,
          unit: u.id,
        });
  }
}
