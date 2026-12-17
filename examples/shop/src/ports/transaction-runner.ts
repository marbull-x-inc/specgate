/**
 * Opens a transaction boundary; everything inside `fn` commits or rolls back together.
 * @port
 */
export interface TransactionRunner {
  /**
   * Runs `fn` in one transaction.
   * @param fn - The work to run.
   * @returns What `fn` returns.
   * @command
   */
  run<T>(fn: () => Promise<T>): Promise<T>;
}
