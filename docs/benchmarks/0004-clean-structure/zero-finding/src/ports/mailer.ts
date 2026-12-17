/**
 * Outgoing mail.
 * @port
 */
export interface Mailer {
  /**
   * Sends one message.
   * @param to - The recipient address.
   * @param body - The message text.
   * @returns `true` when the provider accepted the message.
   * @command
   */
  send(to: string, body: string): Promise<boolean>;
}
