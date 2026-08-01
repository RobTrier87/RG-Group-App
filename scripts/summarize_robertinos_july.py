#!/usr/bin/env python3
"""Create an auditable July 2026 summary from Robertino's POS and SumUp files.

The script is intentionally read-only with respect to the source documents. It
writes one JSON result that can be reviewed before any database import.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from collections import Counter
from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any

from pypdf import PdfReader


MONEY_RE = r"(?:[0-9]{1,3}(?:\.[0-9]{3})*|[0-9]+),[0-9]{2}|–,––"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def pdf_text(path: Path) -> str:
    return "\n".join((page.extract_text() or "") for page in PdfReader(str(path)).pages)


def euro_cents(value: str | None) -> int | None:
    if not value or "–" in value:
        return 0 if value else None
    try:
        amount = Decimal(value.replace(".", "").replace(",", "."))
    except InvalidOperation:
        return None
    return int((amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def decimal_cents(value: str) -> int:
    amount = Decimal(value.strip().replace(",", "."))
    return int((amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def first_money(text: str, label: str) -> int | None:
    match = re.search(rf"{label}\s+({MONEY_RE})\s*€", text, re.IGNORECASE)
    return euro_cents(match.group(1)) if match else None


def parse_datetime(value: str) -> str:
    value = value.strip()
    for pattern in ("%d.%m.%y, %H:%M", "%d.%m.%Y %H:%M:%S", "%d.%m.%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(value, pattern).isoformat()
        except ValueError:
            pass
    raise ValueError(f"Unbekanntes Datumsformat: {value}")


def parse_location_report(path: Path) -> dict[str, Any]:
    text = pdf_text(path)
    report_match = re.search(r"Standortbericht\s+(\d+)\s+·\s+Verkäufe", text)
    period_match = re.search(
        r"(\d{2}\.\d{2}\.\d{2},\s+\d{2}:\d{2})\s+[–-]\s+"
        r"(\d{2}\.\d{2}\.\d{2},\s+\d{2}:\d{2})",
        text,
    )
    invoice_numbers = sorted(set(re.findall(r"Rechnung\s+([0-9]+/[0-9]+/[0-9]+)", text)))
    sales_cents = first_money(text, r"Verkäufe Gesamt")
    voucher_sales_cents = first_money(text, r"Neu ausgestellte Gutscheine aus Verkäufen")
    cash_sales_cents = first_money(text, r"BARZAHLUNGEN\s+·\s+EINGÄNGE[\s\S]*?Aus Umsatz")
    cash_total_cents = first_money(text, r"Barzahlungen Gesamt")
    card_sales_cents = first_money(text, r"KARTENZAHLUNGEN\s+·\s+EINGÄNGE[\s\S]*?Aus Umsatz")
    card_total_cents = first_money(text, r"Kartenzahlungen Gesamt")
    external_sales_cents = first_money(text, r"EXTERNE ZAHLUNGEN\s+·\s+EINGÄNGE[\s\S]*?Aus Umsatz")
    external_total_cents = first_money(text, r"Externe Zahlungen Gesamt")
    tip_cash_cents = first_money(text, r"Trinkgeld\s+·\s+Bar")
    tip_card_cents = first_money(text, r"Trinkgeld\s+·\s+Unbar")
    tip_total_cents = first_money(text, r"Trinkgeld Gesamt")
    empty = sales_cents is None
    reconciliation_difference_cents = None
    if not empty and cash_sales_cents is not None and external_sales_cents is not None:
        reconciliation_difference_cents = (
            sales_cents
            - cash_sales_cents
            - (card_sales_cents or 0)
            - external_sales_cents
            - (voucher_sales_cents or 0)
        )
    return {
        "filename": path.name,
        "sha256": sha256(path),
        "reportNumber": int(report_match.group(1)) if report_match else None,
        "periodStart": parse_datetime(period_match.group(1)) if period_match else None,
        "periodEnd": parse_datetime(period_match.group(2)) if period_match else None,
        "businessDate": parse_datetime(period_match.group(2))[:10] if period_match else None,
        "empty": empty,
        "salesCents": sales_cents,
        "voucherSalesCents": voucher_sales_cents,
        "cashSalesCents": cash_sales_cents,
        "cardSalesCents": card_sales_cents,
        "externalSalesCents": external_sales_cents,
        "cashTotalCents": cash_total_cents,
        "cardTotalCents": card_total_cents,
        "externalTotalCents": external_total_cents,
        "tipCashCents": tip_cash_cents,
        "tipCardCents": tip_card_cents,
        "tipTotalCents": tip_total_cents,
        "reconciliationDifferenceCents": reconciliation_difference_cents,
        "invoiceNumbers": invoice_numbers,
        "invoiceCount": len(invoice_numbers),
    }


def parse_sumup_sales_report(path: Path) -> dict[str, Any]:
    text = pdf_text(path)
    def count_and_amount(label: str) -> tuple[int | None, int | None]:
        match = re.search(rf"{re.escape(label)}\s+(\d+)\s+\d+\s+({MONEY_RE})\s*€", text)
        return (int(match.group(1)), euro_cents(match.group(2))) if match else (None, None)

    payment_methods: dict[str, dict[str, int | None]] = {}
    for source_label, method in (("American Express", "Amex"), ("Maestro", "Maestro"), ("Mastercard", "Mastercard"), ("Visa", "Visa")):
        count, amount = count_and_amount(source_label)
        payment_methods[method] = {"count": count, "amountCents": amount}
    total_match = re.search(rf"Gesamtbetrag:\s+(\d+)\s+\d+\s+({MONEY_RE})\s*€", text)
    total_count = int(total_match.group(1)) if total_match else None
    total_amount = euro_cents(total_match.group(2)) if total_match else None
    return {
        "filename": path.name,
        "sha256": sha256(path),
        "company": "Restaurant",
        "customerId": (re.search(r"MCMSK83N", text) or [None])[0],
        "period": "2026-07",
        "revenueCents": first_money(text, r"Gesamtumsatz"),
        "refundsCents": first_money(text, r"Rückerstattungen"),
        "tipsCents": first_money(text, r"Trinkgelder"),
        "discountsCents": first_money(text, r"Rabatte"),
        "transactionCount": total_count,
        "paymentTotalCents": total_amount,
        "paymentMethods": payment_methods,
        "sourceTaxDisplay": "0 Prozent laut SumUp-Bericht; steuerlich nicht bewertet",
    }


def csv_rows(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def row_date(row: dict[str, str]) -> str:
    return row.get("Datum der Transaktion", "")


def parse_sumup_account(path: Path) -> dict[str, Any]:
    rows = csv_rows(path)
    parsed: list[dict[str, Any]] = []
    for row in rows:
        amount = decimal_cents(row["Betrag"])
        balance = decimal_cents(row["Verfügbares Guthaben"])
        reference = row.get("Referenz", "").strip()
        parsed.append({
            "date": parse_datetime(row_date(row)),
            "transactionId": row.get("Transaktions-ID", "").strip(),
            "reference": reference,
            "amountCents": amount,
            "availableBalanceCents": balance,
            "kind": "sumup_payout" if reference.upper().startswith("SUMUP PID") else ("credit" if amount > 0 else "debit"),
        })

    parsed.sort(key=lambda item: (item["date"], item["transactionId"]))
    transaction_ids = [item["transactionId"] for item in parsed if item["transactionId"]]
    duplicate_ids = sorted(key for key, count in Counter(transaction_ids).items() if count > 1)
    positives = [item for item in parsed if item["amountCents"] > 0]
    negatives = [item for item in parsed if item["amountCents"] < 0]
    payouts = [item for item in parsed if item["kind"] == "sumup_payout"]
    earliest = parsed[0] if parsed else None
    latest = parsed[-1] if parsed else None
    opening_balance = None
    if earliest:
        opening_balance = earliest["availableBalanceCents"] - earliest["amountCents"]
    return {
        "filename": path.name,
        "sha256": sha256(path),
        "company": "Restaurant",
        "period": "2026-07",
        "rowCount": len(parsed),
        "dateFrom": earliest["date"] if earliest else None,
        "dateTo": latest["date"] if latest else None,
        "openingBalanceCents": opening_balance,
        "closingBalanceCents": latest["availableBalanceCents"] if latest else None,
        "creditCount": len(positives),
        "creditCents": sum(item["amountCents"] for item in positives),
        "debitCount": len(negatives),
        "debitCents": -sum(item["amountCents"] for item in negatives),
        "sumupPayoutCount": len(payouts),
        "sumupPayoutCents": sum(item["amountCents"] for item in payouts),
        "duplicateTransactionIds": duplicate_ids,
        "reconciliationDifferenceCents": (
            (latest["availableBalanceCents"] - opening_balance)
            - sum(item["amountCents"] for item in parsed)
        ) if earliest and latest and opening_balance is not None else None,
        "transactions": parsed,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reports-dir", required=True, type=Path)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--sales-report", required=True, type=Path)
    parser.add_argument("--account-csv", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()

    report_paths = sorted(
        args.reports_dir.glob("Standortbericht_*.pdf"),
        key=lambda path: int(path.stem.rsplit("_", 1)[1]),
    )
    reports = [parse_location_report(path) for path in report_paths]
    actual = [item for item in reports if not item["empty"]]
    all_invoice_numbers = [number for item in actual for number in item["invoiceNumbers"]]
    duplicated_invoice_numbers = sorted(
        number for number, count in Counter(all_invoice_numbers).items() if count > 1
    )
    duplicate_report_numbers = sorted(
        number for number, count in Counter(item["reportNumber"] for item in reports).items()
        if number is not None and count > 1
    )
    report_summary = {
        "archiveFileCount": len(report_paths),
        "actualReportCount": len(actual),
        "emptyReportCount": len(reports) - len(actual),
        "salesCents": sum(item["salesCents"] or 0 for item in actual),
        "cashSalesCents": sum(item["cashSalesCents"] or 0 for item in actual),
        "cardSalesCents": sum(item["cardSalesCents"] or 0 for item in actual),
        "externalSalesCents": sum(item["externalSalesCents"] or 0 for item in actual),
        "voucherSalesCents": sum(item["voucherSalesCents"] or 0 for item in actual),
        "tipsCents": sum(item["tipTotalCents"] or 0 for item in actual),
        "cashTotalCents": sum(item["cashTotalCents"] or 0 for item in actual),
        "cardTotalCents": sum(item["cardTotalCents"] or 0 for item in actual),
        "externalTotalCents": sum(item["externalTotalCents"] or 0 for item in actual),
        "invoiceCount": len(all_invoice_numbers),
        "uniqueInvoiceCount": len(set(all_invoice_numbers)),
        "duplicateInvoiceNumbers": duplicated_invoice_numbers,
        "duplicateReportNumbers": duplicate_report_numbers,
        "reports": reports,
    }
    summary = {
        "version": 1,
        "company": "Robertino's Vinothek & Tapasbar",
        "companyKey": "Restaurant",
        "month": "2026-07",
        "status": "reviewed_sources_not_deployed",
        "matchingStatus": "waiting_for_complete_receipt_upload",
        "archive": {
            "filename": args.archive.name,
            "sha256": sha256(args.archive),
            "fileCount": len(report_paths),
        },
        "locationReports": report_summary,
        "sumupSalesReport": parse_sumup_sales_report(args.sales_report),
        "sumupAccount": parse_sumup_account(args.account_csv),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "output": str(args.output),
        "reportFiles": len(report_paths),
        "actualReports": len(actual),
        "emptyReports": len(reports) - len(actual),
        "locationSalesCents": report_summary["salesCents"],
        "sumupRevenueCents": summary["sumupSalesReport"]["revenueCents"],
        "accountRows": summary["sumupAccount"]["rowCount"],
        "duplicateInvoiceNumbers": duplicated_invoice_numbers,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
