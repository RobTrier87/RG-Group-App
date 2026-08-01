import { unzipSync } from "fflate";

export const BULK_MAX_FILES = 80;
export const BULK_MAX_SINGLE_BYTES = 25 * 1024 * 1024;
export const BULK_MAX_TOTAL_BYTES = 250 * 1024 * 1024;
export const BULK_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
export const BULK_MAX_COMPRESSION_RATIO = 50;
export const BULK_MAX_ARCHIVE_ENTRIES = BULK_MAX_FILES + 20;

const supportedExtensions = new Set(["pdf", "jpg", "jpeg", "png", "heic", "heif", "webp"]);
const executableExtensions = new Set([
  "app", "bat", "bin", "cmd", "com", "dll", "dmg", "exe", "hta", "jar", "js", "jse", "lnk", "msi", "pkg", "ps1", "scr", "sh", "vbs", "wsf",
]);

export type SafeArchiveEntry = {
  file: File;
  archivePath: string;
  compressedBytes: number;
  uncompressedBytes: number;
};

export type SafeArchiveResult = {
  entries: SafeArchiveEntry[];
  warnings: string[];
  totalUncompressedBytes: number;
};

type ZipEntry = {
  rawName: string;
  safePath: string;
  compressedBytes: number;
  uncompressedBytes: number;
  compressionMethod: number;
  directory: boolean;
  metadata: boolean;
};

const extension = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";
const basename = (path: string) => path.split("/").filter(Boolean).pop() ?? "beleg";
const u16 = (view: DataView, offset: number) => view.getUint16(offset, true);
const u32 = (view: DataView, offset: number) => view.getUint32(offset, true);

function decodeName(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Das ZIP enthält einen ungültig codierten Dateinamen.");
  }
}

function safeArchivePath(rawName: string) {
  const path = rawName.replace(/\\/g, "/").normalize("NFC");
  if (!path || path.includes("\0") || path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    throw new Error("Das ZIP enthält einen absoluten oder ungültigen Dateipfad.");
  }
  const parts = path.split("/");
  if (parts.some((part) => part === ".." || part === "." || !part)) {
    if (path.endsWith("/") && parts.at(-1) === "") parts.pop();
    if (parts.some((part) => part === ".." || part === "." || !part)) throw new Error(`Unsicherer ZIP-Pfad abgelehnt: ${path}`);
  }
  return parts.join("/");
}

function isMetadataPath(path: string) {
  const lower = path.toLowerCase();
  return lower === ".ds_store" || lower.endsWith("/.ds_store") || lower.startsWith("__macosx/") || basename(lower).startsWith("._");
}

function emptyFileMessage(paths: string[]) {
  const visible = paths.slice(0, 12).map((path) => `„${path}“`).join(", ");
  const remainder = paths.length > 12 ? `; außerdem ${paths.length - 12} weitere` : "";
  return `${paths.length} leere Placeholder-Datei${paths.length === 1 ? "" : "en"} (0 Byte) gefunden: ${visible}${remainder}. Bitte den Ordner mit vollständig lokal geladenen Originaldateien neu als ZIP exportieren.`;
}

function inspectCentralDirectory(bytes: Uint8Array) {
  if (bytes.byteLength < 22) throw new Error("Das ZIP ist leer oder unvollständig.");
  if (bytes.byteLength > BULK_MAX_ARCHIVE_BYTES) throw new Error("Ein ZIP darf höchstens 100 MB groß sein.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimum = Math.max(0, bytes.byteLength - 65_557);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= minimum; offset -= 1) {
    if (u32(view, offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error("Das ZIP hat kein gültiges Zentralverzeichnis.");
  const disk = u16(view, eocd + 4);
  const centralDisk = u16(view, eocd + 6);
  const diskEntries = u16(view, eocd + 8);
  const totalEntries = u16(view, eocd + 10);
  const centralSize = u32(view, eocd + 12);
  const centralOffset = u32(view, eocd + 16);
  const commentLength = u16(view, eocd + 20);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) throw new Error("Mehrteilige ZIP-Archive werden nicht unterstützt.");
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw new Error("ZIP64-Archive werden aus Sicherheitsgründen nicht unterstützt.");
  if (eocd + 22 + commentLength !== bytes.byteLength || centralOffset > eocd || centralSize > eocd - centralOffset) {
    throw new Error("Das ZIP-Zentralverzeichnis ist ungültig oder liegt außerhalb des Archivs.");
  }
  if (totalEntries > BULK_MAX_ARCHIVE_ENTRIES) {
    throw new Error(`Das ZIP enthält ${totalEntries} Einträge; erlaubt sind höchstens ${BULK_MAX_ARCHIVE_ENTRIES} Einträge einschließlich Ordner- und Metadaten.`);
  }

  const entries: ZipEntry[] = [];
  const seenPaths = new Set<string>();
  const emptyDocuments: string[] = [];
  let cursor = centralOffset;
  let totalUncompressedBytes = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > bytes.byteLength || u32(view, cursor) !== 0x02014b50) throw new Error("Das ZIP-Zentralverzeichnis ist beschädigt.");
    const flags = u16(view, cursor + 8);
    const compressionMethod = u16(view, cursor + 10);
    const compressedBytes = u32(view, cursor + 20);
    const uncompressedBytes = u32(view, cursor + 24);
    const nameLength = u16(view, cursor + 28);
    const extraLength = u16(view, cursor + 30);
    const commentLength = u16(view, cursor + 32);
    const externalAttributes = u32(view, cursor + 38);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (end > bytes.byteLength || !nameLength) throw new Error("Das ZIP enthält einen ungültigen Eintrag.");
    if ((flags & 0x1) !== 0) throw new Error("Passwortgeschützte ZIP-Dateien werden nicht unterstützt.");
    if (![0, 8].includes(compressionMethod)) throw new Error("Das ZIP verwendet eine nicht erlaubte Kompressionsmethode.");
    const rawName = decodeName(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const safePath = safeArchivePath(rawName);
    const unixMode = externalAttributes >>> 16;
    if ((unixMode & 0o170000) === 0o120000) throw new Error(`Symbolischer Link im ZIP abgelehnt: ${safePath}`);
    const directory = rawName.endsWith("/") || (unixMode & 0o170000) === 0o040000;
    const metadata = isMetadataPath(safePath);
    if (!directory) {
      if (seenPaths.has(safePath.toLowerCase())) throw new Error(`Doppelter Dateipfad im ZIP: ${safePath}`);
      seenPaths.add(safePath.toLowerCase());
      const ext = extension(safePath);
      if (!metadata && (ext === "zip" || ext === "7z" || ext === "rar" || ext === "tar" || ext === "gz")) throw new Error(`Verschachteltes Archiv abgelehnt: ${safePath}`);
      if (!metadata && executableExtensions.has(ext)) throw new Error(`Ausführbare Datei im ZIP abgelehnt: ${safePath}`);
      if (!metadata && !supportedExtensions.has(ext)) throw new Error(`Unbekannter Dateityp im ZIP abgelehnt: ${safePath}`);
      if (!metadata && uncompressedBytes === 0) emptyDocuments.push(safePath);
      if (uncompressedBytes > BULK_MAX_SINGLE_BYTES) throw new Error(`Datei im ZIP ist größer als 25 MB: ${safePath}`);
      totalUncompressedBytes += uncompressedBytes;
      if (totalUncompressedBytes > BULK_MAX_TOTAL_BYTES) throw new Error("Das ZIP würde entpackt mehr als 250 MB belegen.");
      if (uncompressedBytes > 0) {
        const ratio = compressedBytes === 0 ? Number.POSITIVE_INFINITY : uncompressedBytes / compressedBytes;
        if (ratio > BULK_MAX_COMPRESSION_RATIO) throw new Error(`Verdächtiges Kompressionsverhältnis im ZIP: ${safePath}`);
      }
    }
    entries.push({ rawName, safePath, compressedBytes, uncompressedBytes, compressionMethod, directory, metadata });
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) throw new Error("Das ZIP-Zentralverzeichnis hat eine unerwartete Länge.");
  if (emptyDocuments.length) throw new Error(emptyFileMessage(emptyDocuments));
  const documents = entries.filter((entry) => !entry.directory && !entry.metadata);
  if (!documents.length) throw new Error("Das ZIP enthält keine unterstützten Belege.");
  if (documents.length > BULK_MAX_FILES) throw new Error(`Das ZIP enthält ${documents.length} Belegdateien; ein Batch darf höchstens ${BULK_MAX_FILES} Belege enthalten.`);
  return { entries, documents, totalUncompressedBytes };
}

export function inspectReceiptZip(bytes: Uint8Array) {
  const { documents, entries, totalUncompressedBytes } = inspectCentralDirectory(bytes);
  return {
    documents: documents.map(({ safePath, compressedBytes, uncompressedBytes, compressionMethod }) => ({ safePath, compressedBytes, uncompressedBytes, compressionMethod })),
    warnings: entries.filter((entry) => entry.metadata && !entry.directory).map((entry) => `ZIP-Metadatei bewusst ignoriert: ${entry.safePath}`),
    totalUncompressedBytes,
  };
}

export async function extractReceiptZip(file: File): Promise<SafeArchiveResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const inspected = inspectCentralDirectory(bytes);
  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(bytes);
  } catch {
    throw new Error(`„${file.name}“ konnte nicht sicher entpackt werden.`);
  }
  const entries = inspected.documents.map((entry) => {
    const content = extracted[entry.rawName] ?? extracted[entry.safePath];
    if (!content || content.byteLength !== entry.uncompressedBytes) throw new Error(`ZIP-Datei wurde nicht vollständig entpackt: ${entry.safePath}`);
    return {
      file: new File([Uint8Array.from(content).buffer], basename(entry.safePath), { type: mediaType(entry.safePath) }),
      archivePath: entry.safePath,
      compressedBytes: entry.compressedBytes,
      uncompressedBytes: entry.uncompressedBytes,
    };
  });
  return {
    entries,
    warnings: inspected.entries.filter((entry) => entry.metadata && !entry.directory).map((entry) => `ZIP-Metadatei bewusst ignoriert: ${entry.safePath}`),
    totalUncompressedBytes: inspected.totalUncompressedBytes,
  };
}

export function isReceiptArchive(file: Pick<File, "name" | "type">) {
  return extension(file.name) === "zip" || file.type.toLowerCase() === "application/zip" || file.type.toLowerCase() === "application/x-zip-compressed";
}

export function mediaType(name: string) {
  return ({ pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", heif: "image/heif", webp: "image/webp" } as Record<string, string>)[extension(name)] ?? "application/octet-stream";
}

export function isSupportedBulkDocument(file: Pick<File, "name" | "type" | "size">) {
  return file.size > 0 && file.size <= BULK_MAX_SINGLE_BYTES && supportedExtensions.has(extension(file.name));
}

export function sortBulkReviewItems<T extends { receiptDate: string | null; position: number }>(items: T[]) {
  return [...items].sort((left, right) => {
    if (left.receiptDate && right.receiptDate && left.receiptDate !== right.receiptDate) return right.receiptDate.localeCompare(left.receiptDate);
    if (left.receiptDate && !right.receiptDate) return -1;
    if (!left.receiptDate && right.receiptDate) return 1;
    return left.position - right.position;
  });
}
