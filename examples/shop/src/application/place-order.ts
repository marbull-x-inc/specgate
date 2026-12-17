import { addMoney, type Money } from "../domain/money.ts";
import { EmptyOrderError } from "../errors.ts";
import type { Clock } from "../ports/clock.ts";
import type { NotificationGateway } from "../ports/notification-gateway.ts";
import type { OrderRepository } from "../ports/order-repository.ts";
import type { TransactionRunner } from "../ports/transaction-runner.ts";

/** One line of an order. */
export interface OrderItem {
  /** Stock-keeping unit of the product. */
  sku: string;
  /** Price of one unit. */
  price: Money;
}

/** Places orders. */
export class PlaceOrderUseCase {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly notifications: NotificationGateway,
    private readonly clock: Clock,
  ) {}

  /**
   * Places an order for the given items and notifies the account.
   *
   * @remarks
   * The order is stored and the notification recorded in one transaction, so a failed store
   * never produces a message.
   * @param accountId - Owner of the order.
   * @param items - At least one item; all prices share one currency.
   * @returns The id of the new order.
   * @throws {@link EmptyOrderError} When `items` is empty; nothing is stored.
   * @throws {@link RangeError} When the prices mix currencies; nothing is stored.
   * @sideEffect Stores the order in `orders` and records a message in `notifications`, in one `tx`
   * transaction.
   */
  async placeOrder(accountId: string, items: OrderItem[]): Promise<string> {
    const first = items[0];
    if (!first) throw new EmptyOrderError();
    const total = items.slice(1).reduce((acc, item) => addMoney(acc, item.price), first.price);
    const orderId = `ord_${this.clock.now().getTime()}`;
    await this.tx.run(async () => {
      await this.orders.save({ orderId, accountId, total, status: "PLACED" });
      await this.notifications.orderPlaced(accountId, orderId);
    });
    return orderId;
  }
}
