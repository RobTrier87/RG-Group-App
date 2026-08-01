export const ACCOUNTING_COMPANIES = ["Restaurant", "Apartments"] as const;
export type AccountingCompanyScope = (typeof ACCOUNTING_COMPANIES)[number];

export function parseAccountingCompany(value: unknown): AccountingCompanyScope | null {
  return value === "Restaurant" || value === "Apartments" ? value : null;
}

export function accountProviderForCompany(company: AccountingCompanyScope) {
  return company === "Restaurant" ? "sumup" as const : "sparkasse_open_banking" as const;
}

export function assertSameOriginMutation(request: Request) {
  const marker = request.headers.get("x-rg-csrf");
  const origin = request.headers.get("origin");
  if (marker !== "same-origin" || !origin || origin !== new URL(request.url).origin) {
    throw new Error("Die Sicherheitsprüfung ist abgelaufen. Bitte die Seite neu laden.");
  }
}
