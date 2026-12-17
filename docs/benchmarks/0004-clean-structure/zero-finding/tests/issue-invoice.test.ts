import { describe, expect, it } from "vitest";
import { IssueInvoiceUseCase } from "../src/application/issue-invoice.ts";
import type { Invoice } from "../src/domain/invoice.ts";

function setup(accept: boolean) {
  const saved: Invoice[] = [];
  const useCase = new IssueInvoiceUseCase(
    { run: (fn) => fn() },
    {
      findById: async () => null,
      save: async (i) => {
        saved.push(i);
      },
      nextNumber: async () => 1,
      archive: async () => {
        throw new Error("unused");
      },
    },
    { send: async () => accept },
    { list: async () => [], append: async () => {} },
    { now: () => new Date(1_000) },
  );
  return { useCase, saved };
}

const invoice: Invoice = { id: "inv_1", lines: [], dueAt: 0, createdAt: 0 };

describe("IssueInvoiceUseCase", () => {
  it("stores and mails", async () => {
    const { useCase, saved } = setup(true);
    expect(await useCase.issue(invoice, "a@example.com")).toBe(true);
    expect(saved).toHaveLength(1);
  });
  it("throws when the mail is refused", async () => {
    const { useCase } = setup(false);
    await expect(useCase.send(invoice, "a@example.com")).rejects.toThrow("not delivered");
  });
});
