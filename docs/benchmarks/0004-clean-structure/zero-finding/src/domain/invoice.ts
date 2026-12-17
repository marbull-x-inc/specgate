/** One line of an invoice. */
export interface InvoiceLine {
  /** Stock-keeping unit. */
  sku: string;
  /** Amount in minor units. */
  amount: number;
}

/** An invoice. */
export interface Invoice {
  /** Invoice id. */
  id: string;
  /** Lines, in order. */
  lines: InvoiceLine[];
  /** Due date, epoch milliseconds. */
  dueAt: number;
  /** When it was created, epoch milliseconds. */
  createdAt: number;
  /** When it was paid, epoch milliseconds; absent while unpaid. */
  paidAt?: number;
}

/** An action on the invoice state. */
export type InvoiceAction =
  | { type: "created"; id: string; dueAt: number }
  | { type: "lineAdded"; line: InvoiceLine };

/**
 * Applies an action to the invoice being edited (a Redux-style reducer).
 *
 * @remarks
 * Positive case for `pure-clock`: `Date.now()` in a reducer, the idiom the Redux style guide
 * warns against ("reducers must not have side effects", e.g. generating timestamps).
 * @param state - The current invoice, or `undefined` before `created`.
 * @param action - The action.
 * @returns The next invoice, or `undefined` when nothing was created yet.
 */
export function invoiceReducer(state: Invoice | undefined, action: InvoiceAction): Invoice | undefined {
  switch (action.type) {
    case "created":
      return { id: action.id, lines: [], dueAt: action.dueAt, createdAt: Date.now() };
    case "lineAdded":
      return state ? { ...state, lines: [...state.lines, action.line] } : state;
  }
}

/**
 * Marks an invoice paid. Negative case for `pure-clock`: the time comes in as a parameter.
 * Positive case for `accept-tag-unused`: the tag outlived the `Date.now()` it accepted.
 * @param invoice - The invoice.
 * @param paidAt - When it was paid, epoch milliseconds.
 * @returns The paid invoice.
 * @acceptFinding pure-clock "Date.now()" paidAt came from Date.now() before the clock port
 */
export function markPaid(invoice: Invoice, paidAt: number): Invoice {
  return { ...invoice, paidAt };
}

/**
 * Whether an invoice is past due. Negative case for `pure-clock` and `pure-locale`: `new Date(ms)`
 * with one numeric argument reads neither the clock nor the time zone.
 * @param invoice - The invoice.
 * @param now - The current time.
 * @returns `true` when unpaid and past its due date.
 */
export function isOverdue(invoice: Invoice, now: Date): boolean {
  return invoice.paidAt === undefined && new Date(invoice.dueAt).getTime() < now.getTime();
}

/**
 * The status shown in the invoice list.
 *
 * Positive case for `doc-returns-variant`: `@returns` names two of the three values.
 * @param invoice - The invoice.
 * @param now - The current time.
 * @returns `"paid"` once paid, `"overdue"` after the due date.
 */
export function invoiceStatus(invoice: Invoice, now: Date): "paid" | "overdue" | "open" {
  if (invoice.paidAt !== undefined) return "paid";
  return isOverdue(invoice, now) ? "overdue" : "open";
}

/**
 * Finds a line by SKU. Negative case for `doc-returns-variant`: every value is named.
 * @param invoice - The invoice.
 * @param sku - The SKU.
 * @returns The line, or `undefined` when the invoice has none with the SKU.
 */
export function findLine(invoice: Invoice, sku: string): InvoiceLine | undefined {
  return invoice.lines.find((l) => l.sku === sku);
}

/**
 * Days until the due date, for the reminder mail.
 *
 * Positive case for `doc-returns-variant`: the result can be `null`, `@returns` does not say so.
 * @param invoice - The invoice.
 * @param now - The current time.
 * @returns Whole days left, rounded down.
 */
export function daysLeft(invoice: Invoice, now: Date): number | null {
  if (invoice.paidAt !== undefined) return null;
  return Math.floor((invoice.dueAt - now.getTime()) / 86_400_000);
}

/**
 * A timestamp for debug output.
 * Negative case for `accept-tag-unused` and `accept-tag-invalid`: a valid tag that matches the
 * `pure-clock` finding, which then becomes `info`.
 * @returns Milliseconds since the epoch.
 * @acceptFinding pure-clock "Date.now" only used in debug output, never in a stored value
 */
export function debugStamp(): number {
  return Date.now();
}

/**
 * Stamps a draft with its creation time.
 * Positive cases for `accept-tag-invalid`: a misspelt rule id, and a tag without a reason.
 * @param id - The invoice id.
 * @returns The draft.
 * @acceptFinding pure-clok "new Date()" the draft time is shown only
 * @acceptFinding pure-clock "new Date()"
 */
export function draftInvoice(id: string): Invoice {
  return { id, lines: [], dueAt: 0, createdAt: new Date().getTime() };
}
