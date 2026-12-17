import type { Invoice } from "../domain/invoice.ts";

/**
 * Persistence of invoices.
 * @port
 */
export interface InvoiceRepository {
  /**
   * Reads one invoice.
   * @param id - The invoice id.
   * @returns The invoice, or `null` when none has the id.
   * @query
   */
  findById(id: string): Promise<Invoice | null>;
  /**
   * Stores an invoice, replacing one with the same id.
   * @param invoice - The invoice to store.
   * @command
   */
  save(invoice: Invoice): Promise<void>;
  /**
   * Reserves the next invoice number of a series.
   * @param series - The series, such as `INV`.
   * @returns The reserved number.
   */
  nextNumber(series: string): Promise<number>;
  /**
   * Moves an invoice to the archive and returns what was archived.
   * @param id - The invoice id.
   * @returns The archived invoice.
   * @query
   * @command
   */
  archive(id: string): Promise<Invoice>;
}
