/** An order was placed with no items. */
export class EmptyOrderError extends Error {
  constructor() {
    super("order has no items");
  }
}

/** No order has the given id. */
export class OrderNotFoundError extends Error {
  constructor(public readonly orderId: string) {
    super(`order not found: ${orderId}`);
  }
}
