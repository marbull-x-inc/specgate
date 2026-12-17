# src/application/place-order.ts

_Generated (timestamp omitted)._

## PlaceOrderUseCase#placeOrder

`PlaceOrderUseCase#placeOrder(accountId: string, items: OrderItem[]): Promise<string>`  
src/application/place-order.ts:39

Places an order for the given items and notifies the account.

### Why

The order is stored and the notification recorded in one transaction, so a failed store never produces a message.

### Parameters

| Name | Type | Constraint |
|---|---|---|
| `accountId` | `string` | Owner of the order. |
| `items` | `OrderItem[]` | At least one item; all prices share one currency. |

Throws: `EmptyOrderError`, `RangeError`  
Side effects: `notifications`, `orders`, `tx`  

### How it runs (extracted from the implementation)

| Port | Member | Calls |
|---|---|---|
| `Clock` | `now` | 1 |
| `TransactionRunner` | `run` | 1 |
| `OrderRepository` | `save` | 1 |
| `NotificationGateway` | `orderPlaced` | 1 |

Calls public operations: [`addMoney`](#addmoney)

Referenced by: `src/main.ts`

### Tests

- PlaceOrderUseCase › stores a PLACED order with the summed total and notifies once — tests/application/place-order.test.ts:28
- PlaceOrderUseCase › rejects an empty item list and stores nothing — tests/application/place-order.test.ts:40
