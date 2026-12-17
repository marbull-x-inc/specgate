/** The mail provider refused an invoice mail. */
export class InvoiceDeliveryError extends Error {
  constructor(invoiceId: string) {
    super(`invoice ${invoiceId} was not delivered`);
    this.name = "InvoiceDeliveryError";
  }
}
