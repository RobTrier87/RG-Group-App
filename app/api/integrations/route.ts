import { env } from "cloudflare:workers";
import { asc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../db/auth";
import { getDb } from "../../../db";
import { accountingImportSettings, integrationConnections, integrationOauthStates, lodgifyBookings } from "../../../db/schema";
import { decryptIntegrationSecret, encryptIntegrationSecret } from "../../../db/integration-crypto";

type RuntimeEnv = typeof env & { INTEGRATION_ENCRYPTION_KEY?: string; DROPBOX_APP_KEY?: string; DROPBOX_APP_SECRET?: string };

const isAdmin = (role: string) => role === "admin";

function publicConnection(record: typeof integrationConnections.$inferSelect | undefined) {
  return record ? { status: record.status, accountLabel: record.accountLabel, lastSyncedAt: record.lastSyncedAt, retryNotBefore: record.retryNotBefore, lastError: record.lastError, configured: Boolean(record.encryptedSecret) } : { status: "not_configured", configured: false };
}

type LodgifyPayload = Record<string, unknown>;
class LodgifyRateLimitError extends Error {
  constructor(message: string, readonly retryNotBefore: string) {
    super(message);
  }
}
class GetMyInvoicesRateLimitError extends Error {
  constructor(message: string, readonly retryNotBefore: string) {
    super(message);
  }
}

function textValue(value: unknown) {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function nestedValue(record: LodgifyPayload, key: string) {
  const value = record[key];
  return value && typeof value === "object" && !Array.isArray(value) ? value as LodgifyPayload : undefined;
}

function firstValue(record: LodgifyPayload, keys: string[]) {
  for (const key of keys) {
    const value = textValue(record[key]);
    if (value) return value;
  }
  return "";
}

function currencyValue(value: unknown) {
  const code = textValue(value).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "EUR";
}

function centsValue(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value * 100);
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s/g, "").replace(/\.(?=\d{3}(?:\D|$))/g, "").replace(",", ".").replace(/[^0-9.-]/g, "");
  const amount = Number(normalized);
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

function bookingItems(payload: unknown): LodgifyPayload[] {
  if (Array.isArray(payload)) return payload.filter((item): item is LodgifyPayload => Boolean(item) && typeof item === "object");
  if (!payload || typeof payload !== "object") return [];
  const record = payload as LodgifyPayload;
  for (const key of ["items", "bookings", "data", "results"]) {
    if (Array.isArray(record[key])) return record[key].filter((item): item is LodgifyPayload => Boolean(item) && typeof item === "object");
  }
  return [];
}

function normalizeLodgifyBooking(source: LodgifyPayload, syncedAt: string) {
  const id = firstValue(source, ["id", "bookingId", "reservationId"]);
  if (!id) return null;
  const property = nestedValue(source, "property") ?? nestedValue(source, "room") ?? nestedValue(source, "accommodation");
  const guest = nestedValue(source, "guest") ?? nestedValue(source, "customer");
  const quote = nestedValue(source, "quote") ?? nestedValue(source, "total");
  const guestName = firstValue(source, ["guestName", "guestFullName", "customerName"]) || (guest ? [firstValue(guest, ["firstName", "name"]), firstValue(guest, ["lastName", "surname"])].filter(Boolean).join(" ") : "");
  const amountValue = source.totalAmount ?? source.total ?? source.amount ?? source.grandTotal ?? quote?.totalAmount ?? quote?.total ?? quote?.amount;
  return {
    id,
    propertyName: firstValue(source, ["propertyName", "propertyTitle", "accommodationName"]) || (property ? firstValue(property, ["name", "title", "propertyName"]) : "") || null,
    guestName: guestName || null,
    checkIn: firstValue(source, ["checkIn", "checkInDate", "arrival", "arrivalDate", "startDate"]) || null,
    checkOut: firstValue(source, ["checkOut", "checkOutDate", "departure", "departureDate", "endDate"]) || null,
    status: firstValue(source, ["status", "bookingStatus", "state"]) || null,
    totalAmountCents: centsValue(amountValue),
    currency: currencyValue(source.currency ?? source.currencyCode ?? quote?.currency ?? quote?.currencyCode),
    updatedAt: firstValue(source, ["updatedAt", "lastModified", "modified", "createdAt"]) || syncedAt,
    syncedAt,
  };
}

async function setLodgifyError(db: ReturnType<typeof getDb>, message: string, status = "error", retryNotBefore: string | null = null) {
  await db.update(integrationConnections).set({ status, retryNotBefore, lastError: message, updatedAt: new Date().toISOString() }).where(eq(integrationConnections.provider, "lodgify"));
}

async function setGetMyInvoicesError(db: ReturnType<typeof getDb>, message: string, status = "error", retryNotBefore: string | null = null) {
  await db.update(integrationConnections).set({ status, retryNotBefore, lastError: message, updatedAt: new Date().toISOString() }).where(eq(integrationConnections.provider, "getmyinvoices"));
}

function retryDate(response: Response, now = new Date()) {
  const raw = response.headers.get("Retry-After")?.trim() ?? "";
  const seconds = Number(raw);
  if (raw && Number.isFinite(seconds) && seconds >= 0) return new Date(now.getTime() + Math.ceil(seconds) * 1000);
  const absolute = Date.parse(raw);
  if (raw && Number.isFinite(absolute) && absolute > now.getTime()) return new Date(absolute);
  return new Date(now.getTime() + 60_000);
}

function getMyInvoicesAccountId(accountLabel: string | null) {
  return accountLabel?.match(/\bG-(\d+(?:-\d+)*)\b/)?.[1] ?? "";
}

function normalizeGetMyInvoicesAccountId(value: unknown) {
  const normalized = textValue(value).replace(/\s+/g, "").replace(/^G-/i, "");
  return /^\d+(?:-\d+)*$/.test(normalized) ? normalized : "";
}

async function getMyInvoicesErrorDetail(response: Response) {
  const payload = await response.json().catch(() => null) as { errors?: Array<{ detail?: unknown }>; detail?: unknown; message?: unknown } | null;
  const candidate = payload?.errors?.find((item) => typeof item.detail === "string")?.detail ?? payload?.detail ?? payload?.message;
  if (typeof candidate !== "string") return "";
  return candidate.replace(/[\r\n\t]+/g, " ").replace(/[A-Za-z0-9+/=_-]{24,}/g, "[geschützt]").trim().slice(0, 240);
}

async function syncLodgifyBookings(db: ReturnType<typeof getDb>, connection: typeof integrationConnections.$inferSelect, runtime: RuntimeEnv) {
  let apiKey = "";
  try {
    apiKey = await decryptIntegrationSecret(connection.encryptedSecret ?? "", runtime.INTEGRATION_ENCRYPTION_KEY);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Die gespeicherte Lodgify-Verbindung konnte nicht gelesen werden.";
    await setLodgifyError(db, message);
    throw new Error(message);
  }

  const endpoint = new URL("https://api.lodgify.com/v2/reservations/bookings");
  endpoint.searchParams.set("size", "50");
  let response: Response;
  try {
    // Exactly one read request. In particular, a 429 is never retried inside
    // the same action; the provider's Retry-After boundary is persisted below.
    response = await fetch(endpoint, { method: "GET", headers: { "X-ApiKey": apiKey, Accept: "application/json", "Accept-Language": "de" } });
    if (response.status === 429) {
      const retryNotBefore = retryDate(response).toISOString();
      const message = `Lodgify begrenzt die Abfragen. Ein neuer lesender Abgleich ist erst ab ${new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Berlin" }).format(new Date(retryNotBefore))} möglich.`;
      await setLodgifyError(db, message, "rate_limited", retryNotBefore);
      throw new LodgifyRateLimitError(message, retryNotBefore);
    }
  } catch (error) {
    if (error instanceof LodgifyRateLimitError) throw error;
    const message = "Lodgify ist gerade nicht erreichbar. Bitte den Abgleich gleich erneut starten.";
    await setLodgifyError(db, message);
    throw new Error(message);
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = response.status === 401 || response.status === 403
      ? "Lodgify akzeptiert den gespeicherten Schlüssel nicht. Bitte ihn in Lodgify prüfen und einmal neu speichern."
      : `Lodgify konnte gerade nicht gelesen werden (HTTP ${response.status}).`;
    await setLodgifyError(db, message);
    throw new Error(message);
  }

  const syncedAt = new Date().toISOString();
  const bookings = bookingItems(payload).map((item) => normalizeLodgifyBooking(item, syncedAt)).filter((item): item is NonNullable<typeof item> => Boolean(item));
  for (const booking of bookings) {
    await db.insert(lodgifyBookings).values(booking).onConflictDoUpdate({ target: lodgifyBookings.id, set: {
      propertyName: booking.propertyName,
      guestName: booking.guestName,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      status: booking.status,
      totalAmountCents: booking.totalAmountCents,
      currency: booking.currency,
      updatedAt: booking.updatedAt,
      syncedAt: booking.syncedAt,
    } });
  }
  await db.update(integrationConnections).set({ status: "connected", lastSyncedAt: syncedAt, retryNotBefore: null, lastError: null, updatedAt: syncedAt }).where(eq(integrationConnections.provider, "lodgify"));
  return bookings.length;
}

async function testGetMyInvoicesConnection(db: ReturnType<typeof getDb>, connection: typeof integrationConnections.$inferSelect, runtime: RuntimeEnv) {
  const accountId = getMyInvoicesAccountId(connection.accountLabel);
  if (!accountId) {
    const message = "Bitte zuerst die GetMyInvoices-Kontonummer speichern. Sie steht oben rechts im GetMyInvoices-Konto.";
    await setGetMyInvoicesError(db, message);
    throw new Error(message);
  }
  let apiKey = "";
  try {
    apiKey = await decryptIntegrationSecret(connection.encryptedSecret ?? "", runtime.INTEGRATION_ENCRYPTION_KEY);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Die gespeicherte GetMyInvoices-Verbindung konnte nicht gelesen werden.";
    await setGetMyInvoicesError(db, message);
    throw new Error(message);
  }

  let response: Response;
  try {
    // This is the only external call in the connection test. No company,
    // document or attachment endpoint is touched before a later source choice.
    response = await fetch("https://api.getmyinvoices.com/accounts/v3/apiStatus", {
      method: "GET",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": `RG-Group-Buchhaltung/1.0 G-${accountId}`,
        "X-API-KEY": apiKey,
      },
    });
    if (response.status === 429) {
      const retryNotBefore = retryDate(response).toISOString();
      const message = `GetMyInvoices begrenzt die Abfragen. Ein neuer Verbindungstest ist erst ab ${new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Berlin" }).format(new Date(retryNotBefore))} möglich.`;
      await setGetMyInvoicesError(db, message, "rate_limited", retryNotBefore);
      throw new GetMyInvoicesRateLimitError(message, retryNotBefore);
    }
  } catch (error) {
    if (error instanceof GetMyInvoicesRateLimitError) throw error;
    const message = "GetMyInvoices ist gerade nicht erreichbar. Es wurden keine Dokumente abgerufen.";
    await setGetMyInvoicesError(db, message);
    throw new Error(message);
  }

  if (!response.ok) {
    const providerDetail = await getMyInvoicesErrorDetail(response);
    const message = response.status === 401 || response.status === 403
      ? "GetMyInvoices akzeptiert den gespeicherten API-Schlüssel nicht. Bitte den Schlüssel im GetMyInvoices-Konto prüfen und neu speichern."
      : providerDetail
        ? `GetMyInvoices meldet (HTTP ${response.status}): ${providerDetail}`
        : `Die GetMyInvoices-Verbindung konnte nicht geprüft werden (HTTP ${response.status}).`;
    await setGetMyInvoicesError(db, message);
    throw new Error(message);
  }
  const now = new Date().toISOString();
  await db.update(integrationConnections).set({ status: "connected", lastSyncedAt: now, retryNotBefore: null, lastError: null, updatedAt: now }).where(eq(integrationConnections.provider, "getmyinvoices"));
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (!isAdmin(user.role)) return Response.json({ error: "Nur Chef sieht die Verbindungen." }, { status: 403 });
  const db = getDb();
  const runtime = env as RuntimeEnv;
  const [records, bookings, importSettings] = await Promise.all([
    db.select().from(integrationConnections),
    db.select().from(lodgifyBookings).orderBy(asc(lodgifyBookings.checkIn)).limit(200),
    db.select().from(accountingImportSettings).where(eq(accountingImportSettings.id, 1)).limit(1),
  ]);
  return Response.json({
    dropbox: publicConnection(records.find((record) => record.provider === "dropbox")),
    getMyInvoices: publicConnection(records.find((record) => record.provider === "getmyinvoices")),
    lodgify: publicConnection(records.find((record) => record.provider === "lodgify")),
    accountingImportSource: importSettings[0]?.activeProvider ?? "undecided",
    lodgifyBookings: bookings,
  });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (!isAdmin(user.role)) return Response.json({ error: "Nur Chef kann Verbindungen einrichten." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as { action?: string; apiKey?: string; accountId?: string; provider?: string };
  const runtime = env as RuntimeEnv;
  const db = getDb();

  if (payload.action === "choose_accounting_source") {
    const provider = payload.provider === "dropbox" || payload.provider === "getmyinvoices" ? payload.provider : "";
    if (!provider) return Response.json({ error: "Bitte Dropbox oder GetMyInvoices als Quelle auswählen." }, { status: 400 });
    const [current] = await db.select().from(accountingImportSettings).where(eq(accountingImportSettings.id, 1)).limit(1);
    if (current && current.activeProvider !== "undecided" && current.activeProvider !== provider) {
      return Response.json({ error: "Die Buchhaltungsquelle wurde bereits festgelegt. Ein Wechsel braucht zuerst eine kontrollierte Dublettenprüfung." }, { status: 409 });
    }
    const now = new Date().toISOString();
    await db.insert(accountingImportSettings).values({ id: 1, activeProvider: provider, decidedBy: user.id, decidedAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: accountingImportSettings.id, set: { activeProvider: provider, decidedBy: user.id, decidedAt: now, updatedAt: now } });
    return Response.json({ ok: true, provider, summary: provider === "dropbox" ? "Dropbox ist als alleinige Buchhaltungsquelle vorgemerkt." : "GetMyInvoices ist als alleinige Buchhaltungsquelle vorgemerkt." });
  }

  if (payload.action === "save_lodgify_key") {
    const apiKey = payload.apiKey?.trim() ?? "";
    if (apiKey.length < 12) return Response.json({ error: "Der Lodgify-Schlüssel ist zu kurz." }, { status: 400 });
    let encryptedSecret: string;
    try { encryptedSecret = await encryptIntegrationSecret(apiKey, runtime.INTEGRATION_ENCRYPTION_KEY); }
    catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Der geschützte Integrationsspeicher ist noch nicht eingerichtet." }, { status: 503 }); }
    const now = new Date().toISOString();
    await db.insert(integrationConnections).values({ provider: "lodgify", status: "ready_to_sync", accountLabel: "City Apartments Trier GmbH", scopes: "reservations.read,checkouts.read", encryptedSecret, createdBy: user.id, updatedAt: now })
      .onConflictDoUpdate({ target: integrationConnections.provider, set: { status: "ready_to_sync", accountLabel: "City Apartments Trier GmbH", scopes: "reservations.read,checkouts.read", encryptedSecret, retryNotBefore: null, lastError: null, updatedAt: now } });
    return Response.json({ ok: true, summary: "Lodgify ist sicher vorbereitet. Beim ersten Abgleich werden nur Buchungen und Check-outs gelesen." });
  }

  if (payload.action === "save_getmyinvoices_key") {
    const apiKey = payload.apiKey?.trim() ?? "";
    const accountId = normalizeGetMyInvoicesAccountId(payload.accountId);
    if (!accountId) return Response.json({ error: "Bitte die vollständige GetMyInvoices-Kontonummer hinter „G-“ eingeben – einschließlich eines vorhandenen Bindestrichs." }, { status: 400 });
    const [existing] = await db.select().from(integrationConnections).where(eq(integrationConnections.provider, "getmyinvoices")).limit(1);
    if (!existing?.encryptedSecret && apiKey.length < 12) return Response.json({ error: "Der GetMyInvoices-API-Schlüssel ist zu kurz." }, { status: 400 });
    let encryptedSecret = existing?.encryptedSecret ?? "";
    if (apiKey) {
      if (apiKey.length < 12) return Response.json({ error: "Der GetMyInvoices-API-Schlüssel ist zu kurz." }, { status: 400 });
      try { encryptedSecret = await encryptIntegrationSecret(apiKey, runtime.INTEGRATION_ENCRYPTION_KEY); }
      catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Der geschützte Integrationsspeicher ist noch nicht eingerichtet." }, { status: 503 }); }
    }
    const now = new Date().toISOString();
    await db.insert(integrationConnections).values({
      provider: "getmyinvoices",
      status: "ready_to_test",
      accountLabel: `GetMyInvoices · G-${accountId}`,
      scopes: "app_enforced_read_only:apiStatus,companies,documents,attachments",
      encryptedSecret,
      createdBy: user.id,
      updatedAt: now,
    }).onConflictDoUpdate({ target: integrationConnections.provider, set: {
      status: "ready_to_test",
      accountLabel: `GetMyInvoices · G-${accountId}`,
      scopes: "app_enforced_read_only:apiStatus,companies,documents,attachments",
      encryptedSecret,
      retryNotBefore: null,
      lastError: null,
      updatedAt: now,
    } });
    return Response.json({ ok: true, summary: "GetMyInvoices-Zugang ist sicher gespeichert. Es wurden noch keine Dokumente abgerufen." });
  }

  if (payload.action === "reset_getmyinvoices") {
    const [sourceChoice] = await db.select().from(accountingImportSettings).where(eq(accountingImportSettings.id, 1)).limit(1);
    if (sourceChoice?.activeProvider === "getmyinvoices") {
      return Response.json({ error: "GetMyInvoices ist als führende Buchhaltungsquelle festgelegt. Vor einem Reset ist zuerst eine kontrollierte Quellen- und Dublettenprüfung erforderlich." }, { status: 409 });
    }
    const now = new Date().toISOString();
    await db.update(integrationConnections).set({
      status: "not_configured",
      accountLabel: null,
      scopes: null,
      encryptedSecret: null,
      lastSyncedAt: null,
      retryNotBefore: null,
      lastError: null,
      updatedAt: now,
    }).where(eq(integrationConnections.provider, "getmyinvoices"));
    return Response.json({ ok: true, summary: "GetMyInvoices wurde zurückgesetzt. Es wurden keine Dokumente, Belege oder Dropbox-Daten verändert." });
  }

  if (payload.action === "test_getmyinvoices") {
    const [connection] = await db.select().from(integrationConnections).where(eq(integrationConnections.provider, "getmyinvoices")).limit(1);
    if (!connection?.encryptedSecret) return Response.json({ error: "Bitte zuerst den GetMyInvoices-API-Schlüssel sicher speichern." }, { status: 409 });
    if (!getMyInvoicesAccountId(connection.accountLabel)) return Response.json({ error: "Bitte zuerst die GetMyInvoices-Kontonummer speichern. Sie steht oben rechts im GetMyInvoices-Konto." }, { status: 409 });
    if (connection.retryNotBefore && new Date(connection.retryNotBefore).getTime() > Date.now()) {
      return Response.json({ error: connection.lastError ?? "GetMyInvoices ist noch vorübergehend gesperrt.", retryNotBefore: connection.retryNotBefore }, { status: 429 });
    }
    const d1 = runtime.DB;
    if (!d1) return Response.json({ error: "Die Integrationsdatenbank ist nicht verfügbar." }, { status: 503 });
    const lockTime = new Date().toISOString();
    const staleBefore = new Date(Date.now() - 2 * 60_000).toISOString();
    const lock = await d1.prepare(`UPDATE integration_connections
      SET status = 'testing', updated_at = ?
      WHERE provider = 'getmyinvoices' AND (status != 'testing' OR updated_at < ?)`)
      .bind(lockTime, staleBefore).run();
    if (!lock.meta.changes) return Response.json({ error: "Ein GetMyInvoices-Verbindungstest läuft bereits. Es wird kein zweiter Aufruf gestartet." }, { status: 409 });
    try {
      await testGetMyInvoicesConnection(db, connection, runtime);
      return Response.json({ ok: true, summary: "GetMyInvoices-Verbindung bestätigt. Dokumente oder Dateien wurden nicht abgerufen." });
    } catch (error) {
      if (error instanceof GetMyInvoicesRateLimitError) return Response.json({ error: error.message, retryNotBefore: error.retryNotBefore }, { status: 429 });
      return Response.json({ error: error instanceof Error ? error.message : "GetMyInvoices konnte nicht geprüft werden." }, { status: 502 });
    }
  }

  if (payload.action === "sync_lodgify") {
    const [connection] = await db.select().from(integrationConnections).where(eq(integrationConnections.provider, "lodgify")).limit(1);
    if (!connection?.encryptedSecret) return Response.json({ error: "Bitte zuerst den Lodgify-API-Schlüssel sicher speichern." }, { status: 409 });
    if (connection.retryNotBefore && new Date(connection.retryNotBefore).getTime() > Date.now()) {
      return Response.json({ error: connection.lastError ?? "Lodgify ist noch vorübergehend gesperrt.", retryNotBefore: connection.retryNotBefore }, { status: 429 });
    }
    const d1 = runtime.DB;
    if (!d1) return Response.json({ error: "Die Integrationsdatenbank ist nicht verfügbar." }, { status: 503 });
    const lockTime = new Date().toISOString();
    const staleBefore = new Date(Date.now() - 2 * 60_000).toISOString();
    const lock = await d1.prepare(`UPDATE integration_connections
      SET status = 'syncing', updated_at = ?
      WHERE provider = 'lodgify' AND (status != 'syncing' OR updated_at < ?)`)
      .bind(lockTime, staleBefore).run();
    if (!lock.meta.changes) return Response.json({ error: "Ein Lodgify-Abgleich läuft bereits. Es wird kein zweiter Aufruf gestartet." }, { status: 409 });
    try {
      const count = await syncLodgifyBookings(db, connection, runtime);
      return Response.json({ ok: true, count, summary: `${count} Lodgify-Buchung${count === 1 ? "" : "en"} wurden nur lesend abgeglichen.` });
    } catch (error) {
      if (error instanceof LodgifyRateLimitError) return Response.json({ error: error.message, retryNotBefore: error.retryNotBefore }, { status: 429 });
      return Response.json({ error: error instanceof Error ? error.message : "Lodgify konnte nicht abgeglichen werden." }, { status: 502 });
    }
  }

  if (payload.action === "start_dropbox") {
    if (!runtime.DROPBOX_APP_KEY || !runtime.DROPBOX_APP_SECRET) return Response.json({ error: "Die Dropbox-Anmeldung wird noch serverseitig eingerichtet. Es fehlen noch die sicheren Dropbox-App-Zugangsdaten." }, { status: 503 });
    const state = crypto.randomUUID().replaceAll("-", "");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
    await db.insert(integrationOauthStates).values({ provider: "dropbox", state, userId: user.id, expiresAt, createdAt: now.toISOString() });
    const redirectUri = new URL("/api/integrations/dropbox/callback", request.url).toString();
    const authorizeUrl = new URL("https://www.dropbox.com/oauth2/authorize");
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", runtime.DROPBOX_APP_KEY);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("token_access_type", "offline");
    authorizeUrl.searchParams.set("scope", "files.metadata.read files.content.read");
    authorizeUrl.searchParams.set("state", state);
    return Response.json({ authorizeUrl: authorizeUrl.toString(), sourceFolder: "Roh im Pott", importMode: "manual_review" });
  }

  return Response.json({ error: "Unbekannte Integrations-Aktion." }, { status: 400 });
}
