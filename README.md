# vinext-starter

A clean full-stack starter running on
[vinext](https://github.com/cloudflare/vinext), with optional Cloudflare D1 and
Drizzle support.

## Prerequisites

- Node.js `>=22.13.0`

## Quick Start

```bash
npm install
npm run dev
npm run build
```

This starter does not use `wrangler.jsonc`.

## Included Shape

- edit site code under `app/`
- `.openai/hosting.json` declares optional Sites D1 and R2 bindings
- `vite.config.ts` simulates declared bindings for local development
- `db/schema.ts` starts intentionally empty
- `examples/d1/` contains an optional D1 example surface
- `drizzle.config.ts` supports local migration generation when needed

## Workspace Auth Headers

OpenAI workspace sites can read the current user's email from
`oai-authenticated-user-email`.

SIWC-authenticated workspace sites may also receive
`oai-authenticated-user-full-name` when the user's SIWC profile has a non-empty
`name` claim. The full-name value is percent-encoded UTF-8 and is accompanied by
`oai-authenticated-user-full-name-encoding: percent-encoded-utf-8`.

Treat the full name as optional and fall back to email when it is absent:

```tsx
import { headers } from "next/headers";

export default async function Home() {
  const requestHeaders = await headers();
  const email = requestHeaders.get("oai-authenticated-user-email");
  const encodedFullName = requestHeaders.get("oai-authenticated-user-full-name");
  const fullName =
    encodedFullName &&
    requestHeaders.get("oai-authenticated-user-full-name-encoding") ===
      "percent-encoded-utf-8"
      ? decodeURIComponent(encodedFullName)
      : null;

  const displayName = fullName ?? email;
  // ...
}
```

## Optional Dispatch-Owned ChatGPT Sign-In

Import the ready-to-use helpers from `app/chatgpt-auth.ts` when the site needs
optional or required ChatGPT sign-in:

- Use `getChatGPTUser()` for optional signed-in UI.
- Use `requireChatGPTUser(returnTo)` for server-rendered pages that should send
  anonymous visitors through Sign in with ChatGPT.
- Use `chatGPTSignInPath(returnTo)` and `chatGPTSignOutPath(returnTo)` for
  browser links or actions.
- Pass a same-origin relative `returnTo` path for the destination after sign-in
  or sign-out. The helper validates and safely encodes it.
- Mark protected pages with `export const dynamic = "force-dynamic"` because
  they depend on per-request identity headers.

Dispatch owns `/signin-with-chatgpt`, `/signout-with-chatgpt`, `/callback`, the
OAuth cookies, and identity header injection. Do not implement app routes for
those reserved paths. Routes that do not import and call the helper remain
anonymous-compatible.

SIWC establishes identity only; it does not prove workspace membership. Use the
Sites hosting platform's access policy controls for workspace-wide restrictions,
or enforce explicit server-side membership or allowlist checks.

Use SIWC for account pages, user-specific dashboards, saved records, and write
actions tied to the current ChatGPT user. Leave public content anonymous.

## Useful Commands

- `npm run dev`: start local development
- `npm run build`: verify the vinext build output
- `npm test`: build the starter and verify its rendered loading skeleton
- `npm run db:generate`: generate Drizzle migrations after schema changes

## Sichere Dropbox-Verbindung · RG Group Buchhaltung

Die App verwendet genau eine lesende Dropbox-Verbindung zum gemeinsamen
Rohordner `Roh im Pott`. Sie startet weder beim App-Aufruf noch beim Speichern
der Serverkonfiguration einen Dateiimport. Nach erfolgreicher OAuth-Verbindung
ist der Import nur über einen separaten, bewussten Admin-Klick möglich.

In der Dropbox App Console werden aus **Settings** übernommen:

- **App key** → Servervariable `DROPBOX_APP_KEY`
- **App secret** → Server-Secret `DROPBOX_APP_SECRET`
- **Redirect URI** → die öffentliche RG-Group-URL plus
  `/api/integrations/dropbox/callback`

Für die aktuell verwendete Worker-Adresse lautet die Redirect URI:

```text
https://site-creator-vinext-starter.buchhaltung-rgiloy.workers.dev/api/integrations/dropbox/callback
```

Die URI muss in Dropbox unter **OAuth 2 > Redirect URIs** exakt so eingetragen
werden. Bei einer späteren neuen Produktionsadresse muss dieselbe Callback-URI
mit der neuen Origin zusätzlich eingetragen werden.

Zusätzlich benötigt der Server `INTEGRATION_ENCRYPTION_KEY`: genau 32
Zufallsbytes, Base64-kodiert. Damit wird das spätere Dropbox-Refresh-Token per
AES-256-GCM verschlüsselt, bevor es in D1 gespeichert wird. Dieser Schlüssel und
das Dropbox App secret dürfen niemals in Quellcode, Git, Logs oder Chat stehen.

Gehostete Werte werden in den Runtime-Secrets des bestehenden Sites-/Worker-
Projekts unter exakt diesen drei Namen hinterlegt. Für lokale Entwicklung dient
`.dev.vars.example` nur als Namensvorlage; echte Werte gehören ausschließlich
in die ignorierte Datei `.dev.vars`.

Nach der Serverkonfiguration ist genau eine bewusste Nutzeraktion nötig:
Als Administrator in der RG-Group-App
**Buchhaltung > Monatliche Einnahmen & Ausgaben > Dropbox-Verbindung
vorbereiten** öffnen, **Dropbox-Anmeldung bewusst starten** wählen, sich mit dem
Dropbox-Geschäftskonto anmelden, das `Roh im Pott` sehen darf, und den bereits
konfigurierten Lesezugriff bestätigen. Auch danach bleibt die Dateiübernahme
unter vollständiger Admin-Kontrolle: Erst der Button **Rohordner jetzt
kontrolliert einlesen** legt neue Dateien als Vorschau ab. OCR-Werte und
Firmenzuordnung müssen vor der einmaligen Übernahme in Belege geprüft werden.

Die Dropbox-App muss Zugriff auf den Ort haben, an dem der bereits vorhandene
Ordner `Roh im Pott` liegt. Bei **App folder** kann sie ausschließlich ihren
eigenen App-Unterordner lesen. Liegt `Roh im Pott` außerhalb davon, ist in der
Dropbox App Console eine App mit **Full Dropbox** erforderlich; alternativ muss
der Rohordner bewusst in den App-Unterordner gelegt werden.

## Kassenberichte und Kontoverlauf

Kassenabschlüsse, SumUp-Umsatzberichte und SumUp-Kontobewegungen sind drei
getrennte Buchhaltungsquellen. Nur geprüfte Kassenabschlüsse werden als
Restaurant-Einnahmen in `pos_daily_closures` summiert. Der SumUp-Umsatzbericht
dient als eigener Kontrollnachweis; er wird nicht noch einmal zu den Einnahmen
addiert. Kontobewegungen werden einzeln in
`accounting_account_transactions` gespeichert und bleiben bis zum vollständigen
Belegupload im Status `waiting_for_complete_receipts`.

Für lokal bereitgestellte Quellen erzeugt
`scripts/summarize_robertinos_july.py` zuerst ein prüfbares JSON-Manifest. Erst
`scripts/render_robertinos_july_import_sql.py` erzeugt daraus ein idempotentes
SQL-Artefakt. Dieses enthält Hash-Dubletten-Schutz und legt ausdrücklich keine
Beleg-Konto-Zuordnungen an. Migration, R2-Dateiablage und D1-Import werden erst
nach separater Freigabe ausgeführt. Eine spätere Dropbox-Automatisierung muss
dieselbe Trennung, Hash-Prüfung und Admin-Prüfgrenze verwenden.

## Alternative Dokumentquelle · GetMyInvoices

GetMyInvoices ist als zweite, standardmäßig inaktive Quelle vorbereitet. Die
Accounts API v3 verwendet einen API-Schlüssel im Header `X-API-KEY`; es gibt für
diesen Weg keine OAuth-Weiterleitung. Der Schlüssel wird in der App wie der
Lodgify-Schlüssel mit `INTEGRATION_ENCRYPTION_KEY` per AES-256-GCM verschlüsselt
in D1 gespeichert und niemals an den Browser zurückgegeben.

GetMyInvoices verlangt bei authentifizierten Aufrufen außerdem einen
`User-Agent` mit der Kontonummer im Format `G-{account-id}`. Die numerische
Kontonummer steht oben rechts im GetMyInvoices-Konto, ist kein Geheimnis und
wird gemeinsam mit dem verschlüsselten Schlüssel als Verbindungsmetadatum
gespeichert.

Der Verbindungstest ruft genau einmal ausschließlich
`https://api.getmyinvoices.com/accounts/v3/apiStatus` auf. Firmen,
Dokumentmetadaten und Anhänge werden erst nach einer späteren ausdrücklichen
Entscheidung für GetMyInvoices gelesen. Die App implementiert dafür nur
Leseaufrufe, auch wenn der vom Anbieter erzeugte API-Schlüssel technisch weitere
Rechte besitzen kann. Der Schlüssel darf deshalb nur im geschützten Admin-Feld
der App, niemals im Chat, in Quellcode oder Logs eingegeben werden.

Dropbox und GetMyInvoices werden nicht gleichzeitig als führende Importquelle
aktiviert. Ein SHA-256-Fingerabdruck schützt providerübergreifend davor, dass
ein aus GetMyInvoices nach Dropbox exportierter Beleg zweimal in die
Prüfstrecke gelangt. Unabhängig von der späteren Quellenwahl bleiben
Firmenzuordnung, OCR-Werte und Zahlungsart bis zur Admin-Bestätigung korrigierbar.

Spätere Nutzeraktion: Im GetMyInvoices-Konto unter **API access** einen
Accounts-API-Schlüssel erzeugen, die Kontonummer oben rechts ablesen und beides ausschließlich unter **Buchhaltung >
Monatliche Einnahmen & Ausgaben > GetMyInvoices öffnen** in das Passwortfeld
einfügen. **Schlüssel sicher speichern** führt noch keinen externen Aufruf aus;
erst **Nur Verbindung prüfen** testet den API-Status ohne Dokumentabruf.

## Learn More

- [vinext Documentation](https://github.com/cloudflare/vinext)
- [Drizzle D1 Guide](https://orm.drizzle.team/docs/get-started/d1-new)
