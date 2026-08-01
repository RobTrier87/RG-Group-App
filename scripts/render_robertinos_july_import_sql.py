#!/usr/bin/env python3
"""Render idempotent D1 SQL from the reviewed Robertino's July manifest.

This renderer does not connect to D1 and does not upload source files. The SQL
is a review artifact for a later explicitly approved migration/import step.
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def sql(value: Any) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def values(items: list[Any]) -> str:
    return ", ".join(sql(item) for item in items)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--summary", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()

    data = json.loads(args.summary.read_text(encoding="utf-8"))
    location = data["locationReports"]
    sales = data["sumupSalesReport"]
    account = data["sumupAccount"]
    archive = data["archive"]
    created_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    root = "accounting-sources/Restaurant/2026-07"
    archive_key = f"{root}/{archive['sha256'][:16]}-{archive['filename']}"
    sales_key = f"{root}/{sales['sha256'][:16]}-{sales['filename']}"
    account_key = f"{root}/{account['sha256'][:16]}-{account['filename']}"

    source_columns = [
        "company", "month", "source_kind", "filename", "storage_key", "source_hash", "status",
        "record_count", "auxiliary_count", "gross_cents", "tips_cents", "cash_cents", "card_cents",
        "external_cents", "voucher_cents", "credit_cents", "debit_cents", "payout_cents", "opening_balance_cents",
        "closing_balance_cents", "reconciliation_difference_cents", "note", "imported_at", "created_at",
    ]
    sources = [
        [
            "Restaurant", "2026-07", "pos_location_archive", archive["filename"], archive_key, archive["sha256"], "reviewed",
            location["actualReportCount"], location["emptyReportCount"], location["salesCents"], location["tipsCents"],
            location["cashSalesCents"], location["cardSalesCents"], location["externalSalesCents"], location["voucherSalesCents"],
            None, None, None, None, None, 0,
            f"{location['archiveFileCount']} Dateien geprüft; leere technische Berichte werden nicht als Einnahme gezählt.", created_at, created_at,
        ],
        [
            "Restaurant", "2026-07", "sumup_sales_report", sales["filename"], sales_key, sales["sha256"], "reviewed",
            sales["transactionCount"], None, sales["revenueCents"], sales["tipsCents"], None, sales["paymentTotalCents"], None, None,
            None, None, None, None, None, 0,
            "SumUp-Umsatzbericht; Steueranzeige der Quelle wird unverändert und ohne steuerliche Bewertung ausgewiesen.", created_at, created_at,
        ],
        [
            "Restaurant", "2026-07", "sumup_account_csv", account["filename"], account_key, account["sha256"], "reviewed",
            account["rowCount"], account["sumupPayoutCount"], None, None, None, None, None, None,
            account["creditCents"], account["debitCents"], account["sumupPayoutCents"], account["openingBalanceCents"], account["closingBalanceCents"],
            account["reconciliationDifferenceCents"],
            "Kontobewegungen importiert; Belegzuordnung wartet auf den vollständigen Belegupload.", created_at, created_at,
        ],
    ]

    lines = [
        "-- Generated from a locally reviewed manifest. No receipt match is created.",
        "BEGIN IMMEDIATE;",
    ]
    for source in sources:
        lines.append(
            f"INSERT INTO accounting_monthly_sources ({', '.join(source_columns)}) VALUES ({values(source)}) ON CONFLICT(source_hash) DO NOTHING;"
        )

    closure_columns = [
        "company", "business_date", "cash_cents", "ec_card_cents", "voucher_cents", "other_card_cents",
        "total_cents", "currency", "source_type", "source_storage_key", "source_hash", "source_filename",
        "report_number", "tips_cents", "status", "imported_by_device_id", "imported_at", "created_at", "updated_at",
    ]
    for report in location["reports"]:
        if report["empty"]:
            continue
        closure = [
            "Restaurant", report["businessDate"], report["cashSalesCents"], report["cardSalesCents"],
            report["voucherSalesCents"], report["externalSalesCents"], report["salesCents"], "EUR",
            "local_pos_location_report", archive_key, report["sha256"], report["filename"], report["reportNumber"],
            report["tipTotalCents"], "reviewed", "codex-local-reviewed-2026-07", created_at, created_at, created_at,
        ]
        lines.append(
            f"INSERT INTO pos_daily_closures ({', '.join(closure_columns)}) VALUES ({values(closure)}) ON CONFLICT DO NOTHING;"
        )

    transaction_columns = [
        "source_import_id", "external_transaction_id", "booking_date", "reference", "amount_cents",
        "available_balance_cents", "currency", "direction", "matching_status", "created_at",
    ]
    source_id = f"(SELECT id FROM accounting_monthly_sources WHERE source_hash = {sql(account['sha256'])})"
    for transaction in account["transactions"]:
        row = [
            transaction["transactionId"], transaction["date"][:10], transaction["reference"], transaction["amountCents"],
            transaction["availableBalanceCents"], "EUR", transaction["kind"], "waiting_for_complete_receipts", created_at,
        ]
        rendered = ", ".join([source_id, *(sql(item) for item in row)])
        lines.append(
            f"INSERT INTO accounting_account_transactions ({', '.join(transaction_columns)}) VALUES ({rendered}) ON CONFLICT(source_import_id, external_transaction_id) DO NOTHING;"
        )
    lines.extend(["COMMIT;", ""])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps({
        "output": str(args.output),
        "monthlySources": len(sources),
        "dailyClosures": location["actualReportCount"],
        "accountTransactions": account["rowCount"],
        "receiptMatches": 0,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
