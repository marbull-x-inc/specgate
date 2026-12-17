import { describe, expect, test } from "@jest/globals";
import { addMoney } from "../../src/domain/money.ts";

describe("addMoney", () => {
  test("adds amounts of the same currency", () => {
    expect(addMoney({ amount: 1, currency: "JPY" }, { amount: 2, currency: "JPY" })).toEqual({
      amount: 3,
      currency: "JPY",
    });
  });
  test("throws RangeError when the currencies differ", () => {
    expect(() => addMoney({ amount: 1, currency: "JPY" }, { amount: 2, currency: "USD" })).toThrow(RangeError);
  });
});
