# Ports

## Clock

Current time. Domain and application code never read the clock directly.  
src/ports/clock.ts:5

Members: `now`

## NotificationGateway

Outbound notifications. Tests observe what was recorded, not how it was sent.  
src/ports/notification-gateway.ts:5

Members: `orderPlaced`

## OrderRepository

Persistence of orders.  
src/ports/order-repository.ts:19

Members: `findById`, `save`, `listByAccount`

## TransactionRunner

Opens a transaction boundary; everything inside `fn` commits or rolls back together.  
src/ports/transaction-runner.ts:5

Members: `run`
