import type { Invoice } from "../domain/invoice.ts";
import { SystemClock } from "../infra/system-clock.ts";
import type { AuditLog } from "../ports/audit-log.ts";
import type { Clock } from "../ports/clock.ts";
import type { InvoiceRepository } from "../ports/invoice-repository.ts";
import type { Mailer } from "../ports/mailer.ts";
import type { TransactionRunner } from "../ports/transaction-runner.ts";
import { InvoiceDeliveryError } from "./errors.ts";

/**
 * Issues and sends invoices.
 *
 * Positive case for `pure-hidden-injection`: the constructor builds a default `Clock` when the
 * caller passes none, the "optional dependency with a production default" idiom.
 */
export class IssueInvoiceUseCase {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly invoices: InvoiceRepository,
    private readonly mailer: Mailer,
    private readonly audit: AuditLog,
    private readonly clock: Clock = new SystemClock(),
  ) {}

  /**
   * Stores an invoice and mails it. Negative case for `side-effect-undeclared` and
   * `side-effect-extra`: both bindings are declared and reached.
   * @param invoice - The invoice.
   * @param to - The recipient.
   * @returns `true` when the mail was accepted.
   * @sideEffect Stores the invoice in `invoices` and sends a mail through `mailer`.
   */
  async issue(invoice: Invoice, to: string): Promise<boolean> {
    await this.invoices.save({ ...invoice, createdAt: this.clock.now().getTime() });
    return this.mailer.send(to, `Invoice ${invoice.id}`);
  }

  /**
   * Stores a corrected copy of an invoice.
   * Positive case for `side-effect-undeclared`: it saves through `invoices` and says nothing.
   * @param invoice - The corrected invoice.
   */
  async reissue(invoice: Invoice): Promise<void> {
    await this.invoices.save(invoice);
  }

  /**
   * Voids an invoice.
   * Positive case for `side-effect-extra`: `audit` is declared, but only read (`list` is a `@query`).
   * @param id - The invoice id.
   * @returns The audit entries seen before voiding.
   * @sideEffect Writes the voided invoice to `invoices` and an entry to `audit`.
   */
  async void(id: string): Promise<string[]> {
    const invoice = await this.invoices.findById(id);
    if (invoice) await this.invoices.save({ ...invoice, lines: [] });
    return this.audit.list(id);
  }

  /**
   * Stores an invoice, then mails it, outside a transaction.
   * Positive case for `side-effect-partial`: a refused mail throws after the invoice is stored.
   * @param invoice - The invoice.
   * @param to - The recipient.
   * @throws {@link InvoiceDeliveryError} When the provider refuses the mail; the invoice stays stored.
   * @sideEffect Stores the invoice in `invoices` and sends a mail through `mailer`.
   */
  async send(invoice: Invoice, to: string): Promise<void> {
    await this.invoices.save(invoice);
    const accepted = await this.mailer.send(to, `Invoice ${invoice.id}`);
    if (!accepted) throw new InvoiceDeliveryError(invoice.id);
  }

  /**
   * The same as `send`, inside one transaction. Negative case for `side-effect-partial`.
   * @param invoice - The invoice.
   * @param to - The recipient.
   * @throws {@link InvoiceDeliveryError} When the provider refuses the mail; nothing is stored.
   * @sideEffect Stores the invoice in `invoices` and sends a mail through `mailer`, in one `tx` transaction.
   */
  async sendInTransaction(invoice: Invoice, to: string): Promise<void> {
    await this.tx.run(async () => {
      await this.invoices.save(invoice);
      const accepted = await this.mailer.send(to, `Invoice ${invoice.id}`);
      if (!accepted) throw new InvoiceDeliveryError(invoice.id);
    });
  }

  /**
   * Records that an invoice was viewed, without waiting for the write.
   *
   * The floating promise is what the `mutation-design-leak` case in the mutation report stands for.
   * @param id - The invoice id.
   * @sideEffect Appends an entry to `audit`.
   */
  markViewed(id: string): void {
    this.audit.append(id, "viewed");
  }
}

/**
 * Sends reminders. Negative case for `pure-hidden-injection`: every port comes from the caller.
 */
export class ReminderUseCase {
  constructor(
    private readonly mailer: Mailer,
    private readonly clock: Clock,
  ) {}

  /**
   * Mails a reminder when the invoice is past due.
   * @param invoice - The invoice.
   * @param to - The recipient.
   * @returns `true` when a reminder was sent.
   * @sideEffect Sends a mail through `mailer`.
   */
  async remind(invoice: Invoice, to: string): Promise<boolean> {
    if (invoice.dueAt >= this.clock.now().getTime()) return false;
    return this.mailer.send(to, `Reminder: invoice ${invoice.id}`);
  }
}
