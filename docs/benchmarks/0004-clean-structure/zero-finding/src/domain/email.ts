/**
 * Disposable mail domains refused at sign-up, in the style of the `disposable-email-domains`
 * list. Positive case for `decision-collection-truncated`: 60 elements, over the
 * configured `decisions.collectionLimit` of 50.
 */
export const DISPOSABLE_DOMAINS: readonly string[] = [
  "0-mail.com",
  "10minutemail.com",
  "20minutemail.com",
  "33mail.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "sharklasers.com",
  "grr.la",
  "mailinator.com",
  "mailinator.net",
  "mailinator2.com",
  "maildrop.cc",
  "yopmail.com",
  "yopmail.net",
  "yopmail.fr",
  "trashmail.com",
  "trashmail.net",
  "trashmail.de",
  "tempmail.com",
  "temp-mail.org",
  "tempmailo.com",
  "tempr.email",
  "throwawaymail.com",
  "dispostable.com",
  "fakeinbox.com",
  "getnada.com",
  "mailnesia.com",
  "mintemail.com",
  "mohmal.com",
  "mytemp.email",
  "spamgourmet.com",
  "spambox.us",
  "emailondeck.com",
  "burnermail.io",
  "inboxkitten.com",
  "mailcatch.com",
  "mailpoof.com",
  "moakt.com",
  "tmpmail.org",
  "tmpmail.net",
  "discard.email",
  "emailfake.com",
  "fakemail.net",
  "harakirimail.com",
  "incognitomail.org",
  "jetable.org",
  "mailexpire.com",
  "meltmail.com",
  "nowmymail.com",
  "owlymail.com",
  "spam4.me",
  "tempinbox.com",
  "trbvm.com",
  "wegwerfmail.de",
  "wegwerfmail.net",
  "zetmail.com",
  "byom.de",
  "dropmail.me",
];

/** Local parts that never belong to a person. Negative case: 5 elements. */
export const ROLE_LOCAL_PARTS: readonly string[] = ["admin", "billing", "noreply", "postmaster", "support"];

/**
 * Whether an address uses a disposable domain.
 * @param email - The address.
 * @returns `true` for a disposable domain.
 */
export function isDisposableEmail(email: string): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return DISPOSABLE_DOMAINS.includes(domain);
}

/**
 * Whether an address is a role address rather than a person's.
 * @param email - The address.
 * @returns `true` for a role address.
 */
export function isRoleAddress(email: string): boolean {
  const local = email.slice(0, email.indexOf("@")).toLowerCase();
  return ROLE_LOCAL_PARTS.includes(local);
}
