import { and, eq } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { decryptAccountSecret, encryptAccountSecret } from "../../../../db/account-connection-crypto";
import { accountProviderForCompany, assertSameOriginMutation, parseAccountingCompany, type AccountingCompanyScope } from "../../../../db/accounting-company-scope";
import { getSessionUser } from "../../../../db/auth";
import { getDb } from "../../../../db";
import { accountingAccountConnections, accountingConnectionAudit } from "../../../../db/schema";

type RuntimeEnv = typeof env & { DB?: D1Database; INTEGRATION_ENCRYPTION_KEY?: string };
type SumUpProfile = { merchant_profile?: Record<string, unknown> } & Record<string, unknown>;
type SumUpHistoryItem = Record<string, unknown>;
type SumUpHistoryPage = { items?: SumUpHistoryItem[]; links?: Array<{ rel?: unknown; href?: unknown }> };

class SumUpRateLimitError extends Error {
  constructor(message: string, readonly retryNotBefore: string) { super(message); }
}

function publicConnection(record: typeof accountingAccountConnections.$inferSelect | undefined, company: AccountingCompanyScope) {
  return {
    company,
    provider: accountProviderForCompany(company),
    configured: Boolean(record?.encryptedSecret),
    status: record?.status ?? "not_configured",
    accountLabel: record?.accountLabel ?? null,
    lastSyncedAt: record?.lastSyncedAt ?? null,
    retryNotBefore: record?.retryNotBefore ?? null,
    lastError: record?.lastError ?? null,
    capability: company === "Restaurant" ? "sumup_api_key_read_only" : "sparkasse_open_banking_provider_required",
    // No encryptedSecret, key fingerprint/suffix or raw provider response may
    // enter this browser-facing object.
  };
}

function textField(source: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) if (typeof source[key] === "string" && source[key]) return source[key] as string;
  return null;
}

function retryDate(response: Response) {
  const retryAfter = response.headers.get("retry-after")?.trim();
  if (retryAfter && /^\d+$/.test(retryAfter)) return new Date(Date.now() + Math.max(30, Number(retryAfter)) * 1000);
  if (retryAfter) {
    const parsed = Date.parse(retryAfter);
    if (Number.isFinite(parsed) && parsed > Date.now()) return new Date(parsed);
  }
  return new Date(Date.now() + 60_000);
}

function secureStoreReady(keyValue: string | undefined) {
  if (!keyValue) return false;
  try { return Uint8Array.from(atob(keyValue), (character) => character.charCodeAt(0)).length === 32; }
  catch { return false; }
}

async function audit(company: AccountingCompanyScope, provider: string, action: string, outcome: string, actorUserId: number) {
  await getDb().insert(accountingConnectionAudit).values({ company, provider, action, outcome, actorUserId, createdAt: new Date().toISOString() });
}

async function markSumUpFailure(message: string, retryNotBefore: string | null) {
  const runtime = env as RuntimeEnv;
  if (!runtime.DB) return;
  await runtime.DB.prepare(`UPDATE accounting_account_connections
    SET status = CASE WHEN encrypted_secret IS NULL THEN 'error' ELSE 'connected' END,
        retry_not_before = ?, last_error = ?, updated_at = ?
    WHERE company = 'Restaurant' AND provider = 'sumup'`)
    .bind(retryNotBefore, message, new Date().toISOString()).run();
}

async function testSumUpKey(apiKey: string) {
  let response: Response;
  try {
    response = await fetch("https://api.sumup.com/v0.1/me", {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    });
  } catch {
    throw new Error("SumUp ist gerade nicht erreichbar. Der API-Key wurde nicht gespeichert.");
  }
  if (response.status === 429) throw new SumUpRateLimitError("SumUp begrenzt die Verbindungstests vorübergehend.", retryDate(response).toISOString());
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403
    ? "SumUp hat den API-Key abgelehnt. Bitte einen geheimen API-Key prüfen; ein öffentlicher Schlüssel ist nicht geeignet."
    : `Die SumUp-Verbindung konnte nicht geprüft werden (HTTP ${response.status}).`);
  const payload = await response.json().catch(() => null) as SumUpProfile | null;
  const merchant = payload?.merchant_profile && typeof payload.merchant_profile === "object" ? payload.merchant_profile : payload;
  if (!merchant || typeof merchant !== "object") throw new Error("SumUp hat kein lesbares Händlerprofil geliefert. Der API-Key wurde nicht gespeichert.");
  const merchantCode = textField(merchant, "merchant_code");
  if (!merchantCode) throw new Error("Im SumUp-Händlerprofil fehlt der Händlercode. Der API-Key wurde nicht gespeichert.");
  return {
    merchantCode,
    accountLabel: textField(merchant, "business_name", "company_name", "name") ?? `SumUp · ${merchantCode}`,
  };
}

function historyItem(item: SumUpHistoryItem, merchantCode: string) {
  const itemMerchant = textField(item, "merchant_code");
  if (itemMerchant && itemMerchant !== merchantCode) throw new Error("SumUp hat eine Transaktion eines anderen Händlerkontos geliefert. Der Abgleich wurde abgebrochen.");
  const externalTransactionId = textField(item, "transaction_id", "id", "transaction_code");
  const timestamp = textField(item, "timestamp");
  const amount = typeof item.amount === "number" ? item.amount : Number(item.amount);
  const currency = textField(item, "currency");
  if (!externalTransactionId || !timestamp || !/^\d{4}-\d{2}-\d{2}/.test(timestamp) || !Number.isFinite(amount) || !currency) return null;
  const type = textField(item, "type") ?? "PAYMENT";
  const debit = type === "REFUND" || type === "CHARGE_BACK";
  return {
    externalTransactionId,
    bookingDate: timestamp.slice(0, 10),
    reference: textField(item, "product_summary", "transaction_code") ?? "SumUp-Transaktion",
    amountCents: Math.round(Math.abs(amount) * 100) * (debit ? -1 : 1),
    currency,
    direction: debit ? "debit" : "credit",
  };
}

function nextHistoryUrl(current: URL, page: SumUpHistoryPage, merchantCode: string) {
  const href = page.links?.find((link) => link.rel === "next" && typeof link.href === "string")?.href;
  if (typeof href !== "string") return null;
  const next = new URL(href, current);
  const expectedPath = `/v2.1/merchants/${encodeURIComponent(merchantCode)}/transactions/history`;
  if (next.protocol !== "https:" || next.hostname !== "api.sumup.com" || next.pathname !== expectedPath) {
    throw new Error("SumUp hat einen ungültigen Folgeseiten-Link geliefert. Der Abgleich wurde beendet.");
  }
  return next;
}

async function ensureSumUpSource(runtime: RuntimeEnv, merchantCode: string, userId: number) {
  if (!runtime.DB) throw new Error("Die Buchhaltungsdatenbank ist nicht verfügbar.");
  const now = new Date().toISOString();
  const sourceHash = `sumup-api:Restaurant:${merchantCode}`;
  await runtime.DB.prepare(`INSERT OR IGNORE INTO accounting_monthly_sources
    (company, month, source_kind, filename, storage_key, source_hash, status, record_count, note, imported_by, imported_at, created_at)
    VALUES ('Restaurant', 'laufend', 'sumup_api', 'SumUp API · nur lesend', ?, ?, 'connected', 0,
      'Logische API-Quelle ohne hochgeladene Datei', ?, ?, ?)`)
    .bind(`provider://sumup/${merchantCode}`, sourceHash, userId, now, now).run();
  const result = await runtime.DB.prepare("SELECT id FROM accounting_monthly_sources WHERE source_hash = ? AND company = 'Restaurant' LIMIT 1").bind(sourceHash).first() as { id?: number } | null;
  if (!result?.id) throw new Error("Die firmengebundene SumUp-Quelle konnte nicht angelegt werden.");
  return result.id;
}

async function syncSumUp(connection: typeof accountingAccountConnections.$inferSelect, runtime: RuntimeEnv, userId: number) {
  if (!runtime.DB) throw new Error("Die Buchhaltungsdatenbank ist nicht verfügbar.");
  if (!connection.encryptedSecret || !connection.externalAccountId) throw new Error("Bitte zuerst den SumUp API-Key sicher hinterlegen.");
  const apiKey = await decryptAccountSecret(connection.encryptedSecret, runtime.INTEGRATION_ENCRYPTION_KEY, "Restaurant", "sumup");
  const sourceImportId = await ensureSumUpSource(runtime, connection.externalAccountId, userId);
  const first = new URL(`https://api.sumup.com/v2.1/merchants/${encodeURIComponent(connection.externalAccountId)}/transactions/history`);
  first.searchParams.set("order", "ascending");
  first.searchParams.set("limit", "100");
  if (connection.syncCursor) first.searchParams.set("changes_since", connection.syncCursor);
  let next: URL | null = first;
  let pageCount = 0;
  let synced = 0;
  const now = new Date().toISOString();
  while (next && pageCount < 20) {
    pageCount += 1;
    let response: Response;
    try { response = await fetch(next, { method: "GET", headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } }); }
    catch { throw new Error("SumUp ist gerade nicht erreichbar. Vorhandene Transaktionen bleiben unverändert."); }
    if (response.status === 429) throw new SumUpRateLimitError("SumUp begrenzt den lesenden Abgleich vorübergehend.", retryDate(response).toISOString());
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403
      ? "SumUp akzeptiert den gespeicherten API-Key nicht mehr. Bitte ihn ersetzen."
      : `SumUp-Transaktionen konnten nicht gelesen werden (HTTP ${response.status}).`);
    const page = await response.json().catch(() => null) as SumUpHistoryPage | null;
    if (!page || !Array.isArray(page.items)) throw new Error("SumUp hat keine gültige Transaktionsliste geliefert.");
    const rows = page.items.map((item) => historyItem(item, connection.externalAccountId!)).filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (rows.length) {
      await runtime.DB.batch(rows.map((row) => runtime.DB!.prepare(`INSERT INTO accounting_account_transactions
        (source_import_id, external_transaction_id, booking_date, reference, amount_cents, available_balance_cents, currency, direction, matching_status, created_at)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'waiting_for_complete_receipts', ?)
        ON CONFLICT(source_import_id, external_transaction_id) DO UPDATE SET
          booking_date = excluded.booking_date, reference = excluded.reference, amount_cents = excluded.amount_cents,
          currency = excluded.currency, direction = excluded.direction`)
        .bind(sourceImportId, row.externalTransactionId, row.bookingDate, row.reference, row.amountCents, row.currency, row.direction, now)));
      synced += rows.length;
    }
    next = nextHistoryUrl(next, page, connection.externalAccountId);
  }
  if (next) throw new Error("Der SumUp-Abgleich umfasst mehr als 2.000 Änderungen. Bitte den Zeitraum kontrolliert eingrenzen.");
  const cursor = new Date(Date.now() - 5 * 60_000).toISOString();
  const total = await runtime.DB.prepare("SELECT COUNT(*) AS count FROM accounting_account_transactions WHERE source_import_id = ?").bind(sourceImportId).first() as { count?: number } | null;
  await runtime.DB.prepare("UPDATE accounting_monthly_sources SET record_count = ?, status = 'connected', imported_at = ? WHERE id = ? AND company = 'Restaurant'").bind(Number(total?.count ?? 0), now, sourceImportId).run();
  await getDb().update(accountingAccountConnections).set({ status: "connected", syncCursor: cursor, lastSyncedAt: now, retryNotBefore: null, lastError: null, updatedAt: now })
    .where(and(eq(accountingAccountConnections.company, "Restaurant"), eq(accountingAccountConnections.provider, "sumup")));
  return synced;
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Konto-Verbindungen sind nur für Administratoren sichtbar." }, { status: 403 });
  const company = parseAccountingCompany(new URL(request.url).searchParams.get("company"));
  if (!company) return Response.json({ error: "Bitte Robertino’s oder City Apartments ausdrücklich auswählen." }, { status: 400 });
  const provider = accountProviderForCompany(company);
  const [record] = await getDb().select().from(accountingAccountConnections)
    .where(and(eq(accountingAccountConnections.company, company), eq(accountingAccountConnections.provider, provider))).limit(1);
  return Response.json({ connection: publicConnection(record, company) });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen Konto-Verbindungen ändern." }, { status: 403 });
  try { assertSameOriginMutation(request); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Sicherheitsprüfung fehlgeschlagen." }, { status: 403 }); }
  const payload = await request.json().catch(() => ({})) as { company?: unknown; action?: unknown; apiKey?: unknown };
  const company = parseAccountingCompany(payload.company);
  if (!company) return Response.json({ error: "Bitte Robertino’s oder City Apartments ausdrücklich auswählen." }, { status: 400 });
  const provider = accountProviderForCompany(company);
  if (company !== "Restaurant" || provider !== "sumup") {
    return Response.json({ error: "Für City Apartments ist nur ein späterer zugelassener Sparkassen/Open-Banking-Weg vorgesehen. Bank-Zugangsdaten werden hier nicht angenommen." }, { status: 409 });
  }
  const runtime = env as RuntimeEnv;
  const db = getDb();
  const [existing] = await db.select().from(accountingAccountConnections)
    .where(and(eq(accountingAccountConnections.company, company), eq(accountingAccountConnections.provider, provider))).limit(1);
  if (payload.action !== "disconnect_sumup" && existing?.retryNotBefore && Date.parse(existing.retryNotBefore) > Date.now()) {
    return Response.json({ error: existing.lastError ?? "SumUp ist vorübergehend begrenzt.", retryNotBefore: existing.retryNotBefore }, { status: 429 });
  }

  if (payload.action === "connect_sumup") {
    const apiKey = typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";
    if (apiKey.length < 20) return Response.json({ error: "Bitte den vollständigen geheimen SumUp API-Key eingeben." }, { status: 400 });
    if (!runtime.DB) return Response.json({ error: "Die Integrationsdatenbank ist nicht verfügbar." }, { status: 503 });
    if (!secureStoreReady(runtime.INTEGRATION_ENCRYPTION_KEY)) return Response.json({ error: "Der geschützte Integrationsspeicher ist serverseitig nicht korrekt eingerichtet. Der API-Key wurde nicht geprüft oder gespeichert." }, { status: 503 });
    const now = new Date().toISOString();
    await runtime.DB.prepare(`INSERT OR IGNORE INTO accounting_account_connections
      (company, provider, status, created_by, updated_at) VALUES ('Restaurant', 'sumup', 'not_configured', ?, ?)`)
      .bind(user.id, now).run();
    const staleBefore = new Date(Date.now() - 2 * 60_000).toISOString();
    const lock = await runtime.DB.prepare(`UPDATE accounting_account_connections SET status = 'testing', updated_at = ?
      WHERE company = 'Restaurant' AND provider = 'sumup' AND (status != 'testing' OR updated_at < ?)`)
      .bind(now, staleBefore).run();
    if (!lock.meta.changes) return Response.json({ error: "Ein SumUp-Verbindungstest läuft bereits." }, { status: 409 });
    try {
      const profile = await testSumUpKey(apiKey);
      const encryptedSecret = await encryptAccountSecret(apiKey, runtime.INTEGRATION_ENCRYPTION_KEY, company, provider);
      await db.update(accountingAccountConnections).set({
        status: "connected", accountLabel: profile.accountLabel, externalAccountId: profile.merchantCode,
        scopes: "app_enforced_read_only:profile,transactions.history", encryptedSecret, syncCursor: null,
        retryNotBefore: null, lastError: null, createdBy: user.id, updatedAt: new Date().toISOString(),
      }).where(and(eq(accountingAccountConnections.company, company), eq(accountingAccountConnections.provider, provider)));
      await audit(company, provider, "connect_or_replace", "success", user.id);
      return Response.json({ ok: true, summary: "SumUp ist für Robertino’s verbunden. Es wurden noch keine Transaktionen abgerufen." });
    } catch (error) {
      const retryNotBefore = error instanceof SumUpRateLimitError ? error.retryNotBefore : null;
      const message = error instanceof Error ? error.message : "Die SumUp-Verbindung konnte nicht geprüft werden.";
      await markSumUpFailure(message, retryNotBefore);
      await audit(company, provider, "connect_or_replace", "failed", user.id);
      return Response.json({ error: message, ...(retryNotBefore ? { retryNotBefore } : {}) }, { status: retryNotBefore ? 429 : 502 });
    }
  }

  if (payload.action === "disconnect_sumup") {
    await db.update(accountingAccountConnections).set({ status: "not_configured", accountLabel: null, externalAccountId: null, scopes: null,
      encryptedSecret: null, syncCursor: null, retryNotBefore: null, lastError: null, updatedAt: new Date().toISOString() })
      .where(and(eq(accountingAccountConnections.company, company), eq(accountingAccountConnections.provider, provider)));
    await audit(company, provider, "disconnect", "success", user.id);
    return Response.json({ ok: true, summary: "SumUp wurde getrennt. Bereits gelesene Buchhaltungsdaten und Dokumente bleiben erhalten." });
  }

  if (payload.action === "sync_sumup") {
    if (!existing?.encryptedSecret) return Response.json({ error: "Bitte zuerst den SumUp API-Key sicher hinterlegen." }, { status: 409 });
    if (!runtime.DB) return Response.json({ error: "Die Integrationsdatenbank ist nicht verfügbar." }, { status: 503 });
    const now = new Date().toISOString();
    const staleBefore = new Date(Date.now() - 5 * 60_000).toISOString();
    const lock = await runtime.DB.prepare(`UPDATE accounting_account_connections SET status = 'syncing', updated_at = ?
      WHERE company = 'Restaurant' AND provider = 'sumup' AND encrypted_secret IS NOT NULL
        AND (status != 'syncing' OR updated_at < ?)`)
      .bind(now, staleBefore).run();
    if (!lock.meta.changes) return Response.json({ error: "Ein SumUp-Abgleich läuft bereits." }, { status: 409 });
    try {
      const count = await syncSumUp(existing, runtime, user.id);
      await audit(company, provider, "read_only_sync", "success", user.id);
      return Response.json({ ok: true, count, summary: `${count} SumUp-Transaktionen wurden idempotent und nur lesend abgeglichen.` });
    } catch (error) {
      const retryNotBefore = error instanceof SumUpRateLimitError ? error.retryNotBefore : null;
      const message = error instanceof Error ? error.message : "SumUp konnte nicht abgeglichen werden.";
      await markSumUpFailure(message, retryNotBefore);
      await audit(company, provider, "read_only_sync", "failed", user.id);
      return Response.json({ error: message, ...(retryNotBefore ? { retryNotBefore } : {}) }, { status: retryNotBefore ? 429 : 502 });
    }
  }

  return Response.json({ error: "Unbekannte oder nicht freigegebene Konto-Aktion." }, { status: 400 });
}
