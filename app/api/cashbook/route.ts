import { env } from "cloudflare:workers";
import { and, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { calculateCashPosition, sortCashQueueRows, summarizeCashQueue } from "../../../db/accounting-safety";
import { getSessionUser } from "../../../db/auth";
import { getDb } from "../../../db";
import { cashbookHandoffBatches, cashbookHandoffItems, cashbookOpeningBalances, cashbookQueue, posDailyClosures, receiptUploads } from "../../../db/schema";

const editablePaymentMethods = new Set(["cash", "bank_transfer", "debit_card", "credit_card"]);
const selectableStatuses = new Set(["ready", "ready_for_dry_run"]);

function monthRange(value: string | null) {
  const month = value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : new Date().toISOString().slice(0, 7);
  const [year, monthNumber] = month.split("-").map(Number);
  const next = monthNumber === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNumber + 1).padStart(2, "0")}-01`;
  return { month, start: `${month}-01`, next };
}

function parseAmount(value: unknown) {
  const amount = Number(value);
  return Number.isInteger(amount) && amount > 0 ? amount : null;
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Das Kassenbuch ist nur im Chef-Adminbereich sichtbar." }, { status: 403 });

  const range = monthRange(new URL(request.url).searchParams.get("month"));
  const db = getDb();
  const [activeRows, bookedExpenses, dailyClosures, openingBalances, activeBatches, activeHandoffItems] = await Promise.all([
    db.select({
      id: cashbookQueue.id,
      receiptUploadId: cashbookQueue.receiptUploadId,
      company: cashbookQueue.company,
      receiptDate: cashbookQueue.receiptDate,
      vendor: cashbookQueue.vendor,
      purpose: cashbookQueue.purpose,
      amountCents: cashbookQueue.amountCents,
      currency: cashbookQueue.currency,
      status: cashbookQueue.status,
      externalReference: cashbookQueue.externalReference,
      lastError: cashbookQueue.lastError,
      claimedAt: cashbookQueue.claimedAt,
      dryRunAt: cashbookQueue.dryRunAt,
      postedAt: cashbookQueue.postedAt,
      createdAt: cashbookQueue.createdAt,
      updatedAt: cashbookQueue.updatedAt,
      filename: receiptUploads.filename,
      paymentMethod: receiptUploads.paymentMethod,
      extractionStatus: receiptUploads.extractionStatus,
      uploadedBy: sql<string>`CASE
        WHEN NULLIF(TRIM(${receiptUploads.uploaderDisplayNameSnapshot}), '') IS NOT NULL THEN ${receiptUploads.uploaderDisplayNameSnapshot}
        WHEN EXISTS (SELECT 1 FROM dropbox_document_inbox source WHERE source.receipt_upload_id = ${receiptUploads.id})
          OR EXISTS (SELECT 1 FROM getmyinvoices_document_inbox source WHERE source.receipt_upload_id = ${receiptUploads.id}) THEN 'Systemimport'
        ELSE 'Unbekannt'
      END`,
    }).from(cashbookQueue)
      .innerJoin(receiptUploads, eq(cashbookQueue.receiptUploadId, receiptUploads.id))
      .where(and(eq(receiptUploads.receiptKind, "business"), eq(receiptUploads.paymentMethod, "cash"), eq(receiptUploads.documentStream, "cash_expense"), ne(cashbookQueue.status, "booked")))
      .orderBy(sql`${cashbookQueue.receiptDate} IS NULL`, desc(cashbookQueue.receiptDate), desc(cashbookQueue.updatedAt), desc(cashbookQueue.id)).limit(500),
    db.select({
      id: cashbookQueue.id,
      receiptUploadId: cashbookQueue.receiptUploadId,
      company: cashbookQueue.company,
      receiptDate: cashbookQueue.receiptDate,
      vendor: cashbookQueue.vendor,
      purpose: cashbookQueue.purpose,
      amountCents: cashbookQueue.amountCents,
      currency: cashbookQueue.currency,
      status: cashbookQueue.status,
      externalReference: cashbookQueue.externalReference,
      postedAt: cashbookQueue.postedAt,
      updatedAt: cashbookQueue.updatedAt,
      filename: receiptUploads.filename,
      extractionStatus: receiptUploads.extractionStatus,
    }).from(cashbookQueue)
      .innerJoin(receiptUploads, eq(cashbookQueue.receiptUploadId, receiptUploads.id))
      .where(and(eq(receiptUploads.receiptKind, "business"), eq(cashbookQueue.status, "booked"), gte(cashbookQueue.receiptDate, range.start), lt(cashbookQueue.receiptDate, range.next)))
      .orderBy(desc(cashbookQueue.receiptDate), desc(cashbookQueue.postedAt), desc(cashbookQueue.id)).limit(500),
    db.select().from(posDailyClosures).orderBy(desc(posDailyClosures.businessDate), desc(posDailyClosures.id)).limit(1000),
    db.select().from(cashbookOpeningBalances).where(and(eq(cashbookOpeningBalances.company, "Restaurant"), eq(cashbookOpeningBalances.status, "confirmed"))).orderBy(desc(cashbookOpeningBalances.balanceDate), desc(cashbookOpeningBalances.id)).limit(1),
    db.select().from(cashbookHandoffBatches).where(inArray(cashbookHandoffBatches.status, ["prepared", "in_progress"])).orderBy(desc(cashbookHandoffBatches.createdAt)).limit(20),
    db.select().from(cashbookHandoffItems).where(inArray(cashbookHandoffItems.status, ["prepared", "in_progress"])),
  ]);

  const activeHandoffByReceipt = new Map(activeHandoffItems.map((item) => [item.receiptUploadId, item.status]));
  const cashExpenses = sortCashQueueRows(activeRows).map((row) => ({
    ...row,
    handoffStatus: activeHandoffByReceipt.get(row.receiptUploadId) ?? null,
    selectable: selectableStatuses.has(row.status)
      && row.extractionStatus === "complete"
      && Boolean(row.receiptDate && row.vendor && row.amountCents !== null && row.amountCents > 0)
      && row.currency === "EUR"
      && !row.claimedAt
      && !activeHandoffByReceipt.has(row.receiptUploadId),
  }));
  const summary = summarizeCashQueue(cashExpenses);
  const cashPosition = calculateCashPosition(openingBalances[0] ?? null, dailyClosures, bookedExpenses);
  const updatedCandidates = [
    openingBalances[0]?.confirmedAt,
    ...dailyClosures.map((row) => row.updatedAt),
    ...bookedExpenses.map((row) => row.postedAt),
  ].filter((value): value is string => Boolean(value)).sort();

  return Response.json({
    cashExpenses,
    cashExpenseSummary: summary,
    bookedExpenses,
    archiveMonth: range.month,
    dailyClosures,
    activeBatches,
    cashPosition: {
      ...cashPosition,
      company: "Restaurant",
      openingBalanceDate: openingBalances[0]?.balanceDate ?? null,
      dataUpdatedAt: updatedCandidates.at(-1) ?? null,
      sourceStatus: {
        openingBalance: openingBalances.length ? "confirmed" : "missing",
        dailyClosures: cashPosition.closureCount ? "confirmed" : "missing",
        bookedExpenses: "confirmed_only",
      },
    },
    mode: "explicit_admin_handoff_only",
  });
}

export async function PATCH(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen Barbelege bearbeiten oder umstufen." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as {
    action?: unknown;
    receiptUploadId?: unknown;
    receiptDate?: unknown;
    vendor?: unknown;
    amountCents?: unknown;
    paymentMethod?: unknown;
  };
  if (payload.action !== "update_receipt") return Response.json({ error: "Ungültige Kassenbuchaktion." }, { status: 400 });
  const receiptUploadId = Number(payload.receiptUploadId);
  const receiptDate = typeof payload.receiptDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.receiptDate) ? payload.receiptDate : null;
  const vendor = typeof payload.vendor === "string" ? payload.vendor.trim().slice(0, 180) : "";
  const amountCents = parseAmount(payload.amountCents);
  const paymentMethod = typeof payload.paymentMethod === "string" && editablePaymentMethods.has(payload.paymentMethod) ? payload.paymentMethod : null;
  if (!Number.isInteger(receiptUploadId) || receiptUploadId < 1 || !receiptDate || vendor.length < 2 || amountCents === null || !paymentMethod) {
    return Response.json({ error: "Datum, Beschreibung, positiver Betrag und Zahlungsart müssen vollständig geprüft sein." }, { status: 400 });
  }
  const db = getDb();
  const [queue] = await db.select().from(cashbookQueue).where(eq(cashbookQueue.receiptUploadId, receiptUploadId)).limit(1);
  const [receipt] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, receiptUploadId)).limit(1);
  if (!queue || !receipt) return Response.json({ error: "Der Barbeleg wurde nicht gefunden." }, { status: 404 });
  if (receipt.receiptKind !== "business") return Response.json({ error: "Private Belege sind vom betrieblichen Kassenbuch ausgeschlossen." }, { status: 409 });
  const [activeHandoff] = await db.select().from(cashbookHandoffItems)
    .where(and(eq(cashbookHandoffItems.receiptUploadId, receiptUploadId), inArray(cashbookHandoffItems.status, ["prepared", "in_progress"]))).limit(1);
  if (activeHandoff) return Response.json({ error: "Dieser Beleg gehört bereits zu einer vorbereiteten oder laufenden Übergabe. Bitte den Stapel zuerst kontrolliert abbrechen." }, { status: 409 });
  if (queue.status === "booked" || queue.status === "in_progress" || queue.postedAt || queue.claimedAt) return Response.json({ error: "Dieser Beleg ist gebucht oder gerade gesperrt und kann nicht mehr bearbeitet werden." }, { status: 409 });
  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  if (!d1) return Response.json({ error: "Die Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
  const now = new Date().toISOString();

  if (paymentMethod === "cash") {
    await d1.batch([
      d1.prepare(`UPDATE receipt_uploads SET receipt_date = ?, vendor = ?, gross_amount_cents = ?, extraction_status = 'complete',
        document_stream = 'cash_expense', payment_method = 'cash', reconciliation_status = 'not_applicable', cashbook_status = 'ready'
        WHERE id = ?`).bind(receiptDate, vendor, amountCents, receiptUploadId),
      d1.prepare(`UPDATE cashbook_queue SET receipt_date = ?, vendor = ?, purpose = ?, amount_cents = ?, currency = 'EUR',
        status = 'ready', last_error = NULL, updated_at = ? WHERE receipt_upload_id = ?`)
        .bind(receiptDate, vendor, vendor, amountCents, now, receiptUploadId),
      d1.prepare(`INSERT INTO cashbook_audit_events
        (cashbook_queue_id, receipt_upload_id, event_type, details, actor_user_id, created_at)
        VALUES (?, ?, 'admin_edited', 'Datum, Beschreibung und Betrag erneut validiert', ?, ?)`)
        .bind(queue.id, receiptUploadId, user.id, now),
    ]);
    return Response.json({ ok: true, movedTo: "cashbook", booked: false });
  }

  await d1.batch([
    d1.prepare(`UPDATE receipt_uploads SET receipt_date = ?, vendor = ?, gross_amount_cents = ?, extraction_status = 'complete',
      document_stream = 'account_card', payment_method = ?, reconciliation_status = 'waiting_for_statement', cashbook_status = 'not_applicable'
      WHERE id = ?`).bind(receiptDate, vendor, amountCents, paymentMethod, receiptUploadId),
    d1.prepare(`INSERT INTO cashbook_audit_events
      (cashbook_queue_id, receipt_upload_id, event_type, details, actor_user_id, created_at)
      VALUES (?, ?, 'reclassified_to_account_card', ?, ?, ?)`)
      .bind(queue.id, receiptUploadId, `Zahlungsart=${paymentMethod}`, user.id, now),
    d1.prepare("DELETE FROM cashbook_queue WHERE receipt_upload_id = ?").bind(receiptUploadId),
  ]);
  return Response.json({ ok: true, movedTo: "account_card", booked: false });
}
