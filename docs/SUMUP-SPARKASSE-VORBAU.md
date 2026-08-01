# SumUp- und Sparkassen-Vorbau

Stand der Primärquellenprüfung: 1. August 2026.

## Entscheidung

- **Robertino’s:** SumUp ist ein einzelnes, vom Unternehmen kontrolliertes
  Händlerkonto. SumUp beschreibt API-Keys als statische Zugangsdaten für eine
  direkte Server-zu-Server-Integration, wenn das Händlerkonto selbst
  kontrolliert wird. Deshalb verwendet dieser Vorbau genau einen serverseitig
  verschlüsselt gespeicherten SumUp API-Key für `Restaurant`.
- **City Apartments Trier GmbH:** Hier gibt es kein SumUp-Konto. Der Vorbau
  nimmt ausdrücklich weder Sparkassen-Online-Banking-Name noch PIN oder TAN
  entgegen. Ein echter Kontozugriff bleibt gesperrt, bis ein zugelassener
  Kontoinformationsdienst und dessen Zustimmungs-/SCA-Strecke ausgewählt und
  gesondert freigegeben wurden.
- **Spätere Mehrmandantenlösung:** SumUp empfiehlt OAuth 2.0 für SaaS-,
  Marketplace- und Multi-Merchant-Integrationen. Sollte die App später fremde
  Händler anbinden, muss der API-Key-Weg durch den dokumentierten
  Authorization-Code-Flow mit exakter Redirect URI und geprüftem `state`
  ersetzt werden. Die aktuelle SumUp-Seite dokumentiert `state`, aber keine
  PKCE-Parameter; PKCE wird daher hier nicht erfunden.

## Offizielle Quellen

- SumUp, Auswahl API-Key/OAuth: <https://developer.sumup.com/tools/authorization>
- SumUp, API-Keys und Schutzanforderungen: <https://developer.sumup.com/tools/authorization/api-keys>
- SumUp, OAuth 2.0 und `state`: <https://developer.sumup.com/tools/authorization/oauth>
- SumUp API-Referenz: <https://developer.sumup.com/api>
- SumUp Transaktionshistorie und `changes_since`: <https://developer.sumup.com/api/transactions>
- Sparkasse, PSD2/XS2A, Zustimmung und zugelassene Drittdienste:
  <https://www.sparkasse.de/pk/ratgeber/finanzplanung/banking-tipps/psd-2.html>
- Berlin Group, NextGenPSD2/XS2A:
  <https://www.berlin-group.org/psd2-access-to-bank-accounts>

## Implementierte Sicherheitsgrenzen

1. Vor dem eigentlichen Arbeitsbereich erscheinen nur die zwei
   Unternehmensschaltflächen. Ohne Auswahl läuft kein Datenabruf.
2. `company` ist in UI, API und Datenbank Pflicht. Es gibt keinen Cross-Company-
   Fallback. Die Datenbank erlaubt nur `Restaurant + sumup` oder
   `Apartments + sparkasse_open_banking`.
3. Der SumUp-Key wird im Admin-Passwortdialog eingegeben, vor dem Request aus
   dem React-State gelöscht und nie in URL, Local Storage, Logs, Audit oder
   API-Antwort geschrieben. Er kann nicht zurückgelesen werden.
4. Vor Speicherung prüft der Server den Key mit einem lesenden
   `GET https://api.sumup.com/v0.1/me`. Erst ein erfolgreiches Händlerprofil
   wird gespeichert.
5. AES-256-GCM verwendet einen zufälligen 96-Bit-IV und Additional
   Authenticated Data aus Version, Firma und Anbieter. Ohne exakt 32
   base64-kodierte Master-Secret-Bytes schlägt die Operation geschlossen fehl,
   bevor SumUp kontaktiert wird.
6. Mutationen verlangen Admin-Sitzung, passenden `Origin` und den
   `X-RG-CSRF: same-origin`-Marker. Gleichzeitige Tests/Syncs werden per
   Datenbank-Lock begrenzt; `429 Retry-After` wird persistiert.
7. Der SumUp-Code enthält nur GET-Aufrufe. Es gibt keine Checkout-, Payment-,
   Refund- oder sonstige Schreibroute.
8. Der Transaktionssync folgt nur validierten `api.sumup.com`-Folgeseiten, ist
   auf 20 Seiten begrenzt und durch den vorhandenen eindeutigen Index auf
   `(source_import_id, external_transaction_id)` idempotent. Die API-Quelle ist
   eine firmengebundene logische Quelle ohne erfundene Datei.
9. Kontoauszüge und Kreditkartenabrechnungen bleiben für beide Unternehmen
   unabhängig von jeder API-Verbindung verfügbar.

## Vor einer echten Verbindung erforderlich

- Migration `0030_sumup_account_connection.sql` anwenden.
- `INTEGRATION_ENCRYPTION_KEY` als exakt 32 zufällige Bytes, base64-kodiert,
  im geschützten Hosting-Secret-Store konfigurieren. Niemals committen oder in
  den Chat kopieren.
- Den geheimen Key später ausschließlich im Robertino’s-Admin-Dialog
  einsetzen. Dieser Vorbau führt selbst weder Verbindungstest noch Sync aus.
- Für City Apartments einen zugelassenen AISP/Open-Banking-Anbieter auswählen,
  Vertrags-, Datenschutz- und Consent-Grenzen prüfen und die Redirect-/SCA-
  Konfiguration gesondert freigeben. Bis dahin bleiben nur manuelle Uploads.
