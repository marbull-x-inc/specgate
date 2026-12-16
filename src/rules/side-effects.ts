import type { SideEffectUnit } from "../extract/side-effects.ts";

/**
 * Side effect rules (design 0005, phase 5).
 *
 * @remarks
 * `@sideEffect` is matched only by its code spans, against the port bindings on which the unit
 * reaches a `@command`. Messages quote the binding in double quotes, so
 * `@acceptFinding <rule> <binding> <reason>` on the unit accepts it.
 */
export type SideEffectRuleId = "side-effect-undeclared" | "side-effect-extra" | "side-effect-partial";

export interface SideEffectDraft {
  message: string;
  file: string;
  line: number;
  unit: string;
}

export function evaluateSideEffectRules(
  units: readonly SideEffectUnit[],
  emit: (rule: SideEffectRuleId, draft: SideEffectDraft) => void,
): void {
  for (const u of units) {
    const at = { file: u.file, line: u.line, unit: u.id };
    const declared = new Set(u.declared ?? []);
    for (const binding of u.computed)
      if (!declared.has(binding))
        emit("side-effect-undeclared", {
          ...at,
          message:
            u.declared === undefined
              ? `${u.id} changes "${binding}" through a @command method but has no @sideEffect`
              : `${u.id} changes "${binding}" through a @command method, but @sideEffect does not name it in a code span`,
        });
    const computed = new Set(u.computed);
    for (const binding of declared)
      if (!computed.has(binding))
        emit("side-effect-extra", {
          ...at,
          message: `${u.id} names "${binding}" in @sideEffect, but reaches no @command method on it`,
        });
    for (const p of u.partial)
      emit("side-effect-partial", {
        ...at,
        line: p.escapeLine,
        message: `${u.id}: "${p.escape}" (line ${p.escapeLine}) can throw after "${p.command}" (line ${p.commandLine}) has changed state; run both in a transaction listed in sideEffects.transactions, or return the failure as a value`,
      });
  }
}
