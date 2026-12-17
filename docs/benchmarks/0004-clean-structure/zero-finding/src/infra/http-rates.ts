/**
 * @packageDocumentation
 * Exchange rates from the rates HTTP API.
 */
import { readFileSync } from "node:fs";

/** Where a rate comes from. */
export interface RateSource {
  /** Base URL of the API. */
  baseUrl: string;
}

/**
 * Fetches one exchange rate. Negative case for `pure-io-module`: an io file imports `node:fs`.
 * @param source - The API.
 * @param from - The source currency.
 * @param to - The target currency.
 * @returns The rate.
 */
export async function fetchRate(source: RateSource, from: string, to: string): Promise<number> {
  const res = await fetch(`${source.baseUrl}/rates?from=${from}&to=${to}`);
  const body: { rate: number } = await res.json();
  return body.rate;
}

/**
 * Reads the fallback rates shipped with the app.
 * @param path - The JSON file.
 * @returns The rates by currency pair.
 */
export function readFallbackRates(path: string): Record<string, number> {
  return JSON.parse(readFileSync(path, "utf8"));
}
