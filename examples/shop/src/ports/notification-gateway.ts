/**
 * Outbound notifications. Tests observe what was recorded, not how it was sent.
 * @port
 */
export interface NotificationGateway {
  /**
   * Records that an order was placed, for the account to be told.
   * @param accountId - The account to notify.
   * @param orderId - The order placed.
   * @command
   */
  orderPlaced(accountId: string, orderId: string): Promise<void>;
}
