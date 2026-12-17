import type { Clock } from "../ports/clock.ts";

/** Closed interval of time. */
export interface Period {
  /** First instant inside the period. */
  start: Date;
  /** Last instant inside the period; not before `start`. */
  end: Date;
}

/**
 * Tells whether the clock's current time falls inside the period.
 *
 * @remarks
 * Both ends are inclusive, so that an action at exactly `end` still counts.
 * @param period - The period, or `null` for no limit.
 * @param clock - Source of the current time.
 * @returns `true` when there is no period or now is inside it, `false` otherwise.
 */
export function isWithinPeriod(period: Period | null, clock: Clock): boolean {
  if (period === null) return true;
  const now = clock.now().getTime();
  return period.start.getTime() <= now && now <= period.end.getTime();
}
