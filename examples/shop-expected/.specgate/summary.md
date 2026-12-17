## specgate check (advisory)

| Units | Without test | Tests | Calling no unit |
|---:|---:|---:|---:|
| 8 | 1 | 7 | 0 |

Findings: ❌ 8 fail · ⚠️ 0 warn · ℹ️ 0 info

| | Rule | Where | Message |
|---|---|---|---|
| ❌ | `unit-no-test` | src/application/cancel-order.ts:13 | CancelOrderUseCase#cancelOrder is in a pure file but no test calls it (directly, through a function of the test file or an each table) |
| ❌ | `doc-summary` | src/application/cancel-order.ts:13 | method CancelOrderUseCase#cancelOrder has no doc comment; write one with a summary |
| ❌ | `doc-param` | src/application/cancel-order.ts:13 | method CancelOrderUseCase#cancelOrder has no @param for parameter "orderId" |
| ❌ | `doc-throws` | src/application/cancel-order.ts:13 | CancelOrderUseCase#cancelOrder can throw "OrderNotFoundError" but no @throws {@link OrderNotFoundError} names it |
| ❌ | `side-effect-undeclared` | src/application/cancel-order.ts:13 | CancelOrderUseCase#cancelOrder changes "orders" through a @command method but has no @sideEffect |
| ❌ | `side-effect-undeclared` | src/application/cancel-order.ts:13 | CancelOrderUseCase#cancelOrder changes "tx" through a @command method but has no @sideEffect |
| ❌ | `pure-clock` | src/application/cancel-order.ts:19 | CancelOrderUseCase#cancelOrder: "new Date()" reads the clock; receive the time, or a clock port, as a parameter |
| ❌ | `pure-instance-mutation` | src/application/cancel-order.ts:19 | CancelOrderUseCase#cancelOrder: "this.lastCancelledAt = new Date()" changes the instance outside its constructor; mutates the instance; return a new instance or value instead |

<details><summary>Completeness by unit</summary>

| Unit | Tests | Property test | Side effects |
|---|---|---|---|
| `CancelOrderUseCase#cancelOrder` | — | — | `orders`, `tx` |
| `PlaceOrderUseCase#placeOrder` | 2 | no | `notifications`, `orders`, `tx` |
| `addMoney` | 2 | no | none |
| `isWithinPeriod` | 3 | no | none |

</details>

