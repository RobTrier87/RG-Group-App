import { and, eq, gte, isNotNull, lt } from "drizzle-orm";
import { getSessionUser } from "../../../../db/auth";
import { getDb } from "../../../../db";
import { accountingMonthlySources, integrationConnections, posDailyClosures, receiptUploads } from "../../../../db/schema";

type AccountingBusiness = "Apartments" | "Restaurant";

function monthRange(value: string | null) {
  if (!value || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  const [year, month] = value.split("-").map(Number);
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { start: `${value}-01`, next };
}

function businessForCompany(company: string): AccountingBusiness | null {
  if (company === "Apartments") return "Apartments";
  if (company === "Restaurant") return "Restaurant";
  return null;
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen die Monatsauswertung sehen." }, { status: 403 });
  const month = new URL(request.url).searchParams.get("month");
  const range = monthRange(month);
  if (!range) return Response.json({ error: "Bitte einen gültigen Monat wählen." }, { status: 400 });
  const selectedMonth = month as string;
  const db = getDb();
  const [receipts, closures, lodgifyConnection, accountingSources] = await Promise.all([
    db.select({
      id: receiptUploads.id,
      company: receiptUploads.company,
      receiptDate: receiptUploads.receiptDate,
      vendor: receiptUploads.vendor,
      grossAmountCents: receiptUploads.grossAmountCents,
      currency: receiptUploads.currency,
      paymentMethod: receiptUploads.paymentMethod,
      filename: receiptUploads.filename,
    }).from(receiptUploads).where(and(
      eq(receiptUploads.receiptKind, "business"),
      eq(receiptUploads.extractionStatus, "complete"),
      gte(receiptUploads.receiptDate, range.start),
      lt(receiptUploads.receiptDate, range.next),
    )),
    db.select({
      id: posDailyClosures.id,
      company: posDailyClosures.company,
      businessDate: posDailyClosures.businessDate,
      totalCents: posDailyClosures.totalCents,
      currency: posDailyClosures.currency,
      status: posDailyClosures.status,
    }).from(posDailyClosures).where(and(
      isNotNull(posDailyClosures.importedAt),
      gte(posDailyClosures.businessDate, range.start),
      lt(posDailyClosures.businessDate, range.next),
    )),
    db.select({
      status: integrationConnections.status,
      lastSyncedAt: integrationConnections.lastSyncedAt,
      lastError: integrationConnections.lastError,
    }).from(integrationConnections).where(eq(integrationConnections.provider, "lodgify")).limit(1),
    db.select({
      id: accountingMonthlySources.id,
      sourceKind: accountingMonthlySources.sourceKind,
      filename: accountingMonthlySources.filename,
      status: accountingMonthlySources.status,
      recordCount: accountingMonthlySources.recordCount,
      auxiliaryCount: accountingMonthlySources.auxiliaryCount,
      grossCents: accountingMonthlySources.grossCents,
      tipsCents: accountingMonthlySources.tipsCents,
      cashCents: accountingMonthlySources.cashCents,
      cardCents: accountingMonthlySources.cardCents,
      externalCents: accountingMonthlySources.externalCents,
      voucherCents: accountingMonthlySources.voucherCents,
      creditCents: accountingMonthlySources.creditCents,
      debitCents: accountingMonthlySources.debitCents,
      payoutCents: accountingMonthlySources.payoutCents,
      openingBalanceCents: accountingMonthlySources.openingBalanceCents,
      closingBalanceCents: accountingMonthlySources.closingBalanceCents,
      reconciliationDifferenceCents: accountingMonthlySources.reconciliationDifferenceCents,
      note: accountingMonthlySources.note,
      importedAt: accountingMonthlySources.importedAt,
    }).from(accountingMonthlySources).where(and(
      eq(accountingMonthlySources.company, "Restaurant"),
      eq(accountingMonthlySources.month, selectedMonth),
      eq(accountingMonthlySources.status, "reviewed"),
    )),
  ]);

  const summaries: Record<AccountingBusiness, { incomeCents: number | null; expenseCents: number; receiptCount: number; closureCount: number }> = {
    Apartments: { incomeCents: null, expenseCents: 0, receiptCount: 0, closureCount: 0 },
    Restaurant: { incomeCents: 0, expenseCents: 0, receiptCount: 0, closureCount: 0 },
  };
  const countedReceiptIds = new Set<number>();
  const countedClosureIds = new Set<number>();
  const receiptDetails: Array<(typeof receipts)[number] & { business: AccountingBusiness }> = [];

  for (const receipt of receipts) {
    const business = businessForCompany(receipt.company);
    if (!business || countedReceiptIds.has(receipt.id) || receipt.grossAmountCents === null) continue;
    countedReceiptIds.add(receipt.id);
    summaries[business].expenseCents += receipt.grossAmountCents;
    summaries[business].receiptCount += 1;
    receiptDetails.push({ ...receipt, business });
  }
  for (const closure of closures) {
    const business = businessForCompany(closure.company);
    if (business !== "Restaurant" || countedClosureIds.has(closure.id) || closure.totalCents === null) continue;
    countedClosureIds.add(closure.id);
    summaries.Restaurant.incomeCents = (summaries.Restaurant.incomeCents ?? 0) + closure.totalCents;
    summaries.Restaurant.closureCount += 1;
  }
  if (!summaries.Restaurant.closureCount) summaries.Restaurant.incomeCents = null;

  return Response.json({
    month: selectedMonth,
    businesses: {
      Apartments: {
        ...summaries.Apartments,
        balanceCents: null,
        incomeSource: {
          label: "Lesender Lodgify-Abgleich",
          available: false,
          status: lodgifyConnection[0]?.status ?? "not_configured",
          lastSyncedAt: lodgifyConnection[0]?.lastSyncedAt ?? null,
          lastError: lodgifyConnection[0]?.lastError ?? null,
        },
      },
      Restaurant: {
        ...summaries.Restaurant,
        balanceCents: summaries.Restaurant.incomeCents === null ? null : summaries.Restaurant.incomeCents - summaries.Restaurant.expenseCents,
        incomeSource: {
          label: "Verdichteter Kassen-Tagesabschluss",
          available: summaries.Restaurant.incomeCents !== null,
          status: summaries.Restaurant.incomeCents === null ? "not_connected" : "imported",
          lastSyncedAt: null,
          lastError: null,
        },
      },
    },
    receipts: receiptDetails.sort((a, b) => (b.receiptDate ?? "").localeCompare(a.receiptDate ?? "") || b.id - a.id),
    accountingSources,
    receiptMatchingStatus: accountingSources.some((source) => source.sourceKind === "sumup_account_csv")
      ? "waiting_for_complete_receipts"
      : "not_available",
  });
}
