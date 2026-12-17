import type { PathLike } from "node:fs";
import { readFileSync } from "node:fs";

/**
 * Loads the reduced-rate table next to the module, a common shortcut in domain code.
 *
 * Positive case for `pure-io-module`: the value import of `readFileSync`. The `import type` of
 * `PathLike` above is the negative case.
 * @param path - The JSON file.
 * @returns The rate by product category.
 */
export function loadReducedRates(path: PathLike): Record<string, number> {
  return JSON.parse(readFileSync(path, "utf8"));
}
