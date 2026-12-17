/**
 * Consumption tax on an amount, rounded down as Japanese invoices require.
 * @param amount - Amount in yen.
 * @param rate - The rate, such as `0.1`.
 * @returns The tax in yen.
 */
export function computeTax(amount: number, rate: number): number {
  return Math.floor(amount * rate);
}
