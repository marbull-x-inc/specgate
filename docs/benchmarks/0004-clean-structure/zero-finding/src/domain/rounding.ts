/**
 * Rounds half to even (banker's rounding), the default of IEEE 754.
 * Negative case for `pbt-missing`: its test runs a property.
 * @param value - The value.
 * @returns The nearest integer, ties to even.
 */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Rounds up to a multiple of `step`, for price points.
 * Positive case for `pbt-missing`: only example-based tests call it.
 * @param value - The value.
 * @param step - The step, positive.
 * @returns The smallest multiple of `step` not below `value`.
 */
export function roundUpTo(value: number, step: number): number {
  return Math.ceil(value / step) * step;
}
