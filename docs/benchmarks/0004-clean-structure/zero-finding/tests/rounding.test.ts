import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { roundHalfEven, roundUpTo } from "../src/domain/rounding.ts";

describe("rounding", () => {
  it("rounds ties to even", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1000, max: 1000 }), (n) => {
        expect(roundHalfEven(n + 0.5) % 2).toBe(0);
      }),
    );
  });
  it("rounds up to a step", () => {
    expect(roundUpTo(101, 50)).toBe(150);
    expect(roundUpTo(100, 50)).toBe(100);
  });
});
