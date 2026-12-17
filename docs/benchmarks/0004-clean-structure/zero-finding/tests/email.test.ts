import { describe, expect, it } from "vitest";
import { isDisposableEmail, isRoleAddress } from "../src/domain/email.ts";

describe("email", () => {
  it("refuses a disposable domain", () => {
    expect(isDisposableEmail("a@mailinator.com")).toBe(true);
    expect(isDisposableEmail("a@example.com")).toBe(false);
  });
  it("spots a role address", () => {
    expect(isRoleAddress("billing@example.com")).toBe(true);
  });
});
