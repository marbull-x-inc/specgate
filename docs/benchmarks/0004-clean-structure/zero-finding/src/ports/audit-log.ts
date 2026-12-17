/**
 * The audit trail.
 * @port
 */
export interface AuditLog {
  /**
   * Lists the entries about one subject.
   * @param subject - The subject id.
   * @returns The entries, oldest first.
   * @query
   */
  list(subject: string): Promise<string[]>;
  /**
   * Appends one entry.
   * @param subject - The subject id.
   * @param entry - The entry text.
   * @command
   */
  append(subject: string, entry: string): Promise<void>;
}
