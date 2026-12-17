import { IssueInvoiceUseCase } from "./application/issue-invoice.ts";
import { invoiceReducer } from "./domain/invoice.ts";
import { SystemClock } from "./infra/system-clock.ts";
import type { AuditLog } from "./ports/audit-log.ts";
import type { InvoiceRepository } from "./ports/invoice-repository.ts";
import type { Mailer } from "./ports/mailer.ts";
import type { TransactionRunner } from "./ports/transaction-runner.ts";

/** Product name shown in mails and PDFs. */
export const APP_NAME = "Ledgerly";

/** Wires the application. Negative case for `imports-composition`: composition imports pure and io files. */
export function wire(tx: TransactionRunner, invoices: InvoiceRepository, mailer: Mailer, audit: AuditLog) {
  return {
    issue: new IssueInvoiceUseCase(tx, invoices, mailer, audit, new SystemClock()),
    reduce: invoiceReducer,
  };
}
