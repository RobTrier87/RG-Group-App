export type DocumentPageSignal = {
  vendor: string | null;
  documentDate: string | null;
  documentTitle: string | null;
  documentReference: string | null;
  pageNumber: number | null;
  totalPages: number | null;
  continuationOfPrevious: boolean;
};

export type DocumentGroupSource<T> = {
  value: T;
  position: number;
  filename: string;
  image: boolean;
  signal: DocumentPageSignal;
};

export type SuggestedDocumentGroup<T> = {
  sources: Array<DocumentGroupSource<T>>;
  confidence: "single" | "auto_high";
  reason: string;
  reviewWithNext: boolean;
};

function normalize(value: string | null) {
  return (value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function filenamePageSignal(filename: string) {
  const normalized = filename.normalize("NFKD").toLowerCase();
  const match = normalized.match(/(?:seite|page|p)[-_ ]*(\d{1,2})(?:[-_ ]*(?:von|of)[-_ ]*(\d{1,2}))?/i);
  return match ? { page: Number(match[1]), total: match[2] ? Number(match[2]) : null } : { page: null, total: null };
}

function pageNumbers(source: DocumentGroupSource<unknown>) {
  const filename = filenamePageSignal(source.filename);
  return {
    page: source.signal.pageNumber ?? filename.page,
    total: source.signal.totalPages ?? filename.total,
  };
}

function sameNonGeneric(left: string | null, right: string | null, minimum = 4) {
  const a = normalize(left); const b = normalize(right);
  return a.length >= minimum && a === b;
}

function assessBoundary(left: DocumentGroupSource<unknown>, right: DocumentGroupSource<unknown>) {
  if (!left.image || !right.image) return "none" as const;
  const leftPage = pageNumbers(left); const rightPage = pageNumbers(right);
  const sequential = leftPage.page !== null && rightPage.page === leftPage.page + 1;
  const totalsCompatible = leftPage.total === null || rightPage.total === null || leftPage.total === rightPage.total;
  const referenceMatch = sameNonGeneric(left.signal.documentReference, right.signal.documentReference, 5);
  const vendorMatch = sameNonGeneric(left.signal.vendor, right.signal.vendor, 3);
  const dateMatch = Boolean(left.signal.documentDate && left.signal.documentDate === right.signal.documentDate);
  const titleMatch = sameNonGeneric(left.signal.documentTitle, right.signal.documentTitle, 5);
  const identityConflict = Boolean(
    normalize(left.signal.documentReference)
    && normalize(right.signal.documentReference)
    && !referenceMatch
  ) || Boolean(left.signal.documentDate && right.signal.documentDate && !dateMatch);
  if (identityConflict || !totalsCompatible) return "none" as const;
  if (sequential && (referenceMatch || (vendorMatch && dateMatch && titleMatch))) return "high" as const;
  if (right.signal.continuationOfPrevious && (referenceMatch || (vendorMatch && dateMatch))) return "high" as const;
  if (referenceMatch || (sequential && vendorMatch && (dateMatch || titleMatch)) || (vendorMatch && dateMatch && titleMatch)) return "review" as const;
  return "none" as const;
}

export function suggestDocumentGroups<T>(input: Array<DocumentGroupSource<T>>): Array<SuggestedDocumentGroup<T>> {
  const sources = [...input].sort((left, right) => left.position - right.position);
  const boundaries = sources.slice(0, -1).map((source, index) => assessBoundary(source, sources[index + 1]));
  const groups: Array<SuggestedDocumentGroup<T>> = [];
  for (let index = 0; index < sources.length;) {
    const grouped = [sources[index]];
    let cursor = index;
    while (cursor < sources.length - 1 && boundaries[cursor] === "high" && grouped.length < 25) {
      grouped.push(sources[cursor + 1]);
      cursor += 1;
    }
    groups.push({
      sources: grouped,
      confidence: grouped.length > 1 ? "auto_high" : "single",
      reason: grouped.length > 1
        ? "Fortlaufende Seiten und übereinstimmende Dokumentmerkmale wurden sicher erkannt."
        : "Einzelnes Dokument",
      reviewWithNext: cursor < boundaries.length && boundaries[cursor] === "review",
    });
    index = cursor + 1;
  }
  return groups;
}
