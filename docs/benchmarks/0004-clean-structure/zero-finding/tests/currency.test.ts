import { describe, expect, it } from "vitest";
import { isSupportedCurrency, isZeroDecimal, SUPPORTED_CURRENCIES } from "../src/domain/currency.ts";

describe("currency", () => {
  // Positive case for test-tautology: the cases come from the list the function checks.
  it.each(SUPPORTED_CURRENCIES)("supports %s", (code) => {
    expect(isSupportedCurrency(code)).toBe(true);
  });
  it("rejects an unknown code", () => {
    expect(isSupportedCurrency("XXX")).toBe(false);
  });
  // Negative case: the expected members are written as literals.
  it.each(["JPY", "KRW", "VND"])("%s has no minor unit", (code) => {
    expect(isZeroDecimal(code)).toBe(true);
  });
});
