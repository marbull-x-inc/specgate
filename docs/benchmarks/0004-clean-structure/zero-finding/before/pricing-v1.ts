/**
 * The previous revision of `src/domain/pricing.ts`, read only by `variants/before.config.json`
 * to write the baseline report.
 * @param total - The total in minor units.
 * @param percent - The discount percentage.
 * @returns The discounted total.
 */
export function applyDiscount(total: number, percent: number): number {
  return Math.floor((total * (100 - percent)) / 100);
}

/**
 * Rounds a total to 10 yen. Removed in the current revision without `@supersedes`.
 * @param total - The total.
 * @returns The rounded total.
 */
export function roundTotal(total: number): number {
  return Math.round(total / 10) * 10;
}
