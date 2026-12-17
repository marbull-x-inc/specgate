import { describe, expect, test } from "@jest/globals";
import { PlaceOrderUseCase } from "../../src/application/place-order.ts";
import type { Order } from "../../src/ports/order-repository.ts";

function setup() {
  const saved: Order[] = [];
  const sent: Array<[string, string]> = [];
  const useCase = new PlaceOrderUseCase(
    { run: (fn) => fn() },
    {
      findById: async (id) => saved.find((o) => o.orderId === id) ?? null,
      save: async (order) => {
        saved.push(order);
      },
      listByAccount: async (accountId) => saved.filter((o) => o.accountId === accountId),
    },
    {
      orderPlaced: async (accountId, orderId) => {
        sent.push([accountId, orderId]);
      },
    },
    { now: () => new Date(1000) },
  );
  return { useCase, saved, sent };
}

describe("PlaceOrderUseCase", () => {
  test("stores a PLACED order with the summed total and notifies once", async () => {
    const { useCase, saved, sent } = setup();
    const id = await useCase.placeOrder("acc_1", [
      { sku: "a", price: { amount: 100, currency: "JPY" } },
      { sku: "b", price: { amount: 250, currency: "JPY" } },
    ]);
    expect(id).toBe("ord_1000");
    expect(saved).toEqual([
      { orderId: "ord_1000", accountId: "acc_1", total: { amount: 350, currency: "JPY" }, status: "PLACED" },
    ]);
    expect(sent).toEqual([["acc_1", "ord_1000"]]);
  });
  test("rejects an empty item list and stores nothing", async () => {
    const { useCase, saved, sent } = setup();
    await expect(useCase.placeOrder("acc_1", [])).rejects.toThrow("order has no items");
    expect(saved).toEqual([]);
    expect(sent).toEqual([]);
  });
});
