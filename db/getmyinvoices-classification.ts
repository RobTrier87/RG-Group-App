export type GetMyInvoicesAccountingCompany = "Patisserie" | "Restaurant" | "Apartments";

export type GetMyInvoicesCompanyAssignment = {
  company: GetMyInvoicesAccountingCompany | null;
  status: "suggested" | "review_required";
  reason: string;
  folder: "patisserie-gmbh" | "robertinos-tapasbar" | "city-apartments" | "admin-pruefung";
};

const companySignals: Array<{ company: GetMyInvoicesAccountingCompany; folder: GetMyInvoicesCompanyAssignment["folder"]; pattern: RegExp; label: string }> = [
  { company: "Patisserie", folder: "patisserie-gmbh", pattern: /\b(patisserie(?:\s+gmbh)?|konditorei)\b/i, label: "Patisserie GmbH" },
  { company: "Restaurant", folder: "robertinos-tapasbar", pattern: /\b(robertino(?:'s|’s|s)?|vinothek|tapas(?:bar)?)\b/i, label: "Robertino’s Vinothek & Tapasbar" },
  { company: "Apartments", folder: "city-apartments", pattern: /\b(city\s+apartments(?:\s+trier)?(?:\s+gmbh)?|cityapartments|ferienwohnung(?:en)?|apartments\s+trier)\b/i, label: "City Apartments Trier GmbH" },
];

const supplierSignals: Array<{ company: GetMyInvoicesAccountingCompany; folder: GetMyInvoicesCompanyAssignment["folder"]; pattern: RegExp; label: string }> = [
  { company: "Apartments", folder: "city-apartments", pattern: /\b(airbnb|lodgify|booking\.com|vrbo|homeaway)\b/i, label: "City Apartments Trier GmbH" },
  { company: "Restaurant", folder: "robertinos-tapasbar", pattern: /\b(metro(?:\.de)?|yourdelivery|lieferando|getr[aä]nke\s*&?\s*systemdrinks)\b/i, label: "Robertino’s Vinothek & Tapasbar" },
];

function collectText(value: unknown, output: string[], depth = 0) {
  if (depth > 5 || output.length >= 400) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || (trimmed.length > 500 && !/\s/.test(trimmed))) return;
    output.push(trimmed.slice(0, 20_000));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectText(item, output, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (/file(content|_content)|base64|binary/i.test(key)) continue;
      collectText(item, output, depth + 1);
    }
  }
}

export function suggestGetMyInvoicesCompany(values: Array<unknown>, supplier?: unknown): GetMyInvoicesCompanyAssignment {
  const fragments: string[] = [];
  for (const value of values) collectText(value, fragments);
  const normalized = fragments.join("\n").normalize("NFKD");
  const matches = companySignals.filter((signal) => signal.pattern.test(normalized));
  if (matches.length > 1) {
    return {
      company: null,
      status: "review_required",
      reason: "Widersprüchliche Unternehmenshinweise; Zuordnung muss vom Administrator geprüft werden.",
      folder: "admin-pruefung",
    };
  }
  const match = matches[0];
  if (!match && typeof supplier === "string") {
    const supplierMatches = supplierSignals.filter((signal) => signal.pattern.test(supplier.normalize("NFKD")));
    if (supplierMatches.length === 1) {
      const supplierMatch = supplierMatches[0];
      return {
        company: supplierMatch.company,
        status: "suggested",
        reason: `Eindeutige, fachlich begrenzte Lieferantenregel für ${supplierMatch.label}; Admin-Bestätigung bleibt vor der Buchung erforderlich.`,
        folder: supplierMatch.folder,
      };
    }
  }
  if (!match) return {
    company: null,
    status: "review_required",
    reason: "Kein eindeutiger Rechnungsempfänger erkannt; Zuordnung muss vom Administrator geprüft werden.",
    folder: "admin-pruefung",
  };
  return {
    company: match.company,
    status: "suggested",
    reason: `Eindeutiger Hinweis auf ${match.label}; Admin-Bestätigung bleibt vor der Buchung erforderlich.`,
    folder: match.folder,
  };
}
