import { describe, expect, it, vi } from "vitest";
import { convert } from "../src/domain/exchange.ts";
import { computeTax } from "../src/domain/tax.ts";

// Positive case for test-mocks-pure: tax.ts is a pure module.
vi.mock("../src/domain/tax.ts", () => ({ computeTax: vi.fn(() => 10) }));
// Negative case: http-rates.ts is an io file.
vi.mock("../src/infra/http-rates.ts", () => ({ fetchRate: vi.fn(async () => 2) }));

describe("billing", () => {
  it("adds tax", () => {
    expect(computeTax(100, 0.1)).toBe(10);
  });
  it("converts at the fetched rate", async () => {
    expect(await convert({ baseUrl: "https://rates.test" }, 3, "USD", "JPY")).toBe(6);
  });
});
