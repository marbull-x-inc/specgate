/**
 * @packageDocumentation
 * The machine clock, behind the `Clock` port.
 */
import type { Clock } from "../ports/clock.ts";

/** Reads the machine clock. Negative case for `pure-clock`: an io file may read the clock. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
