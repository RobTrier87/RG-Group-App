export type AccountTransactionCandidate = {
  id: number;
  bookingDate: string;
  amountCents: number;
  currency: string;
  direction: string;
};

export type ReceiptCandidate = {
  id: number;
  receiptDate: string | null;
  grossAmountCents: number | null;
  currency: string;
  extractionStatus: string;
  documentStream: string;
};

export type ExistingReceiptMatch = {
  receiptUploadId: number;
  accountTransactionId: number;
  status: string;
};

export function isRelevantAccountPayment(transaction: AccountTransactionCandidate) {
  const direction = transaction.direction.trim().toLowerCase();
  return transaction.amountCents < 0 || ["debit", "expense", "outgoing", "outflow", "charge", "payment"].includes(direction);
}

export function dateDistanceDays(left: string, right: string) {
  const leftTime = Date.parse(`${left}T00:00:00Z`);
  const rightTime = Date.parse(`${right}T00:00:00Z`);
  if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) return Number.POSITIVE_INFINITY;
  return Math.abs(Math.round((leftTime - rightTime) / 86_400_000));
}

export function buildAccountReconciliation(
  transactions: AccountTransactionCandidate[],
  receipts: ReceiptCandidate[],
  matches: ExistingReceiptMatch[],
) {
  const activeMatches = matches.filter((match) => match.status === "confirmed" || match.status === "proposed");
  const matchByTransaction = new Map(activeMatches.map((match) => [match.accountTransactionId, match]));
  const matchedReceiptIds = new Set(activeMatches.map((match) => match.receiptUploadId));
  const candidateReceipts = receipts.filter((receipt) =>
    !matchedReceiptIds.has(receipt.id)
    && receipt.documentStream === "account_card"
    && receipt.extractionStatus === "complete"
    && receipt.receiptDate
    && receipt.grossAmountCents !== null,
  );
  const candidateMap = new Map<number, number[]>();
  const receiptUseCount = new Map<number, number>();

  for (const transaction of transactions.filter(isRelevantAccountPayment)) {
    if (matchByTransaction.has(transaction.id)) continue;
    const candidateIds = candidateReceipts.filter((receipt) =>
      receipt.currency === transaction.currency
      && receipt.grossAmountCents === Math.abs(transaction.amountCents)
      && dateDistanceDays(receipt.receiptDate!, transaction.bookingDate) <= 14,
    ).map((receipt) => receipt.id);
    candidateMap.set(transaction.id, candidateIds);
    for (const receiptId of candidateIds) receiptUseCount.set(receiptId, (receiptUseCount.get(receiptId) ?? 0) + 1);
  }

  return transactions.filter(isRelevantAccountPayment).map((transaction) => {
    const existing = matchByTransaction.get(transaction.id);
    if (existing) return { transactionId: transaction.id, state: existing.status === "confirmed" ? "matched" : "proposed", matchedReceiptId: existing.receiptUploadId, candidateReceiptIds: [] as number[] };
    const candidateReceiptIds = candidateMap.get(transaction.id) ?? [];
    const uniquelyUsable = candidateReceiptIds.length === 1 && receiptUseCount.get(candidateReceiptIds[0]) === 1;
    return {
      transactionId: transaction.id,
      state: uniquelyUsable ? "unique_candidate" : candidateReceiptIds.length ? "ambiguous" : "missing_receipt",
      matchedReceiptId: null,
      candidateReceiptIds,
    };
  });
}

export type CashQueueSummaryRow = {
  id: number;
  receiptDate: string | null;
  updatedAt: string;
  amountCents: number | null;
  currency: string;
  extractionStatus: string;
};

export function sortCashQueueRows<T extends CashQueueSummaryRow>(rows: T[]) {
  return [...rows].sort((left, right) => {
    if (left.receiptDate === null && right.receiptDate !== null) return 1;
    if (left.receiptDate !== null && right.receiptDate === null) return -1;
    const byReceiptDate = (right.receiptDate ?? "").localeCompare(left.receiptDate ?? "");
    if (byReceiptDate) return byReceiptDate;
    const byUploadTime = right.updatedAt.localeCompare(left.updatedAt);
    return byUploadTime || right.id - left.id;
  });
}

export function summarizeCashQueue(rows: CashQueueSummaryRow[]) {
  let totalAmountCents = 0;
  let includedCount = 0;
  let amountNeedsReviewCount = 0;
  for (const row of rows) {
    if (row.amountCents !== null && row.currency === "EUR" && row.extractionStatus === "complete") {
      totalAmountCents += row.amountCents;
      includedCount += 1;
    } else {
      amountNeedsReviewCount += 1;
    }
  }
  return { totalAmountCents, includedCount, amountNeedsReviewCount, currency: "EUR" as const };
}

export type ConfirmedOpeningBalance = { amountCents: number; currency: string; balanceDate: string; confirmedAt: string | null };
export type ConfirmedClosure = { id: number; sourceHash: string | null; cashCents: number | null; currency: string; status: string; importedAt: string | null; updatedAt: string };
export type BookedCashExpense = { id: number; receiptUploadId: number; amountCents: number | null; currency: string; status: string; postedAt: string | null };

export function calculateCashPosition(opening: ConfirmedOpeningBalance | null, closures: ConfirmedClosure[], expenses: BookedCashExpense[]) {
  const seenClosureKeys = new Set<string>();
  let confirmedCashIncomeCents = 0;
  let closureCount = 0;
  for (const closure of closures) {
    const sourceConfirmed = ["confirmed", "reviewed"].includes(closure.status) && Boolean(closure.importedAt);
    const key = closure.sourceHash || `closure:${closure.id}`;
    if (!sourceConfirmed || closure.currency !== "EUR" || closure.cashCents === null || seenClosureKeys.has(key)) continue;
    seenClosureKeys.add(key);
    confirmedCashIncomeCents += closure.cashCents;
    closureCount += 1;
  }
  const seenReceiptIds = new Set<number>();
  let bookedCashExpenseCents = 0;
  let bookedExpenseCount = 0;
  for (const expense of expenses) {
    if (expense.status !== "booked" || !expense.postedAt || expense.currency !== "EUR" || expense.amountCents === null || seenReceiptIds.has(expense.receiptUploadId)) continue;
    seenReceiptIds.add(expense.receiptUploadId);
    bookedCashExpenseCents += expense.amountCents;
    bookedExpenseCount += 1;
  }
  const complete = Boolean(opening && opening.currency === "EUR" && closureCount > 0);
  return {
    openingBalanceCents: opening?.currency === "EUR" ? opening.amountCents : null,
    confirmedCashIncomeCents,
    bookedCashExpenseCents,
    currentCashBalanceCents: complete ? opening!.amountCents + confirmedCashIncomeCents - bookedCashExpenseCents : null,
    complete,
    closureCount,
    bookedExpenseCount,
  };
}

export function handoffBatchStatus(total: number, booked: number, errors: number) {
  if (total > 0 && booked === total) return "completed" as const;
  if (booked > 0) return "partially_completed" as const;
  if (errors > 0) return "error_review" as const;
  return "cancelled" as const;
}
