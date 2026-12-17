# src/application/cancel-order.ts

_Generated (timestamp omitted)._

## CancelOrderUseCase#cancelOrder

`CancelOrderUseCase#cancelOrder(orderId: string): Promise<void>`  
src/application/cancel-order.ts:13

### Parameters

| Name | Type | Constraint |
|---|---|---|
| `orderId` | `string` |  |

Throws: `OrderNotFoundError`  
Side effects: `orders`, `tx`  

### How it runs (extracted from the implementation)

| Port | Member | Calls |
|---|---|---|
| `TransactionRunner` | `run` | 1 |
| `OrderRepository` | `findById` | 1 |
| `OrderRepository` | `save` | 1 |

Referenced by: `src/main.ts`
