/** Currencies the app can invoice in. */
export const SUPPORTED_CURRENCIES = ["JPY", "USD", "EUR", "GBP", "AUD"] as const;

/** Currencies without minor units (ISO 4217 exponent 0). */
export const ZERO_DECIMAL_CURRENCIES = ["JPY", "KRW", "VND"] as const;

/**
 * Whether the app can invoice in a currency.
 * @param code - ISO 4217 code.
 * @returns `true` when the code is supported.
 */
export function isSupportedCurrency(code: string): boolean {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(code);
}

/**
 * Whether a currency has no minor units.
 * @param code - ISO 4217 code.
 * @returns `true` for zero-decimal currencies.
 */
export function isZeroDecimal(code: string): boolean {
  return (ZERO_DECIMAL_CURRENCIES as readonly string[]).includes(code);
}
