# src/domain/period.ts

_Generated (timestamp omitted)._

## isWithinPeriod

`isWithinPeriod(period: Period | null, clock: Clock): boolean`  
src/domain/period.ts:20

Tells whether the clock's current time falls inside the period.

### Why

Both ends are inclusive, so that an action at exactly `end` still counts.

### Parameters

| Name | Type | Constraint |
|---|---|---|
| `period` | `Period \| null` | The period, or `null` for no limit. |
| `clock` | `Clock` | Source of the current time. |

Side effects: none  

### How it runs (extracted from the implementation)

| Port | Member | Calls |
|---|---|---|
| `clock` | `now` | 1 |

Referenced by: `src/main.ts`

### Tests

- isWithinPeriod › no period means no limit — tests/domain/period.test.ts:8
- isWithinPeriod › both ends are inside — tests/domain/period.test.ts:11
- isWithinPeriod › a moment after the end is outside — tests/domain/period.test.ts:15
