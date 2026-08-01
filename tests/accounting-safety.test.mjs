import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAccountReconciliation,
  calculateCashPosition,
  handoffBatchStatus,
  sortCashQueueRows,
  summarizeCashQueue,
} from "../db/accounting-safety.ts";

test("sorts cash receipts by receipt date, then upload time and puts missing dates last", () => {
  const rows = sortCashQueueRows([
    { id: 4, receiptDate: null, updatedAt: "2026-07-31T12:00:00Z", amountCents: null, currency: "EUR", extractionStatus: "review" },
    { id: 1, receiptDate: "2026-07-20", updatedAt: "2026-07-30T12:00:00Z", amountCents: 100, currency: "EUR", extractionStatus: "complete" },
    { id: 2, receiptDate: "2026-07-20", updatedAt: "2026-07-31T12:00:00Z", amountCents: 200, currency: "EUR", extractionStatus: "complete" },
    { id: 3, receiptDate: "2026-07-25", updatedAt: "2026-07-29T12:00:00Z", amountCents: 300, currency: "EUR", extractionStatus: "complete" },
  ]);
  assert.deepEqual(rows.map((row) => row.id), [3, 2, 1, 4]);
});

test("keeps partial, failed and retry-safe handoff outcomes distinct", () => {
  assert.equal(handoffBatchStatus(3, 3, 0), "completed");
  assert.equal(handoffBatchStatus(3, 1, 1), "partially_completed");
  assert.equal(handoffBatchStatus(3, 0, 2), "error_review");
  assert.equal(handoffBatchStatus(3, 0, 0), "cancelled");
});

test("sums only reviewed EUR cash amounts and reports unchecked rows", () => {
  const summary = summarizeCashQueue([
    { id: 1, receiptDate: "2026-07-20", updatedAt: "a", amountCents: 1299, currency: "EUR", extractionStatus: "complete" },
    { id: 2, receiptDate: "2026-07-21", updatedAt: "b", amountCents: null, currency: "EUR", extractionStatus: "review" },
    { id: 3, receiptDate: "2026-07-22", updatedAt: "c", amountCents: 500, currency: "EUR", extractionStatus: "review" },
  ]);
  assert.deepEqual(summary, { totalAmountCents: 1299, includedCount: 1, amountNeedsReviewCount: 2, currency: "EUR" });
});

test("offers only one-to-one account matches and flags repeated amounts as ambiguous", () => {
  const transactions = [
    { id: 1, bookingDate: "2026-07-10", amountCents: -1000, currency: "EUR", direction: "debit" },
    { id: 2, bookingDate: "2026-07-11", amountCents: -2500, currency: "EUR", direction: "debit" },
    { id: 3, bookingDate: "2026-07-12", amountCents: -2500, currency: "EUR", direction: "debit" },
  ];
  const receipts = [
    { id: 10, receiptDate: "2026-07-10", grossAmountCents: 1000, currency: "EUR", extractionStatus: "complete", documentStream: "account_card" },
    { id: 11, receiptDate: "2026-07-11", grossAmountCents: 2500, currency: "EUR", extractionStatus: "complete", documentStream: "account_card" },
  ];
  const result = buildAccountReconciliation(transactions, receipts, []);
  assert.equal(result.find((row) => row.transactionId === 1)?.state, "unique_candidate");
  assert.equal(result.find((row) => row.transactionId === 2)?.state, "ambiguous");
  assert.equal(result.find((row) => row.transactionId === 3)?.state, "ambiguous");
});

test("cash position subtracts booked once and ignores ready, progress and duplicate closures", () => {
  const position = calculateCashPosition(
    { amountCents: 100_00, currency: "EUR", balanceDate: "2026-07-01", confirmedAt: "2026-07-01T08:00:00Z" },
    [
      { id: 1, sourceHash: "same", cashCents: 50_00, currency: "EUR", status: "reviewed", importedAt: "2026-07-02T00:00:00Z", updatedAt: "2026-07-02T00:00:00Z" },
      { id: 2, sourceHash: "same", cashCents: 50_00, currency: "EUR", status: "reviewed", importedAt: "2026-07-02T00:00:00Z", updatedAt: "2026-07-02T00:00:00Z" },
    ],
    [
      { id: 1, receiptUploadId: 20, amountCents: 12_34, currency: "EUR", status: "booked", postedAt: "2026-07-03T00:00:00Z" },
      { id: 2, receiptUploadId: 20, amountCents: 12_34, currency: "EUR", status: "booked", postedAt: "2026-07-03T00:00:00Z" },
      { id: 3, receiptUploadId: 21, amountCents: 9_99, currency: "EUR", status: "in_progress", postedAt: null },
    ],
  );
  assert.equal(position.currentCashBalanceCents, 13766);
  assert.equal(position.bookedCashExpenseCents, 1234);
  assert.equal(position.closureCount, 1);
  assert.equal(position.bookedExpenseCount, 1);
});
