import type { Container } from "../ports/container.ts";
import type { Mailer } from "../ports/mailer.ts";

/**
 * Mails a receipt, resolving the mailer itself.
 *
 * Positive case for `pure-hidden-injection` (service locator): `container.get` is listed in
 * `pure.locators`, as an InversifyJS or tsyringe container is called.
 * @param container - The service container.
 * @param to - The recipient.
 * @returns `true` when the mail was accepted.
 * @sideEffect Sends a mail through the resolved mailer.
 */
export function sendReceipt(container: Container, to: string): Promise<boolean> {
  const mailer = container.get<Mailer>("Mailer");
  return mailer.send(to, "Receipt");
}

/**
 * Looks up a cached greeting. Negative case for `pure-hidden-injection`: a `Map#get` is not a locator.
 * @param cache - Greetings by locale.
 * @param locale - The locale.
 * @returns The greeting, or `"Hello"` when none is cached.
 */
export function greeting(cache: ReadonlyMap<string, string>, locale: string): string {
  return cache.get(locale) ?? "Hello";
}
