/**
 * Formats an amount for the invoice PDF.
 *
 * Positive case for `pure-locale`: `toLocaleString()` with no locale, a common formatter idiom;
 * the separator follows the machine's locale.
 * @param amount - Amount in major units.
 * @returns The formatted amount.
 */
export function formatAmount(amount: number): string {
  return amount.toLocaleString();
}

/**
 * Formats an amount with a fixed locale. Negative case for `pure-locale`.
 * @param amount - Amount in major units.
 * @returns The formatted amount.
 */
export function formatAmountJa(amount: number): string {
  return amount.toLocaleString("ja-JP", { maximumFractionDigits: 0 });
}

/**
 * Formats a currency amount. Positive case for `pure-locale`: `Intl.NumberFormat` with `undefined`
 * as the locale, as many dashboards write it.
 * @param amount - Amount in major units.
 * @param currency - ISO 4217 code.
 * @returns The formatted amount.
 */
export function formatMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}

/**
 * Formats a due date. Positive case for `pure-locale`: a locale but no `timeZone`, so the day
 * shown depends on the machine's zone.
 * @param dueAt - Epoch milliseconds.
 * @returns The date, such as `Mar 4, 2026`.
 */
export function formatDueDate(dueAt: number): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(new Date(dueAt));
}

/**
 * Formats a due date in UTC. Negative case for `pure-locale`.
 * @param dueAt - Epoch milliseconds.
 * @returns The date, such as `Mar 4, 2026`.
 */
export function formatDueDateUtc(dueAt: number): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(dueAt));
}

/**
 * The billing month of a date. Positive case for `pure-locale`: `getMonth()` reads local time.
 * @param date - The date.
 * @returns The month, 1 to 12.
 */
export function billingMonth(date: Date): number {
  return date.getMonth() + 1;
}

/**
 * The billing month of a date in UTC. Negative case for `pure-locale`.
 * @param date - The date.
 * @returns The month, 1 to 12.
 */
export function billingMonthUtc(date: Date): number {
  return date.getUTCMonth() + 1;
}

/**
 * Sorts customer names. Positive case for `pure-locale`: `localeCompare` without a locale.
 * @param names - The names.
 * @returns A sorted copy.
 */
export function sortCustomers(names: readonly string[]): string[] {
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * Sorts customer names in English order. Negative case for `pure-locale`.
 * @param names - The names.
 * @returns A sorted copy.
 */
export function sortCustomersEn(names: readonly string[]): string[] {
  return [...names].sort((a, b) => a.localeCompare(b, "en"));
}
