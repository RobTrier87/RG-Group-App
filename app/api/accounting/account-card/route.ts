import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { buildAccountReconciliation, dateDistanceDays, isRelevantAccountPayment } from "../../../../db/accounting-safety";
import { assertSameOriginMutation } from "../../../../db/accounting-company-scope";
import { getSessionUser } from "../../../../db/auth";
import { getDb } from "../../../../db";
import { accountCardDocuments, accountingAccountConnections, accountingAccountTransactions, accountingMonthlySources, receiptAccountMatches, receiptUploads } from "../../../../db/schema";

type AccountCompany = "Restaurant" | "Apartments";
const companies = new Set<AccountCompany>(["Restaurant", "Apartments"]);
const cardPaymentMethods = ["debit_card", "credit_card", "ec_card", "visa", "other_card"];
const transferPaymentMethods = ["bank_transfer", "bank_account"];

function parseCompany(value: unknown): AccountCompany | null {
  return typeof value === "string" && companies.has(value as AccountCompany) ? value as AccountCompany : null;
}

function connector(company: AccountCompany, record: typeof accountingAccountConnections.$inferSelect | undefined) {
  if (company === "Restaurant") return {
    provider: "sumup",
    label: "SumUp",
    status: record?.status ?? "not_configured",
    configured: Boolean(record?.encryptedSecret),
    externalSyncEnabled: record?.status === "connected" && Boolean(record.encryptedSecret),
    accountLabel: record?.accountLabel ?? null,
    lastSyncedAt: record?.lastSyncedAt ?? null,
    retryNotBefore: record?.retryNotBefore ?? null,
    lastError: record?.lastError ?? null,
    message: record?.encryptedSecret
      ? "Der API-Key liegt ausschließlich AES-GCM-verschlüsselt auf dem Server. Die App verwendet ihn nur für lesende SumUp-GET-Abfragen."
      : "Den geheimen SumUp API-Key kannst du im geschützten Admin-Dialog hinterlegen und serverseitig prüfen lassen.",
  };
  return {
    provider: "sparkasse_connector_gate",
    label: "Sparkassenkonto",
    status: "approved_connector_required",
    configured: false,
    externalSyncEnabled: false,
    accountLabel: null,
    lastSyncedAt: null,
    retryNotBefore: null,
    lastError: null,
    message: "Die App akzeptiert hier ausschließlich einen später freigegebenen Banking-Connector. Keine Onlinebanking-Zugangsdaten oder erfundene API-Schlüssel werden erfasst.",
  };
}

async function loadReconciliation(company: AccountCompany) {
  const db = getDb();
  const [transactionRows, cardReceipts, transferReceipts, sources, documents, connectionRows] = await Promise.all([
    db.select({
      id: accountingAccountTransactions.id,
      sourceImportId: accountingAccountTransactions.sourceImportId,
      externalTransactionId: accountingAccountTransactions.externalTransactionId,
      bookingDate: accountingAccountTransactions.bookingDate,
      reference: accountingAccountTransactions.reference,
      amountCents: accountingAccountTransactions.amountCents,
      availableBalanceCents: accountingAccountTransactions.availableBalanceCents,
      currency: accountingAccountTransactions.currency,
      direction: accountingAccountTransactions.direction,
      matchingStatus: accountingAccountTransactions.matchingStatus,
      createdAt: accountingAccountTransactions.createdAt,
    }).from(accountingAccountTransactions)
      .innerJoin(accountingMonthlySources, eq(accountingAccountTransactions.sourceImportId, accountingMonthlySources.id))
      .where(eq(accountingMonthlySources.company, company))
      .orderBy(desc(accountingAccountTransactions.bookingDate), desc(accountingAccountTransactions.id)).limit(2000),
    loadReceipts(company, cardPaymentMethods),
    loadReceipts(company, transferPaymentMethods),
    db.select({ id: accountingMonthlySources.id, month: accountingMonthlySources.month, sourceKind: accountingMonthlySources.sourceKind, filename: accountingMonthlySources.filename, recordCount: accountingMonthlySources.recordCount, status: accountingMonthlySources.status, importedAt: accountingMonthlySources.importedAt })
      .from(accountingMonthlySources).where(eq(accountingMonthlySources.company, company)).orderBy(desc(accountingMonthlySources.month), desc(accountingMonthlySources.id)),
    db.select().from(accountCardDocuments).where(eq(accountCardDocuments.company, company)).orderBy(desc(accountCardDocuments.documentDate), desc(accountCardDocuments.createdAt)),
    db.select().from(accountingAccountConnections).where(and(
      eq(accountingAccountConnections.company, company),
      eq(accountingAccountConnections.provider, company === "Restaurant" ? "sumup" : "sparkasse_open_banking"),
    )).limit(1),
  ]);
  const transactionIds = new Set(transactionRows.map((transaction) => transaction.id));
  const receiptIds = new Set([...cardReceipts, ...transferReceipts].map((receipt) => receipt.id));
  const matches = (await db.select().from(receiptAccountMatches).where(inArray(receiptAccountMatches.status, ["proposed", "confirmed"])))
    .filter((match) => transactionIds.has(match.accountTransactionId) && receiptIds.has(match.receiptUploadId));
  const matchableReceipts = [...cardReceipts, ...transferReceipts];
  const reconciliation = buildAccountReconciliation(transactionRows, matchableReceipts, matches);
  const stateByTransaction = new Map(reconciliation.map((row) => [row.transactionId, row]));
  const receiptById = new Map(matchableReceipts.map((receipt) => [receipt.id, receipt]));
  const relevantTransactions = transactionRows.filter(isRelevantAccountPayment).map((transaction) => {
    const state = stateByTransaction.get(transaction.id) ?? { state: "missing_receipt", matchedReceiptId: null, candidateReceiptIds: [] };
    return {
      ...transaction,
      matchState: state.state,
      matchedReceipt: state.matchedReceiptId ? receiptById.get(state.matchedReceiptId) ?? null : null,
      candidateReceipts: state.candidateReceiptIds.map((id) => receiptById.get(id)).filter(Boolean),
    };
  });
  const matchedCount = relevantTransactions.filter((transaction) => transaction.matchState === "matched").length;
  return {
    company,
    connector: connector(company, connectionRows[0]),
    transactions: relevantTransactions,
    cardReceipts,
    transferReceipts,
    sources,
    documents,
    counts: {
      totalTransactions: transactionRows.length,
      relevantPayments: relevantTransactions.length,
      matched: matchedCount,
      open: relevantTransactions.length - matchedCount,
      cardReceipts: cardReceipts.length,
      transferReceipts: transferReceipts.length,
      documents: documents.length,
    },
  };
}

function loadReceipts(company: AccountCompany, methods: string[]) {
  const db = getDb();
  return db.select({
    id: receiptUploads.id,
    filename: receiptUploads.filename,
    company: receiptUploads.company,
    receiptDate: receiptUploads.receiptDate,
    vendor: receiptUploads.vendor,
    grossAmountCents: receiptUploads.grossAmountCents,
    currency: receiptUploads.currency,
    extractionStatus: receiptUploads.extractionStatus,
    documentStream: receiptUploads.documentStream,
    paymentMethod: receiptUploads.paymentMethod,
    receiptKind: receiptUploads.receiptKind,
    reconciliationStatus: receiptUploads.reconciliationStatus,
    createdAt: receiptUploads.createdAt,
    uploadedBy: sql<string>`CASE
      WHEN NULLIF(TRIM(${receiptUploads.uploaderDisplayNameSnapshot}), '') IS NOT NULL THEN ${receiptUploads.uploaderDisplayNameSnapshot}
      WHEN EXISTS (SELECT 1 FROM dropbox_document_inbox source WHERE source.receipt_upload_id = ${receiptUploads.id})
        OR EXISTS (SELECT 1 FROM getmyinvoices_document_inbox source WHERE source.receipt_upload_id = ${receiptUploads.id}) THEN 'Systemimport'
      ELSE 'Unbekannt'
    END`,
  }).from(receiptUploads).where(and(
    eq(receiptUploads.company, company),
    eq(receiptUploads.receiptKind, "business"),
    eq(receiptUploads.documentStream, "account_card"),
    inArray(receiptUploads.paymentMethod, methods),
  )).orderBy(desc(receiptUploads.receiptDate), desc(receiptUploads.createdAt)).limit(2000);
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Konto & Karte ist nur für Administratoren sichtbar." }, { status: 403 });
  const company = parseCompany(new URL(request.url).searchParams.get("company"));
  if (!company) return Response.json({ error: "Bitte wähle Robertino’s oder City Apartments." }, { status: 400 });
  return Response.json(await loadReconciliation(company));
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen Kontobelege zuordnen." }, { status: 403 });
  try { assertSameOriginMutation(request); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Sicherheitsprüfung fehlgeschlagen." }, { status: 403 }); }
  const payload = await request.json().catch(() => ({})) as { action?: unknown; company?: unknown; transactionId?: unknown; receiptId?: unknown };
  if (payload.action !== "confirm_match") return Response.json({ error: "Ungültige Kontoaktion." }, { status: 400 });
  const company = parseCompany(payload.company);
  if (!company) return Response.json({ error: "Die Firmenzuordnung fehlt oder ist ungültig." }, { status: 400 });
  const transactionId = Number(payload.transactionId);
  const receiptId = Number(payload.receiptId);
  if (!Number.isInteger(transactionId) || transactionId < 1 || !Number.isInteger(receiptId) || receiptId < 1) return Response.json({ error: "Ungültige Zuordnung." }, { status: 400 });

  const current = await loadReconciliation(company);
  const transaction = current.transactions.find((row) => row.id === transactionId);
  const receipt = [...current.cardReceipts, ...current.transferReceipts].find((row) => row.id === receiptId);
  if (!transaction || !receipt || receipt.company !== company) return Response.json({ error: "Transaktion oder Beleg gehört nicht zum gewählten Unternehmen." }, { status: 404 });
  if (transaction.matchState === "matched" && transaction.matchedReceipt?.id === receiptId) return Response.json({ ok: true, alreadyMatched: true });
  if (transaction.matchState !== "unique_candidate" || transaction.candidateReceipts.length !== 1 || transaction.candidateReceipts[0]?.id !== receiptId) {
    return Response.json({ error: "Diese Zuordnung ist nicht eindeutig. Bitte die Mehrfachtreffer manuell prüfen." }, { status: 409 });
  }
  if (receipt.grossAmountCents !== Math.abs(transaction.amountCents) || receipt.currency !== transaction.currency || !receipt.receiptDate || dateDistanceDays(receipt.receiptDate, transaction.bookingDate) > 14) {
    return Response.json({ error: "Betrag, Währung oder Datum passen nicht eindeutig zusammen." }, { status: 409 });
  }

  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  if (!d1) return Response.json({ error: "Die Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
  const now = new Date().toISOString();
  try {
    await d1.batch([
      d1.prepare(`INSERT INTO receipt_account_matches
        (receipt_upload_id, account_transaction_id, status, confidence_basis, created_by, confirmed_by, confirmed_at, created_at)
        VALUES (?, ?, 'confirmed', 'admin_confirmed_unique_amount_currency_date_company_scoped', ?, ?, ?, ?)`)
        .bind(receiptId, transactionId, user.id, user.id, now, now),
      d1.prepare("UPDATE accounting_account_transactions SET matching_status = 'matched' WHERE id = ? AND source_import_id IN (SELECT id FROM accounting_monthly_sources WHERE company = ?)").bind(transactionId, company),
      d1.prepare("UPDATE receipt_uploads SET reconciliation_status = 'matched' WHERE id = ? AND company = ?").bind(receiptId, company),
    ]);
  } catch {
    return Response.json({ error: "Die Zuordnung wurde parallel verändert. Bitte Ansicht aktualisieren und erneut prüfen." }, { status: 409 });
  }
  return Response.json({ ok: true, booked: false, company, message: "Beleg und Transaktion sind firmengebunden zugeordnet; es wurde nichts gebucht." });
}
