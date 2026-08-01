# RG Group App – Arbeitsregeln

## Projekt und Ziel

Dieser Ordner ist die kanonische Quelle der RG Group App. Ältere Codex-Arbeitskopien dienen nur als historische Rückfallpunkte und dürfen nicht als Deployment-Quelle verwendet werden.

Die Anwendung verarbeitet sensible Mitarbeiter-, Buchhaltungs-, Beleg-, Zahlungs- und Unternehmensdaten. Sicherheit, Mandantentrennung, Nachvollziehbarkeit und kontrollierte Freigaben haben Vorrang vor Geschwindigkeit.

## Technischer Standard

- Paketmanager: `pnpm`; `pnpm-lock.yaml` ist die einzige Lockdatei.
- Laufzeit: Node.js 22.13 oder neuer.
- Lokale Entwicklung: `pnpm run dev`.
- Vollständige Prüfung: `pnpm run check`.
- Einzelprüfungen: `pnpm run lint`, `pnpm run typecheck`, `pnpm run test`.
- Datenbankschema: Drizzle-Migrationen unter `drizzle/`.
- Hosting: bestehendes Sites-/Cloudflare-Projekt aus `.openai/hosting.json` mit D1-Binding `DB` und R2-Binding `RECEIPTS`.

## Unverhandelbare Sicherheitsregeln

- Niemals Secrets, Tokens, Sitzungswerte, API-Schlüssel oder echte personenbezogene Daten in Git, Logs, Chat, Tests oder Screenshots aufnehmen.
- Lokale Geheimnisse gehören ausschließlich in `.dev.vars`; gehostete Werte ausschließlich in Runtime-Secrets.
- Keine produktive Datenbankmigration, kein Datenimport, kein Löschen, keine irreversible Zuordnung und kein Produktionsdeployment ohne ausdrückliche Freigabe für genau diese Aktion.
- API-Schlüssel und OAuth-Tokens nur serverseitig verarbeiten und mit `INTEGRATION_ENCRYPTION_KEY` verschlüsselt speichern.
- Jede Route mit Buchhaltungs-, Beleg-, Zahlungs- oder Benutzerinformationen muss Authentifizierung, Rolle und Unternehmenszuordnung serverseitig prüfen.
- Niemals allein auf ausgeblendete UI-Elemente als Zugriffsschutz vertrauen.
- Änderungen an Rollen, Zuordnungen, Importen und Zahlungsabgleichen müssen nachvollziehbar protokolliert werden.
- Dropbox und GetMyInvoices dürfen nicht gleichzeitig als führende Belegquelle aktiv sein.
- Automatische Treffer dürfen nur innerhalb der bestehenden Sicherheits- und Prüfgrenzen endgültig zugeordnet werden; unsichere Treffer bleiben Vorschläge.
- Sperrbildschirm-Benachrichtigungen dürfen keine vertraulichen Buchhaltungsdaten enthalten.

## Datenbank und Migrationen

- Bestehende Migrationen niemals nachträglich umschreiben.
- Neue Schemaänderungen als neue, fortlaufend nummerierte Migration anlegen.
- Migrationen idempotent und mit bestehenden Produktionsdaten kompatibel gestalten.
- Vor einer Migration Schema, betroffene Tabellen, Rückfallweg und erwartete Datenwirkung dokumentieren.
- Test- und Seed-Skripte dürfen nie ungefragt gegen die Produktionsdatenbank laufen.

## Integrationen

- Externe Systeme standardmäßig lesend und mit minimalen Berechtigungen anbinden.
- Import, Verbindungstest und dauerhafte Übernahme sind getrennte, bewusst bestätigte Aktionen.
- Providerübergreifende Dubletten über stabile Fingerabdrücke verhindern.
- SumUp-Umsätze, SumUp-Auszahlungen, Bankbewegungen und Kassenabschlüsse fachlich getrennt behandeln; keine Doppelzählung.
- Originalquelle, Importzeitpunkt, Unternehmen und Bearbeitungsstatus dauerhaft nachvollziehbar halten.

## Änderungen und Prüfung

- Quellcode bearbeiten; niemals generierte Dateien in `dist/`, `.next/`, `.vinext/` oder `.wrangler/` manuell ändern.
- Vor Abschluss mindestens `pnpm run check` ausführen.
- Bei UI- oder Uploadänderungen zusätzlich den betroffenen Ablauf im Browser prüfen.
- Bei Sicherheits-, Rollen-, Import-, Beleg- oder Zahlungsänderungen passende Regressionstests hinzufügen.
- Kleine, thematisch geschlossene Commits verwenden. Keine echten Geschäftsdaten in Fixtures aufnehmen.

## Veröffentlichung

- Änderungen über Branch und Pull Request veröffentlichen; der Hauptbranch bleibt stabil.
- CI muss Lint, TypeScript, Build und Tests bestehen.
- Ein Produktionsdeployment darf nur aus einem geprüften Commit erfolgen.
- Runtime-Secrets und produktive Ressourcen werden nicht in Repository-Dateien gespeichert.
