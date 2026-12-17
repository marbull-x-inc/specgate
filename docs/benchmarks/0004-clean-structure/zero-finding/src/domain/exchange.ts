import { fetchRate } from "../infra/http-rates.ts";
import type { RateSource } from "../infra/http-rates.ts";

/**
 * Converts an amount at today's rate.
 *
 * Positive case for `pure-imports-io`: the value import of `fetchRate` from an io file. The
 * `import type` of `RateSource` above is the negative case.
 * @param source - The rates API.
 * @param amount - The amount.
 * @param from - Source currency.
 * @param to - Target currency.
 * @returns The converted amount.
 */
export async function convert(source: RateSource, amount: number, from: string, to: string): Promise<number> {
  return amount * (await fetchRate(source, from, to));
}

/**
 * Converts an amount at a given rate. Negative case: the rate comes in as a parameter.
 * @param amount - The amount.
 * @param rate - The rate.
 * @returns The converted amount.
 */
export function convertAt(amount: number, rate: number): number {
  return amount * rate;
}
