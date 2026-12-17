import { APP_NAME } from "../main.ts";

/**
 * The subject line of an invoice mail.
 *
 * Positive case for `imports-composition`: a pure file takes a constant from the entry point,
 * which also wires the io files.
 * @param invoiceId - The invoice id.
 * @returns The subject.
 */
export function invoiceSubject(invoiceId: string): string {
  return `[${APP_NAME}] Invoice ${invoiceId}`;
}
