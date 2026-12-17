import type { PurityRuleId, PurityViolation } from "../extract/purity.ts";

/**
 * Anti-pattern rules in `pure` files (design 0005, phase 2).
 *
 * @remarks
 * Each finding quotes the expression in double quotes, so `@acceptFinding <rule> "<expression>"
 * <reason>` on the enclosing unit accepts it.
 */
export interface PurityDraft {
  message: string;
  file: string;
  line: number;
  unit?: string;
}

const ADVICE: Readonly<Record<PurityRuleId, string>> = {
  "pure-clock": "reads the clock; receive the time, or a clock port, as a parameter",
  "pure-locale": "depends on the time zone or locale of the machine",
  "pure-random": "reads a random source; receive the value, or an id or random port, as a parameter",
  "pure-env": "reads the process environment; receive the value as a parameter",
  "pure-io-global": "performs I/O through a global; receive a port as a parameter",
  "pure-timer": "schedules work on a timer; receive a scheduler port as a parameter",
  "pure-log": "logs; return the information and log it in an io file",
  "pure-module-state": "keeps state in the module; pass state through parameters and results",
  "pure-hidden-injection": "obtains its own implementation; let the caller pass it in",
  "pure-param-mutation": "mutates an argument; return a new value instead",
  "pure-instance-mutation": "mutates the instance; return a new instance or value instead",
  "pure-react-hook":
    "cannot be called as a plain function; list the file in `files.io` and keep the logic in pure functions the hook calls",
  "call-unresolved": "give the callee a type (a declaration, `@types` package or port) so the call can be checked",
  "throw-non-error": "throws a value that is not an Error; throw an Error subclass so its type can be named in @throws",
};

export function evaluatePurityRules(
  violations: readonly PurityViolation[],
  emit: (rule: PurityRuleId, draft: PurityDraft) => void,
): void {
  for (const v of violations) {
    const why = v.detail === undefined ? ADVICE[v.rule] : `${v.detail}; ${ADVICE[v.rule]}`;
    emit(v.rule, {
      message: `${v.unit ?? v.file}: "${v.expression}" ${why}`,
      file: v.file,
      line: v.line,
      ...(v.unit !== undefined ? { unit: v.unit } : {}),
    });
  }
}
