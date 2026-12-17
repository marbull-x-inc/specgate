import type { Money } from "../domain/money.ts";

/** A stored order. */
export interface Order {
  /** Unique id of the order. */
  orderId: string;
  /** Owner of the order. */
  accountId: string;
  /** Sum of the item prices. */
  total: Money;
  /** `PLACED` until cancelled. */
  status: "PLACED" | "CANCELLED";
}

/**
 * Persistence of orders.
 * @port
 */
export interface OrderRepository {
  /**
   * Reads one order.
   * @param orderId - The id to look up.
   * @returns The order, or `null` when no order has the id.
   * @query
   */
  findById(orderId: string): Promise<Order | null>;
  /**
   * Stores an order, replacing one with the same id.
   * @param order - The order to store.
   * @command
   */
  save(order: Order): Promise<void>;
  /**
   * Lists the orders of an account.
   * @param accountId - The owner.
   * @returns The orders, oldest first.
   * @query
   */
  listByAccount(accountId: string): Promise<Order[]>;
}
