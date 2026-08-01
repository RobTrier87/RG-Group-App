export type DropboxAccountingCompany = "Patisserie" | "Restaurant";

export type DropboxCompanyAssignment = {
  company: DropboxAccountingCompany | null;
  status: "suggested" | "review_required";
  reason: string;
};

// Only explicit company names are strong enough for a suggestion. A suggestion
// is never final: the controlled importer persists it as unconfirmed and
// the admin can verify it before the document affects any monthly figure.
export function suggestDropboxCompany(pathAndFilename: string): DropboxCompanyAssignment {
  const normalized = pathAndFilename.normalize("NFKD").toLowerCase();
  const patisserie = /\b(patisserie|konditorei)\b/.test(normalized);
  const restaurant = /\b(robertino|vinothek|tapas(?:bar)?)\b/.test(normalized);
  if (patisserie === restaurant) {
    return {
      company: null,
      status: "review_required",
      reason: patisserie ? "Widersprüchliche Unternehmenshinweise im Dokumentnamen." : "Kein eindeutiger Unternehmenshinweis im Dokumentnamen.",
    };
  }
  return {
    company: patisserie ? "Patisserie" : "Restaurant",
    status: "suggested",
    reason: "Eindeutiger Unternehmensname im Pfad oder Dateinamen; Admin-Bestätigung bleibt erforderlich.",
  };
}
