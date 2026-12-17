/** Amount of money in minor units of one currency. */
export interface Money {
  /** Non-negative integer, in minor units (cents, yen). */
  amount: number;
  /** Three-letter ISO 4217 code. */
  currency: string;
}

/**
 * Adds two amounts of the same currency.
 *
 * @remarks
 * Mixing currencies is a programming error, not user input, so it throws instead of returning a
 * result type.
 * @param a - First operand.
 * @param b - Second operand; must share `a.currency`.
 * @returns A new `Money` whose amount is the sum; neither operand is changed.
 * @throws {@link RangeError} When `a.currency` differs from `b.currency`.
 */
export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new RangeError("currency mismatch");
  return { amount: a.amount + b.amount, currency: a.currency };
}
