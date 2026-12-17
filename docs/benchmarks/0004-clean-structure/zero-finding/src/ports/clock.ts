/**
 * The current time.
 * @port
 */
export interface Clock {
  /**
   * Reads the current time.
   * @returns The current time.
   * @query
   */
  now(): Date;
}
