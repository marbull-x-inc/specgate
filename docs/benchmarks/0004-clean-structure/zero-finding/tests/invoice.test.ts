import { describe, expect, it } from "vitest";
import { daysLeft, findLine, invoiceReducer, invoiceStatus, isOverdue, markPaid } from "../src/domain/invoice.ts";

const base = { id: "inv_1", lines: [{ sku: "a", amount: 100 }], dueAt: 1_000, createdAt: 0 };

describe("invoice", () => {
  it("adds a line", () => {
    const next = invoiceReducer(base, { type: "lineAdded", line: { sku: "b", amount: 5 } });
    expect(next?.lines).toHaveLength(2);
  });
  it("marks paid", () => {
    expect(markPaid(base, 500).paidAt).toBe(500);
  });
  it("is overdue after the due date", () => {
    expect(isOverdue(base, new Date(2_000))).toBe(true);
  });
  it("shows the status", () => {
    expect(invoiceStatus(base, new Date(2_000))).toBe("overdue");
  });
  it("finds a line", () => {
    expect(findLine(base, "a")).toEqual({ sku: "a", amount: 100 });
  });
  it("counts days left", () => {
    expect(daysLeft({ ...base, dueAt: 86_400_000 * 3 }, new Date(0))).toBe(3);
  });
});
