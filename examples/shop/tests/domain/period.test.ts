import { describe, expect, test } from "@jest/globals";
import { isWithinPeriod } from "../../src/domain/period.ts";

const at = (iso: string) => ({ now: () => new Date(iso) });
const period = { start: new Date("2026-01-01T00:00:00Z"), end: new Date("2026-01-31T00:00:00Z") };

describe("isWithinPeriod", () => {
  test("no period means no limit", () => {
    expect(isWithinPeriod(null, at("2030-01-01T00:00:00Z"))).toBe(true);
  });
  test("both ends are inside", () => {
    expect(isWithinPeriod(period, at("2026-01-01T00:00:00Z"))).toBe(true);
    expect(isWithinPeriod(period, at("2026-01-31T00:00:00Z"))).toBe(true);
  });
  test("a moment after the end is outside", () => {
    expect(isWithinPeriod(period, at("2026-01-31T00:00:00.001Z"))).toBe(false);
  });
});
