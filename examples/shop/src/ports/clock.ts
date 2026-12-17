/**
 * Current time. Domain and application code never read the clock directly.
 * @port
 */
export interface Clock {
  /**
   * The current instant.
   * @returns The current time.
   * @query
   */
  now(): Date;
}
