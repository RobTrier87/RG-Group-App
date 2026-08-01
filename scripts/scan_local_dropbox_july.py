#!/usr/bin/env python3
"""Inventory a local Dropbox and identify July 2026 accounting documents.

The scanner is deliberately read-only. It extracts embedded text first and
uses the local macOS Vision helper only for image-only PDFs and image files.
It produces an auditable JSON inventory; it never writes to D1, R2 or Dropbox.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import unicodedata
import zipfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable
from xml.etree import ElementTree

from pypdf import PdfReader


PDF_EXTENSIONS = {".pdf"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".avif"}
TEXT_EXTENSIONS = {".txt", ".csv", ".html", ".xml", ".rtf"}
OFFICE_ZIP_EXTENSIONS = {".docx", ".xlsx", ".ods", ".odt", ".pages", ".numbers"}
ARCHIVE_EXTENSIONS = {".zip"}
SUPPORTED_EXTENSIONS = PDF_EXTENSIONS | IMAGE_EXTENSIONS | TEXT_EXTENSIONS | OFFICE_ZIP_EXTENSIONS | ARCHIVE_EXTENSIONS

GENERIC_PARENT_NAMES = {
    "2026-07",
    "rechnungen",
    "rechnungseingang",
    "offen_zu_pruefen",
    "upload belege",
    "upload belege bar robertino´s tapasbar",
    "upload berichte",
    "getmyinvoices",
    "dubletten_rufheld",
}

DATE_PATTERNS = (
    re.compile(r"(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.]([0-3]?\d)"),
    re.compile(r"([0-3]?\d)[-/.](0?[1-9]|1[0-2])[-/.](20\d{2})"),
)
MONTH_NAME_PATTERN = re.compile(
    r"(?i)([0-3]?\d)\.?\s+(januar|februar|maerz|märz|april|mai|juni|juli|"
    r"august|september|oktober|november|dezember|jan(?:uary)?|feb(?:ruary)?|"
    r"mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|"
    r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*,?\s*(20\d{2})"
)
MONTH_NAME_US_PATTERN = re.compile(
    r"(?i)(january|february|march|april|may|june|july|august|september|"
    r"october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)"
    r"\s+([0-3]?\d),?\s+(20\d{2})"
)
JULY_PATH_PATTERN = re.compile(
    r"(?i)(?:^|[/ _.-])(?:2026[/ _.-]?0?7|0?7[/ _.-]?2026|juli(?:[/ _.-]?2026)?|jul(?:y)?[/ _.-]?2026)(?:$|[/ _.-])"
)
INVOICE_PATTERN = re.compile(
    r"(?i)(rechnung\w*|r\s+e\s+c\s+h\s+n\s+u\s+n\s+g|invoice|credit note|gutschrift|"
    r"quittung|receipt|abrechnung|mahnung|zahlungsaufforderung)\b"
)
BANK_STATEMENT_PATTERN = re.compile(
    r"(?i)\b(kontoauszug|account statement|bank statement|umsatzanzeige|kontoumsaetze|"
    r"kontoumsätze|buchungstag|wertstellung|anfangssaldo|abschlusssaldo|kontostand)\b"
)
PAYMENT_REPORT_PATTERN = re.compile(
    r"(?i)\b(daily payments report|daily payout report|transaktionsbericht|"
    r"geschaeftsbericht|geschäftsbericht|payout report|payment report|kassenbuch)\b"
)
TOTAL_LINE_PATTERN = re.compile(
    r"(?i)(rechnungsbetrag|gesamtbetrag|grand total|amount due|total amount|"
    r"r\s+e\s+c\s+h\s+n\s+u\s+n\s+g\s+s\s+b\s+e\s+t\s+r\s+a\s+g|"
    r"zu zahlen|zahlbetrag|endbetrag|brutto|gesamt|summe|total)"
)
AMOUNT_PATTERN = re.compile(
    r"(?<!\d)(?:EUR|€)?\s*(-?\d{1,3}(?:[.\s]\d{3})*(?:,\d{2})|-?\d+(?:[.,]\d{2}))\s*(?:EUR|€)?(?!\d)",
    re.IGNORECASE,
)


def normalized(value: str) -> str:
    return unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii").lower()


def clean_text(value: str) -> str:
    return "\n".join(" ".join(line.replace("\x00", " ").split()) for line in value.splitlines() if line.strip())


def sha256_path(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def extract_pdf_text(source: Path | io.BytesIO) -> tuple[str, int, str | None]:
    try:
        reader = PdfReader(source, strict=False)
        pages = []
        for page in reader.pages:
            try:
                pages.append(page.extract_text() or "")
            except Exception:
                pages.append("")
        return clean_text("\n".join(pages)), len(reader.pages), None
    except Exception as error:
        return "", 0, f"{type(error).__name__}: {error}"


def run_vision_ocr(helper: Path, image: Path) -> tuple[str, str | None]:
    try:
        result = subprocess.run(
            [str(helper), str(image)],
            check=False,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except Exception as error:
        return "", f"{type(error).__name__}: {error}"
    if result.returncode:
        return "", result.stderr.strip() or f"Vision OCR exit {result.returncode}"
    return clean_text(result.stdout), None


def ocr_pdf_first_pages(path: Path, helper: Path, pdftoppm: Path, page_count: int) -> tuple[str, str | None]:
    page_limit = max(1, min(page_count or 2, 3))
    with tempfile.TemporaryDirectory(prefix="rg-dropbox-pdf-") as directory:
        prefix = Path(directory) / "page"
        result = subprocess.run(
            [
                str(pdftoppm),
                "-f",
                "1",
                "-l",
                str(page_limit),
                "-r",
                "170",
                "-jpeg",
                "-jpegopt",
                "quality=92",
                str(path),
                str(prefix),
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode:
            return "", result.stderr.strip() or f"pdftoppm exit {result.returncode}"
        text_parts = []
        errors = []
        for image in sorted(Path(directory).glob("page-*.jpg")):
            text, error = run_vision_ocr(helper, image)
            if text:
                text_parts.append(text)
            if error:
                errors.append(error)
        return clean_text("\n".join(text_parts)), "; ".join(errors) or None


def extract_xml_archive(path: Path) -> tuple[str, str | None]:
    try:
        with zipfile.ZipFile(path) as archive:
            parts = []
            for member in archive.infolist():
                if member.is_dir() or member.file_size > 25 * 1024 * 1024:
                    continue
                name = member.filename.lower()
                if not name.endswith((".xml", ".txt", ".csv", ".html", ".rtf")):
                    continue
                value = archive.read(member)
                decoded = value.decode("utf-8", errors="ignore")
                if name.endswith(".xml"):
                    decoded = re.sub(r"<[^>]+>", " ", decoded)
                parts.append(decoded)
            return clean_text("\n".join(parts)), None
    except Exception as error:
        return "", f"{type(error).__name__}: {error}"


def extract_text_file(path: Path) -> tuple[str, str | None]:
    try:
        return clean_text(path.read_text(encoding="utf-8", errors="ignore")), None
    except Exception as error:
        return "", f"{type(error).__name__}: {error}"


def parsed_dates(text: str) -> list[dict[str, str]]:
    values: list[dict[str, str]] = []
    seen: set[str] = set()
    lines = text.splitlines()
    for line_number, line in enumerate(lines):
        for pattern_index, pattern in enumerate(DATE_PATTERNS):
            for match in pattern.finditer(line):
                if pattern_index == 0:
                    year, month, day = match.groups()
                else:
                    day, month, year = match.groups()
                try:
                    iso = datetime(int(year), int(month), int(day)).date().isoformat()
                except ValueError:
                    continue
                key = f"{iso}|{line_number}"
                if key in seen:
                    continue
                seen.add(key)
                context = " ".join(lines[max(0, line_number - 1) : line_number + 2])[:500]
                values.append({"date": iso, "context": context})
        for match in MONTH_NAME_PATTERN.finditer(line):
            day, month_name, year = match.groups()
            month_key = normalized(month_name)[:3]
            month_number = {
                "jan": 1,
                "feb": 2,
                "mar": 3,
                "apr": 4,
                "mai": 5,
                "may": 5,
                "jun": 6,
                "jul": 7,
                "aug": 8,
                "sep": 9,
                "okt": 10,
                "oct": 10,
                "nov": 11,
                "dez": 12,
                "dec": 12,
            }.get(month_key)
            if not month_number:
                continue
            try:
                iso = datetime(int(year), month_number, int(day)).date().isoformat()
            except ValueError:
                continue
            key = f"{iso}|{line_number}|month"
            if key in seen:
                continue
            seen.add(key)
            context = " ".join(lines[max(0, line_number - 1) : line_number + 2])[:500]
            values.append({"date": iso, "context": context})
        for match in MONTH_NAME_US_PATTERN.finditer(line):
            month_name, day, year = match.groups()
            month_number = {
                "jan": 1,
                "feb": 2,
                "mar": 3,
                "apr": 4,
                "may": 5,
                "jun": 6,
                "jul": 7,
                "aug": 8,
                "sep": 9,
                "oct": 10,
                "nov": 11,
                "dec": 12,
            }.get(normalized(month_name)[:3])
            if not month_number:
                continue
            try:
                iso = datetime(int(year), month_number, int(day)).date().isoformat()
            except ValueError:
                continue
            key = f"{iso}|{line_number}|month-us"
            if key in seen:
                continue
            seen.add(key)
            context = " ".join(lines[max(0, line_number - 1) : line_number + 2])[:500]
            values.append({"date": iso, "context": context})
    return values


def parse_amount(raw: str) -> int | None:
    value = raw.strip().replace(" ", "")
    if "," in value:
        value = value.replace(".", "").replace(",", ".")
    elif value.count(".") > 1:
        value = value.replace(".", "")
    try:
        amount = float(value)
    except ValueError:
        return None
    if amount < 0 or amount > 10_000_000:
        return None
    return round(amount * 100)


def amount_candidates(text: str) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    lines = text.splitlines()
    for line_number, line in enumerate(lines):
        for match in AMOUNT_PATTERN.finditer(line):
            cents = parse_amount(match.group(1))
            if cents is None:
                continue
            prefix = line[max(0, match.start() - 140) : match.start()]
            suffix = line[match.end() : match.end() + 40]
            nearby = f"{prefix} {match.group(0)} {suffix}"
            total_weight = 8 if TOTAL_LINE_PATTERN.search(nearby) else 0
            currency_weight = 2 if re.search(r"(?i)(?:EUR|€)", nearby) else 0
            candidates.append(
                {
                    "cents": cents,
                    "score": total_weight + currency_weight,
                    "context": nearby[-500:],
                    "line": line_number + 1,
                    "column": match.start() + 1,
                }
            )
    candidates.sort(key=lambda item: (item["score"], item["line"], item["column"]), reverse=True)
    unique = []
    seen = set()
    for candidate in candidates:
        if candidate["cents"] in seen:
            continue
        seen.add(candidate["cents"])
        unique.append(candidate)
        if len(unique) >= 12:
            break
    return unique


def document_type(path_text: str, text: str) -> str | None:
    joined = f"{path_text}\n{text[:200_000]}"
    bank_hits = len(BANK_STATEMENT_PATTERN.findall(joined))
    payment_hits = len(PAYMENT_REPORT_PATTERN.findall(joined))
    invoice_hits = len(INVOICE_PATTERN.findall(joined))
    if bank_hits >= 2 or re.search(r"(?i)\b(kontoauszug|account statement|bank statement)\b", joined):
        return "bank_statement"
    if payment_hits and not invoice_hits:
        return "payment_report"
    if invoice_hits:
        return "invoice"
    return None


def company_suggestion(path_text: str, text: str) -> tuple[str | None, str]:
    joined = normalized(f"{path_text}\n{text[:100_000]}")
    matches = []
    if re.search(r"\b(city apartments trier|city appartements|kutzbachstrasse|kutzbachstr\.)\b", joined):
        matches.append("Apartments")
    if re.search(r"\b(robertino|tapasbar|vinothek)\b", joined):
        matches.append("Restaurant")
    if re.search(r"\b(patisserie|konditorei)\b", joined):
        matches.append("Patisserie")
    unique = sorted(set(matches))
    if len(unique) == 1:
        return unique[0], "Eindeutiger Unternehmenshinweis in Pfad oder Dokumenttext; Admin-Bestätigung bleibt erforderlich."
    if len(unique) > 1:
        return None, f"Widersprüchliche Unternehmenshinweise: {', '.join(unique)}."
    return None, "Kein eindeutiger Unternehmenshinweis."


def vendor_suggestion(path: Path, text: str) -> str | None:
    parent = path.parent.name.strip()
    if normalized(parent) not in {normalized(name) for name in GENERIC_PARENT_NAMES} and not re.fullmatch(r"20\d{2}[-_. ]\d{1,2}", parent):
        if 2 <= len(parent) <= 120:
            return parent
    for line in text.splitlines()[:18]:
        lower = normalized(line)
        if not 3 <= len(line) <= 120:
            continue
        if DATE_PATTERNS[0].search(line) or DATE_PATTERNS[1].search(line):
            continue
        if re.search(r"(?i)\b(rechnung|invoice|datum|kundennummer|steuer|ust|iban|seite)\b", lower):
            continue
        if sum(character.isalpha() for character in line) >= 4:
            return line[:120]
    return None


def path_priority(path: str) -> int:
    value = normalized(path)
    if "/archive/" in value and "/01_rechnungen/" in value and "/2026-07/" in value:
        return 50
    if "/archive/rechnungseingang/2026/2026-07/" in value:
        return 45
    if "/agent_chatgpt_verteiler_getmyinvoices_rohimport/2026-07/" in value:
        return 35
    if "/buchhaltung_upload_2026/" in value:
        return 30
    if "/offen_zu_pruefen/" in value:
        return 20
    return 10


def scan_zip_members(path: Path) -> tuple[list[dict[str, Any]], list[str]]:
    records = []
    errors = []
    try:
        with zipfile.ZipFile(path) as archive:
            total_read = 0
            for member in archive.infolist():
                if member.is_dir():
                    continue
                extension = Path(member.filename).suffix.lower()
                if extension not in PDF_EXTENSIONS | TEXT_EXTENSIONS | OFFICE_ZIP_EXTENSIONS:
                    continue
                if member.flag_bits & 0x1:
                    errors.append(f"Verschlüsselter ZIP-Eintrag: {member.filename}")
                    continue
                if member.file_size > 25 * 1024 * 1024 or total_read + member.file_size > 500 * 1024 * 1024:
                    errors.append(f"ZIP-Eintrag nicht ausgelesen (Größenlimit): {member.filename}")
                    continue
                value = archive.read(member)
                total_read += len(value)
                text = ""
                error = None
                if extension == ".pdf":
                    text, _, error = extract_pdf_text(io.BytesIO(value))
                elif extension in TEXT_EXTENSIONS:
                    text = clean_text(value.decode("utf-8", errors="ignore"))
                else:
                    try:
                        with zipfile.ZipFile(io.BytesIO(value)) as nested:
                            parts = []
                            for nested_member in nested.infolist():
                                if nested_member.is_dir() or nested_member.file_size > 10 * 1024 * 1024:
                                    continue
                                if nested_member.filename.lower().endswith((".xml", ".txt", ".csv")):
                                    parts.append(nested.read(nested_member).decode("utf-8", errors="ignore"))
                            text = clean_text(re.sub(r"<[^>]+>", " ", "\n".join(parts)))
                    except Exception as nested_error:
                        error = f"{type(nested_error).__name__}: {nested_error}"
                path_text = f"{path}!/{member.filename}"
                doc_type = document_type(path_text, text)
                dates = parsed_dates(text)
                july_content = any(item["date"].startswith("2026-07-") for item in dates)
                july_path = bool(JULY_PATH_PATTERN.search(path_text.replace(os.sep, "/")))
                if doc_type and (july_content or july_path):
                    records.append(
                        {
                            "path": path_text,
                            "source_path": str(path),
                            "archive_member": member.filename,
                            "extension": extension,
                            "sha256": sha256_bytes(value),
                            "size_bytes": len(value),
                            "document_type": doc_type,
                            "july_evidence": {
                                "content_date": july_content,
                                "path": july_path,
                                "mtime": False,
                            },
                            "dates": dates[:50],
                            "amount_candidates": amount_candidates(text),
                            "text_excerpt": text[:6000],
                            "text_length": len(text),
                            "company": company_suggestion(path_text, text)[0],
                            "company_reason": company_suggestion(path_text, text)[1],
                            "vendor": vendor_suggestion(Path(member.filename), text),
                            "technical_error": error,
                            "source_kind": "zip_member",
                            "path_priority": path_priority(path_text),
                        }
                    )
    except Exception as error:
        errors.append(f"{type(error).__name__}: {error}")
    return records, errors


def scan_file(path: Path, root: Path, helper: Path, pdftoppm: Path) -> tuple[dict[str, Any] | None, list[dict[str, Any]], list[str]]:
    extension = path.suffix.lower()
    relative = path.relative_to(root)
    path_text = str(relative)
    errors: list[str] = []
    zip_records: list[dict[str, Any]] = []
    text = ""
    pages = 0
    extraction_mode = "none"
    technical_error = None
    if extension in PDF_EXTENSIONS:
        text, pages, technical_error = extract_pdf_text(path)
        extraction_mode = "pdf_text"
        glyph_tokens = len(re.findall(r"/g[0-9A-Fa-f]{1,4}", text))
        if sum(character.isalnum() for character in text) < 40 or glyph_tokens > 20:
            ocr_text, ocr_error = ocr_pdf_first_pages(path, helper, pdftoppm, pages)
            if ocr_text:
                text = ocr_text
                extraction_mode = "pdf_vision_ocr"
            technical_error = technical_error or ocr_error
    elif extension in IMAGE_EXTENSIONS:
        text, technical_error = run_vision_ocr(helper, path)
        extraction_mode = "vision_ocr"
    elif extension in TEXT_EXTENSIONS:
        text, technical_error = extract_text_file(path)
        extraction_mode = "text"
    elif extension in OFFICE_ZIP_EXTENSIONS:
        text, technical_error = extract_xml_archive(path)
        extraction_mode = "office_xml"
    elif extension in ARCHIVE_EXTENSIONS:
        zip_records, errors = scan_zip_members(path)
        extraction_mode = "zip_inventory"

    stat = path.stat()
    mtime = datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc)
    july_mtime = datetime(2026, 7, 1, tzinfo=timezone.utc) <= mtime < datetime(2026, 8, 1, tzinfo=timezone.utc)
    dates = parsed_dates(text)
    july_content = any(item["date"].startswith("2026-07-") for item in dates)
    july_path = bool(JULY_PATH_PATTERN.search(path_text.replace(os.sep, "/")))
    doc_type = document_type(path_text, text)
    candidate = bool(doc_type and (july_content or july_path or july_mtime))
    record = None
    if candidate:
        company, company_reason = company_suggestion(path_text, text)
        record = {
            "path": str(path),
            "relative_path": path_text,
            "extension": extension,
            "sha256": sha256_path(path),
            "size_bytes": stat.st_size,
            "modified_at": mtime.isoformat(),
            "document_type": doc_type,
            "july_evidence": {
                "content_date": july_content,
                "path": july_path,
                "mtime": july_mtime,
            },
            "dates": dates[:50],
            "amount_candidates": amount_candidates(text),
            "text_excerpt": text[:6000],
            "text_length": len(text),
            "page_count": pages,
            "extraction_mode": extraction_mode,
            "company": company,
            "company_reason": company_reason,
            "vendor": vendor_suggestion(path, text),
            "technical_error": technical_error,
            "source_kind": "file",
            "path_priority": path_priority(path_text),
        }
    return record, zip_records, errors


def choose_primary_date(record: dict[str, Any]) -> str | None:
    july_dates = [item["date"] for item in record["dates"] if item["date"].startswith("2026-07-")]
    return july_dates[0] if july_dates else None


def finalize(records: list[dict[str, Any]]) -> None:
    by_hash: dict[str, list[dict[str, Any]]] = {}
    for record in records:
        by_hash.setdefault(record["sha256"], []).append(record)
    for group in by_hash.values():
        group.sort(key=lambda item: (item["path_priority"], item["text_length"]), reverse=True)
        canonical = group[0]["path"]
        for index, record in enumerate(group):
            record["duplicate_of"] = None if index == 0 else canonical
            record["duplicate_count"] = len(group)
            record["receipt_date"] = choose_primary_date(record)
            confirmed_amounts = [candidate for candidate in record["amount_candidates"] if candidate["score"] >= 5]
            record["gross_amount_cents"] = confirmed_amounts[0]["cents"] if confirmed_amounts else None
            if record["duplicate_of"]:
                record["import_recommendation"] = "skip_duplicate"
            elif record["document_type"] == "bank_statement":
                record["import_recommendation"] = "statement_review"
            elif record["document_type"] == "payment_report":
                record["import_recommendation"] = "financial_report_review"
            elif (
                record["document_type"] == "invoice"
                and record["july_evidence"]["content_date"]
                and record["receipt_date"]
                and record["gross_amount_cents"] is not None
                and record["company"]
                and not record["technical_error"]
            ):
                record["import_recommendation"] = "admin_confirm_then_import"
            else:
                record["import_recommendation"] = "admin_review"


def write_checkpoint(output: Path, scanned: int, total: int, records: list[dict[str, Any]], running: bool) -> None:
    counts = Counter(record["document_type"] for record in records)
    checkpoint = {
        "running": running,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "scanned_files": scanned,
        "total_files": total,
        "candidate_records": len(records),
        "document_type_counts": dict(sorted(counts.items())),
    }
    checkpoint_path = output.with_suffix(".checkpoint.json")
    checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
    checkpoint_path.write_text(json.dumps(checkpoint, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ocr-helper", type=Path, required=True)
    parser.add_argument("--pdftoppm", type=Path, required=True)
    parser.add_argument("--limit", type=int)
    arguments = parser.parse_args()
    root = arguments.root.expanduser().resolve()
    files = [
        path
        for path in root.rglob("*")
        if path.is_file()
        and path.suffix.lower() in SUPPORTED_EXTENSIONS
        and ".dropbox.cache" not in path.parts
        and not any(part.startswith(".") for part in path.relative_to(root).parts)
    ]
    files.sort()
    if arguments.limit:
        files = files[: arguments.limit]

    records: list[dict[str, Any]] = []
    technical_issues: list[dict[str, str]] = []
    scanned_by_extension: Counter[str] = Counter()
    for index, path in enumerate(files, 1):
        scanned_by_extension[path.suffix.lower()] += 1
        try:
            record, zip_records, errors = scan_file(path, root, arguments.ocr_helper, arguments.pdftoppm)
            if record:
                records.append(record)
            records.extend(zip_records)
            for error in errors:
                technical_issues.append({"path": str(path), "error": error})
        except Exception as error:
            technical_issues.append({"path": str(path), "error": f"{type(error).__name__}: {error}"})
        if index % 100 == 0:
            write_checkpoint(arguments.output, index, len(files), records, True)
            provisional = Counter(record["document_type"] for record in records)
            print(
                f"scanned={index}/{len(files)} candidates={len(records)} "
                f"invoices={provisional.get('invoice', 0)} "
                f"bank_statements={provisional.get('bank_statement', 0)} "
                f"payment_reports={provisional.get('payment_report', 0)}",
                flush=True,
            )

    finalize(records)
    recommendation_counts = Counter(record["import_recommendation"] for record in records)
    document_counts = Counter(record["document_type"] for record in records)
    result = {
        "root": str(root),
        "scan_started_for_month": "2026-07",
        "scanned_files": len(files),
        "scanned_by_extension": dict(sorted(scanned_by_extension.items())),
        "candidate_records": len(records),
        "document_type_counts": dict(sorted(document_counts.items())),
        "recommendation_counts": dict(sorted(recommendation_counts.items())),
        "technical_issue_count": len(technical_issues),
        "technical_issues": technical_issues,
        "records": sorted(
            records,
            key=lambda item: (
                item["document_type"],
                item.get("receipt_date") or "",
                item["path"],
            ),
        ),
    }
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    arguments.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    write_checkpoint(arguments.output, len(files), len(files), records, False)
    print(json.dumps({key: result[key] for key in ("scanned_files", "candidate_records", "document_type_counts", "recommendation_counts", "technical_issue_count")}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
