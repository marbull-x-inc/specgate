/**
 * Applies a coupon to a total.
 * @param total - The total in minor units.
 * @param percent - The coupon percentage, 0 to 100.
 * @returns The discounted total, rounded down.
 * @supersedes applyDiscount
 */
export function applyCoupon(total: number, percent: number): number {
  return Math.floor((total * (100 - percent)) / 100);
}
