import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("SumUp connection is company-scoped, encrypted and GET-only", async () => {
  const [page, route, accountRoute, documentRoute, schema, migration, cryptoSource, scope] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/accounting/connections/route.ts"),
    read("app/api/accounting/account-card/route.ts"),
    read("app/api/accounting/account-card/documents/route.ts"),
    read("db/schema.ts"),
    read("drizzle/0030_sumup_account_connection.sql"),
    read("db/account-connection-crypto.ts"),
    read("db/accounting-company-scope.ts"),
  ]);

  assert.match(page, /if \(!companyChosen\) return/);
  assert.match(page, /SumUp API-Key hinterlegen/);
  assert.match(page, /type="password"/);
  assert.match(page, /setSumUpApiKey\(""\)/);
  assert.doesNotMatch(page, /localStorage[\s\S]{0,200}sumup/i);

  assert.match(route, /GET\(request: Request\)/);
  assert.match(route, /POST\(request: Request\)/);
  assert.match(route, /fetch\("https:\/\/api\.sumup\.com\/v0\.1\/me", \{[\s\S]*?method: "GET"/);
  assert.match(route, /transactions\/history/);
  assert.doesNotMatch(route, /method: "(?:POST|PUT|PATCH|DELETE)"[\s\S]{0,160}api\.sumup\.com/);
  assert.match(route, /decryptAccountSecret/);
  assert.match(route, /encryptAccountSecret/);
  assert.match(route, /ON CONFLICT\(source_import_id, external_transaction_id\) DO UPDATE/);
  assert.match(route, /next\.hostname !== "api\.sumup\.com"/);
  assert.match(route, /assertSameOriginMutation/);
  assert.doesNotMatch(route, /Response\.json\([^\n]*(?:apiKey|encryptedSecret)/);

  assert.match(accountRoute, /eq\(accountingAccountConnections\.company, company\)/);
  assert.match(accountRoute, /assertSameOriginMutation/);
  assert.match(documentRoute, /assertSameOriginMutation/);
  assert.match(scope, /value === "Restaurant" \|\| value === "Apartments"/);
  assert.match(scope, /origin !== new URL\(request\.url\)\.origin/);

  assert.match(schema, /accountingAccountConnections/);
  assert.match(schema, /accountingConnectionAudit/);
  assert.match(migration, /company` = 'Restaurant' AND `provider` = 'sumup'/);
  assert.match(migration, /company` = 'Apartments' AND `provider` = 'sparkasse_open_banking'/);
  assert.doesNotMatch(migration, /UPDATE `receipt_uploads`|DELETE FROM `receipt_uploads`|UPDATE `accounting_account_transactions`|DELETE FROM `accounting_account_transactions`/);

  assert.match(cryptoSource, /AES-GCM/);
  assert.match(cryptoSource, /additionalData/);
  assert.match(cryptoSource, /company/);
  assert.match(cryptoSource, /provider/);
  assert.match(cryptoSource, /rawKey\.length !== 32/);
});

test("City Apartments remains an Open-Banking scaffold without bank credential fields", async () => {
  const [page, route] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/accounting/connections/route.ts"),
  ]);
  assert.match(page, /keine Onlinebanking-Zugangsdaten, PIN\/TAN oder erfundene API-Key-Felder/i);
  assert.match(page, /zugelassenen AISP\/Open-Banking-Anbieter/);
  assert.match(route, /Bank-Zugangsdaten werden hier nicht angenommen/);
  assert.doesNotMatch(page, /Sparkasse[\s\S]{0,300}type="password"/);
});
