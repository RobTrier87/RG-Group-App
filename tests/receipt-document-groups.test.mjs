import test from "node:test";
import assert from "node:assert/strict";
import { suggestDocumentGroups } from "../app/receipt-document-groups.ts";

const page = (position, overrides = {}) => ({
  value: `page-${position + 1}`,
  position,
  filename: `scan-seite-${position + 1}-von-3.jpg`,
  image: true,
  signal: {
    vendor: "Default GmbH",
    documentDate: "2026-07-31",
    documentTitle: "Dokument",
    documentReference: "REF-DEFAULT",
    pageNumber: position + 1,
    totalPages: 3,
    continuationOfPrevious: position > 0,
    ...overrides,
  },
});

test("autonomously groups a three-page credit-card statement", () => {
  const sources = [0, 1, 2].map((position) => page(position, {
    vendor: "Visa Card Services",
    documentTitle: "Kreditkartenabrechnung Juli 2026",
    documentReference: "CARD-4711-2026-07",
  }));
  const groups = suggestDocumentGroups(sources);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, "auto_high");
  assert.deepEqual(groups[0].sources.map((source) => source.value), ["page-1", "page-2", "page-3"]);
});

test("autonomously groups a three-page authority letter by case reference", () => {
  const sources = [0, 1, 2].map((position) => page(position, {
    vendor: "Stadt Trier",
    documentTitle: "Gewerbesteuervorauszahlung",
    documentReference: "AZ-GEW-2026-8815",
  }));
  const groups = suggestDocumentGroups(sources);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].sources.length, 3);
});

test("keeps uncertain adjacent pages separate for explicit review", () => {
  const sources = [0, 1].map((position) => page(position, {
    pageNumber: null,
    totalPages: null,
    documentReference: null,
    continuationOfPrevious: false,
  }));
  sources.forEach((source, index) => { source.filename = `aufnahme-${index + 1}.jpg`; });
  const groups = suggestDocumentGroups(sources);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].reviewWithNext, true);
});

test("never groups conflicting references or an existing PDF with images", () => {
  const first = page(0, { documentReference: "AZ-ONE" });
  const second = page(1, { documentReference: "AZ-TWO" });
  const pdf = { ...page(2), filename: "existing.pdf", image: false };
  const groups = suggestDocumentGroups([first, second, pdf]);
  assert.deepEqual(groups.map((group) => group.sources.length), [1, 1, 1]);
  assert.equal(groups.some((group) => group.reviewWithNext), false);
});
