import { describe, expect, it } from "vitest";
import { billingMonth, formatAmount, formatDueDate, formatMoney, sortCustomers } from "../src/domain/format.ts";

describe("format", () => {
  it("formats an amount", () => {
    expect(formatAmount(1234)).toBe("1,234");
  });
  it("formats money", () => {
    expect(formatMoney(5, "USD")).toBe("$5.00");
  });
  it("formats a due date", () => {
    expect(formatDueDate(0)).toBe("Jan 1, 1970");
  });
  it("finds the billing month", () => {
    expect(billingMonth(new Date(0))).toBe(1);
  });
  it.skip("sorts customers", () => {
    expect(sortCustomers(["b", "a"])).toEqual(["a", "b"]);
  });
});
