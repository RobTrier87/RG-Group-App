import { and, desc, eq } from "drizzle-orm";
import { getDb } from "./index";
import { accountingCompanyAssignmentRules } from "./schema";

export type LearningCompany = "Patisserie" | "Restaurant" | "Apartments";
export type CompanyLearningFeatures = {
  supplier: string;
  recipientName: string;
  customerReference: string;
  contractReference: string;
  recipientAddress: string;
  recipientVatId: string;
};

type RuleRow = typeof accountingCompanyAssignmentRules.$inferSelect;
type StrongFeatureKey = "recipientName" | "customerReference" | "contractReference" | "recipientAddress" | "recipientVatId";

const strongKeys: StrongFeatureKey[] = ["recipientName", "customerReference", "contractReference", "recipientAddress", "recipientVatId"];
const normalizedColumns: Record<StrongFeatureKey, keyof RuleRow> = {
  recipientName: "recipientNormalized",
  customerReference: "customerReferenceNormalized",
  contractReference: "contractReferenceNormalized",
  recipientAddress: "recipientAddressNormalized",
  recipientVatId: "recipientVatIdNormalized",
};
const featureLabels: Record<StrongFeatureKey, string> = {
  recipientName: "Rechnungsempfänger",
  customerReference: "Kundennummer",
  contractReference: "Vertrags-/Account-ID",
  recipientAddress: "Empfängeradresse",
  recipientVatId: "Umsatzsteuer-ID",
};

function clean(value: unknown, max = 220) {
  return typeof value === "string" ? value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function normalizeCompanyText(value: unknown) {
  return clean(value).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function normalizeCompanyIdentifier(value: unknown) {
  return clean(value).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function normalizeSupplier(value: unknown) {
  return normalizeCompanyText(value).replace(/\b(gmbh|ag|ug|kg|ohg|se|ltd|limited|inc|corporation|corp)\b/g, " ").replace(/\s+/g, " ").trim();
}

function normalizedFeatures(features: CompanyLearningFeatures) {
  return {
    supplier: normalizeSupplier(features.supplier),
    recipientName: normalizeCompanyText(features.recipientName),
    customerReference: normalizeCompanyIdentifier(features.customerReference),
    contractReference: normalizeCompanyIdentifier(features.contractReference),
    recipientAddress: normalizeCompanyText(features.recipientAddress),
    recipientVatId: normalizeCompanyIdentifier(features.recipientVatId),
  };
}

export function sanitizeCompanyLearningFeatures(value: Partial<CompanyLearningFeatures>): CompanyLearningFeatures {
  return {
    supplier: clean(value.supplier, 180),
    recipientName: clean(value.recipientName),
    customerReference: clean(value.customerReference, 100),
    contractReference: clean(value.contractReference, 100),
    recipientAddress: clean(value.recipientAddress, 300),
    recipientVatId: clean(value.recipientVatId, 60),
  };
}

function first(source: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = clean(source[key], 300);
    if (value) return value;
  }
  return "";
}

function labelledValue(content: string, labels: string[], max = 160) {
  for (const label of labels) {
    const match = content.match(new RegExp(`(?:${label})\\s*[:#-]?\\s*([^\\n\\r]{2,${max}})`, "i"));
    if (match?.[1]) return clean(match[1], max);
  }
  return "";
}

export function extractCompanyLearningFeatures(metadata: Record<string, unknown>, readable: unknown, supplier: unknown): CompanyLearningFeatures {
  const content = typeof readable === "string" ? readable.slice(0, 100_000) : "";
  return sanitizeCompanyLearningFeatures({
    supplier: clean(supplier, 180),
    recipientName: first(metadata, ["recipientName", "recipient", "invoiceRecipient", "customerName", "clientName", "billToName"]) || labelledValue(content, ["Rechnungsempf(?:a|ä)nger", "Empf(?:a|ä)nger", "Bill(?:ed)? to"]),
    customerReference: first(metadata, ["customerNumber", "customerNo", "customerId", "clientNumber"]) || labelledValue(content, ["Kunden(?:nummer|nr\\.?|konto)", "Customer(?: number| no\\.?| ID)"]),
    contractReference: first(metadata, ["contractNumber", "contractId", "accountId", "accountNumber"]) || labelledValue(content, ["Vertrags(?:nummer|nr\\.?|konto)", "Account(?: ID| number| no\\.?)"]),
    recipientAddress: first(metadata, ["recipientAddress", "invoiceRecipientAddress", "billingAddress", "customerAddress", "companyAddress"]) || labelledValue(content, ["Rechnungsadresse", "Empf(?:a|ä)ngeradresse", "Billing address"], 220),
    recipientVatId: first(metadata, ["recipientVatId", "customerVatId", "vatId", "vatNumber"]) || labelledValue(content, ["USt(?:-IdNr\\.?|-ID)?", "Umsatzsteuer(?:-Identifikationsnummer|-ID)", "VAT(?: ID| number| no\\.?)"]),
  });
}

export function ruleMatchKey(features: CompanyLearningFeatures) {
  const normalized = normalizedFeatures(features);
  return [normalized.supplier, ...strongKeys.map((key) => normalized[key])].join("|");
}

export function activeEvidenceKeys(features: CompanyLearningFeatures) {
  const normalized = normalizedFeatures(features);
  return strongKeys.filter((key) => Boolean(normalized[key]));
}

export function matchLearnedCompanyRules(rules: RuleRow[], features: CompanyLearningFeatures) {
  const candidate = normalizedFeatures(features);
  if (!candidate.supplier) return { status: "none" as const, reason: "Lieferant fehlt." };
  const matches = rules.filter((rule) => {
    if (rule.status !== "active" || rule.supplierNormalized !== candidate.supplier) return false;
    const evidence = strongKeys.filter((key) => Boolean(rule[normalizedColumns[key]]));
    return evidence.length > 0 && evidence.every((key) => Boolean(candidate[key]) && rule[normalizedColumns[key]] === candidate[key]);
  });
  if (!matches.length) return { status: "none" as const, reason: "Keine belastbare gelernte Merkmalskombination stimmt überein." };
  const companies = new Set(matches.map((rule) => rule.company));
  if (companies.size > 1) return { status: "conflict" as const, reason: "Widersprüchliche gelernte Regeln; Admin-Prüfung bleibt erforderlich.", rules: matches };
  matches.sort((left, right) => activeRuleEvidenceCount(right) - activeRuleEvidenceCount(left) || right.id - left.id);
  return { status: "matched" as const, rule: matches[0], rules: matches, company: matches[0].company as LearningCompany };
}

function activeRuleEvidenceCount(rule: RuleRow) {
  return strongKeys.filter((key) => Boolean(rule[normalizedColumns[key]])).length;
}

export async function findLearnedCompanyAssignment(db: ReturnType<typeof getDb>, features: CompanyLearningFeatures) {
  const supplierNormalized = normalizeSupplier(features.supplier);
  if (!supplierNormalized) return matchLearnedCompanyRules([], features);
  const rules = await db.select().from(accountingCompanyAssignmentRules).where(and(eq(accountingCompanyAssignmentRules.supplierNormalized, supplierNormalized), eq(accountingCompanyAssignmentRules.status, "active"))).orderBy(desc(accountingCompanyAssignmentRules.confirmedAt));
  return matchLearnedCompanyRules(rules, features);
}

export async function recordLearnedRuleMatch(db: ReturnType<typeof getDb>, ruleId: number) {
  const [rule] = await db.select().from(accountingCompanyAssignmentRules).where(eq(accountingCompanyAssignmentRules.id, ruleId)).limit(1);
  if (!rule || rule.status !== "active") return;
  await db.update(accountingCompanyAssignmentRules).set({ matchCount: rule.matchCount + 1, lastMatchedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }).where(eq(accountingCompanyAssignmentRules.id, ruleId));
}

export async function learnCompanyAssignmentRule(db: ReturnType<typeof getDb>, input: {
  company: LearningCompany;
  features: CompanyLearningFeatures;
  sourceProvider: string;
  sourceDocumentId?: string | null;
  sourceFilename?: string | null;
  userId: number;
}) {
  const features = sanitizeCompanyLearningFeatures(input.features);
  const normalized = normalizedFeatures(features);
  const evidence = activeEvidenceKeys(features);
  const now = new Date().toISOString();
  if (!normalized.supplier) return { status: "not_created" as const, message: "Ohne erkannten Lieferanten kann keine sichere Lernregel entstehen." };
  const status = evidence.length ? "active" : "needs_evidence";
  const matchKey = ruleMatchKey(features);
  const existing = await db.select().from(accountingCompanyAssignmentRules).where(and(eq(accountingCompanyAssignmentRules.matchKey, matchKey), eq(accountingCompanyAssignmentRules.status, status))).orderBy(desc(accountingCompanyAssignmentRules.id));
  const same = existing.find((rule) => rule.company === input.company);
  if (same) return { status: "reused" as const, rule: same, message: status === "active" ? "Die vorhandene belastbare Lernregel wurde wiederverwendet." : "Die Zuordnung wurde bestätigt; für eine aktive Lernregel fehlt noch ein stabiles Zusatzmerkmal." };

  if (status === "active") {
    const activeRules = await db.select().from(accountingCompanyAssignmentRules).where(and(eq(accountingCompanyAssignmentRules.supplierNormalized, normalized.supplier), eq(accountingCompanyAssignmentRules.status, "active")));
    const conflicting = matchLearnedCompanyRules(activeRules, features);
    if ((conflicting.status === "matched" && conflicting.company !== input.company) || conflicting.status === "conflict") {
      const conflictRules = conflicting.rules.filter((rule) => rule.company !== input.company);
      for (const rule of conflictRules) await db.update(accountingCompanyAssignmentRules).set({ status: "inactive", deactivatedBy: input.userId, deactivatedAt: now, updatedAt: now }).where(eq(accountingCompanyAssignmentRules.id, rule.id));
    }
  }

  const [rule] = await db.insert(accountingCompanyAssignmentRules).values({
    company: input.company,
    supplierRaw: features.supplier,
    supplierNormalized: normalized.supplier,
    recipientRaw: features.recipientName || null,
    recipientNormalized: normalized.recipientName || null,
    customerReferenceRaw: features.customerReference || null,
    customerReferenceNormalized: normalized.customerReference || null,
    contractReferenceRaw: features.contractReference || null,
    contractReferenceNormalized: normalized.contractReference || null,
    recipientAddressRaw: features.recipientAddress || null,
    recipientAddressNormalized: normalized.recipientAddress || null,
    recipientVatIdRaw: features.recipientVatId || null,
    recipientVatIdNormalized: normalized.recipientVatId || null,
    matchKey,
    status,
    confidenceBasis: evidence.length ? `Exakte Übereinstimmung von normalisiertem Lieferanten plus ${evidence.map((key) => featureLabels[key]).join(", ")}.` : "Nur Lieferant erkannt; Regel bleibt aus Sicherheitsgründen inaktiv.",
    sourceProvider: clean(input.sourceProvider, 60) || "manual",
    sourceDocumentId: clean(input.sourceDocumentId, 160) || null,
    sourceFilename: clean(input.sourceFilename, 240) || null,
    confirmedBy: input.userId,
    confirmedAt: now,
    createdAt: now,
    updatedAt: now,
  }).returning();
  return { status: status === "active" ? "created" as const : "needs_evidence" as const, rule, message: status === "active" ? "Firmenzuordnung bestätigt und als belastbare Regel gelernt." : "Firma bestätigt. Die Lernregel bleibt inaktiv, bis mindestens ein stabiles Zusatzmerkmal vorliegt." };
}

export function learnedRuleSelfTest() {
  const base = sanitizeCompanyLearningFeatures({ supplier: "Telekom Deutschland GmbH", recipientName: "Robert Niederstedt" });
  const template = {
    id: 1, company: "Restaurant", supplierRaw: base.supplier, supplierNormalized: normalizeSupplier(base.supplier), recipientRaw: base.recipientName, recipientNormalized: normalizeCompanyText(base.recipientName), customerReferenceRaw: null, customerReferenceNormalized: null, contractReferenceRaw: null, contractReferenceNormalized: null, recipientAddressRaw: null, recipientAddressNormalized: null, recipientVatIdRaw: null, recipientVatIdNormalized: null, matchKey: ruleMatchKey(base), status: "active", confidenceBasis: "Test", sourceProvider: "self_test", sourceDocumentId: null, sourceFilename: null, confirmedBy: 1, confirmedAt: "2026-01-01T00:00:00.000Z", deactivatedBy: null, deactivatedAt: null, deletedBy: null, deletedAt: null, lastMatchedAt: null, matchCount: 0, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  } satisfies RuleRow;
  const exact = matchLearnedCompanyRules([template], base);
  const supplierOnly = matchLearnedCompanyRules([template], sanitizeCompanyLearningFeatures({ supplier: "Telekom Deutschland GmbH" }));
  const conflict = matchLearnedCompanyRules([template, { ...template, id: 2, company: "Apartments" }], base);
  return {
    passed: exact.status === "matched" && exact.company === "Restaurant" && supplierOnly.status === "none" && conflict.status === "conflict",
    checks: { exactSupplierAndRecipient: exact.status === "matched", supplierOnlyBlocked: supplierOnly.status === "none", conflictingCompaniesBlocked: conflict.status === "conflict" },
  };
}
