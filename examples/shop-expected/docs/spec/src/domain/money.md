# src/domain/money.ts

_Generated (timestamp omitted)._

## addMoney

`addMoney(a: Money, b: Money): Money`  
src/domain/money.ts:20

Adds two amounts of the same currency.

### Why

Mixing currencies is a programming error, not user input, so it throws instead of returning a result type.

### Parameters

| Name | Type | Constraint |
|---|---|---|
| `a` | `Money` | First operand. |
| `b` | `Money` | Second operand; must share `a.currency`. |

Throws: `RangeError`  
Side effects: none  

### How it runs (extracted from the implementation)

_Calls no ports._

Referenced by: `src/application/place-order.ts`, `src/main.ts`

### Tests

- addMoney › adds amounts of the same currency — tests/domain/money.test.ts:5
- addMoney › throws RangeError when the currencies differ — tests/domain/money.test.ts:11
