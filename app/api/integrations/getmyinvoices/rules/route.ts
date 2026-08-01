import { desc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { getDb } from "../../../../../db";
import { activeEvidenceKeys, learnedRuleSelfTest, matchLearnedCompanyRules, sanitizeCompanyLearningFeatures } from "../../../../../db/company-assignment-rules";
import { accountingCompanyAssignmentRules, users } from "../../../../../db/schema";

async function requireAdmin(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return { response: Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 }) };
  if (user.role !== "admin") return { response: Response.json({ error: "Nur Administratoren dürfen gelernte Firmenregeln verwalten." }, { status: 403 }) };
  return { user };
}

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;
  const db = getDb();
  const [rules, admins] = await Promise.all([
    db.select().from(accountingCompanyAssignmentRules).orderBy(desc(accountingCompanyAssignmentRules.confirmedAt)).limit(500),
    db.select({ id: users.id, displayName: users.displayName }).from(users),
  ]);
  const names = new Map(admins.map((admin) => [admin.id, admin.displayName]));
  return Response.json({ rules: rules.filter((rule) => rule.status !== "deleted").map((rule) => ({ ...rule, confirmedByName: names.get(rule.confirmedBy) ?? `Admin #${rule.confirmedBy}` })) });
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;
  const payload = await request.json().catch(() => ({})) as { action?: unknown };
  if (payload.action !== "self_test") return Response.json({ error: "Ungültige Regelprüfung." }, { status: 400 });
  const result = learnedRuleSelfTest();
  return Response.json({ ...result, summary: result.passed ? "Schutzlogik bestanden: exakte Merkmalskombination wird erkannt; Lieferant allein und widersprüchliche Firmen werden blockiert." : "Die Schutzlogik hat den sicheren Selbsttest nicht bestanden." }, { status: result.passed ? 200 : 500 });
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;
  const payload = await request.json().catch(() => ({})) as { action?: unknown; id?: unknown };
  const id = typeof payload.id === "number" ? payload.id : Number(payload.id);
  if (!Number.isInteger(id) || id < 1 || !["activate", "deactivate", "delete"].includes(String(payload.action))) return Response.json({ error: "Ungültige Regelaktion." }, { status: 400 });
  const db = getDb();
  const [rule] = await db.select().from(accountingCompanyAssignmentRules).where(eq(accountingCompanyAssignmentRules.id, id)).limit(1);
  if (!rule || rule.status === "deleted") return Response.json({ error: "Die Lernregel wurde nicht gefunden." }, { status: 404 });
  const now = new Date().toISOString();

  if (payload.action === "deactivate") {
    const [updated] = await db.update(accountingCompanyAssignmentRules).set({ status: "inactive", deactivatedBy: auth.user.id, deactivatedAt: now, updatedAt: now }).where(eq(accountingCompanyAssignmentRules.id, id)).returning();
    return Response.json({ rule: updated, summary: "Die Lernregel ist deaktiviert und wird nicht mehr automatisch angewendet." });
  }
  if (payload.action === "delete") {
    const [updated] = await db.update(accountingCompanyAssignmentRules).set({ status: "deleted", deletedBy: auth.user.id, deletedAt: now, updatedAt: now }).where(eq(accountingCompanyAssignmentRules.id, id)).returning();
    return Response.json({ rule: updated, summary: "Die Lernregel wurde aus der aktiven Verwaltung entfernt; der Prüfpfad bleibt protokolliert." });
  }

  const features = sanitizeCompanyLearningFeatures({ supplier: rule.supplierRaw, recipientName: rule.recipientRaw ?? "", customerReference: rule.customerReferenceRaw ?? "", contractReference: rule.contractReferenceRaw ?? "", recipientAddress: rule.recipientAddressRaw ?? "", recipientVatId: rule.recipientVatIdRaw ?? "" });
  if (!activeEvidenceKeys(features).length) return Response.json({ error: "Diese Regel enthält nur einen Lieferanten und darf deshalb nicht aktiviert werden." }, { status: 409 });
  const supplierRules = await db.select().from(accountingCompanyAssignmentRules).where(eq(accountingCompanyAssignmentRules.supplierNormalized, rule.supplierNormalized));
  const conflict = matchLearnedCompanyRules(supplierRules.filter((candidate) => candidate.id !== rule.id), features);
  if (conflict.status === "conflict" || conflict.status === "matched" && conflict.company !== rule.company) return Response.json({ error: "Eine aktive Regel würde dieselbe Merkmalskombination einer anderen Firma zuordnen. Bitte die widersprüchliche Regel zuerst deaktivieren." }, { status: 409 });
  const [updated] = await db.update(accountingCompanyAssignmentRules).set({ status: "active", deactivatedBy: null, deactivatedAt: null, updatedAt: now }).where(eq(accountingCompanyAssignmentRules.id, id)).returning();
  return Response.json({ rule: updated, summary: "Die belastbare Lernregel ist wieder aktiv." });
}
