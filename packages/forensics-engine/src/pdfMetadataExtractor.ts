/**
 * @file pdfMetadataExtractor.ts
 * @package @verisphere/forensics-engine
 * @purpose Deep PDF metadata & structural forensics extractor:
 *          1. Legacy /Info dictionary (via pdf-parse + raw trailer fallback)
 *          2. XMP XML metadata stream (CreatorTool, Producer, CreateDate, ModifyDate, DocumentID vs InstanceID, History)
 *          3. Binary structural tampering indicators:
 *             - Incremental update / revision count (%%EOF count & /Prev xref pointers)
 *             - ISO 32000-1 trailer /ID [id1 id2] mismatch (proves post-creation modification)
 *             - Injected editing annotations (/FreeText, /Stamp, /Square, /Redact, /Ink)
 *             - Multiple page /Contents streams (overlay layer injection)
 *             - Known PDF / image editor byte signatures
 *          4. Extracted text for candidate name cross-checking
 */

import { PDFParse } from "pdf-parse";
import * as crypto from "crypto";
import { PdfMetadata } from "@verisphere/shared-types";

// Strict list of consumer/manual PDF & image editing tools (excludes server-side certificate generators like MuPDF/iText/ReportLab/FPDF)
const KNOWN_EDITOR_SIGNATURES = [
  "canva",
  "photoshop",
  "illustrator",
  "gimp",
  "figma",
  "coreldraw",
  "inkscape",
  "pixlr",
  "picsart",
  "affinity",
  "ilovepdf",
  "sejda",
  "smallpdf",
  "pdf24",
  "pdfescape",
  "pdf2go",
  "sodapdf",
  "soda pdf",
  "pdffiller",
  "docfly",
  "dochub",
  "pdfcandy",
  "deftpdf",
  "nitro pdf",
  "foxit",
  "pdf-xchange",
  "wondershare",
  "pdfelement",
  "xodo",
  "kami",
  "camscanner",
  "libreoffice",
  "openoffice",
  "wps office",
  "lightpdf",
  "hipdf",
  "avepdf",
  "updf",
];

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesWordBoundary(text: string, token: string): boolean {
  const re = new RegExp(`(?<![a-z0-9])${escapeRegex(token)}(?![a-z0-9])`, "i");
  return re.test(text);
}

function parsePdfDateString(raw?: string): Date | undefined {
  if (!raw) return undefined;
  // Standard PDF date: D:YYYYMMDDHHmmSS...
  const m = raw.match(/D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
  if (m) {
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2] || "01", 10) - 1;
    const day = parseInt(m[3] || "01", 10);
    const hour = parseInt(m[4] || "00", 10);
    const min = parseInt(m[5] || "00", 10);
    const sec = parseInt(m[6] || "00", 10);
    const d = new Date(Date.UTC(year, month, day, hour, min, sec));
    return isNaN(d.getTime()) ? undefined : d;
  }
  const iso = new Date(raw);
  return isNaN(iso.getTime()) ? undefined : iso;
}

function extractXmlTag(xml: string, tagPattern: string): string | undefined {
  // Matches either <ns:Tag>value</ns:Tag> or ns:Tag="value"
  const elemRe = new RegExp(`<${tagPattern}[^>]*>([^<]+)</${tagPattern}>`, "i");
  const elemMatch = xml.match(elemRe);
  if (elemMatch && elemMatch[1].trim()) return elemMatch[1].trim();

  const attrRe = new RegExp(`${tagPattern}\\s*=\\s*"([^"]+)"`, "i");
  const attrMatch = xml.match(attrRe);
  if (attrMatch && attrMatch[1].trim()) return attrMatch[1].trim();

  return undefined;
}

function decodePdfLiteral(val: string): string {
  return val
    .replace(/\\([()\\])/g, "$1")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .trim();
}

export async function extractPdfMetadata(pdfBuffer: Buffer): Promise<PdfMetadata> {
  if (!pdfBuffer || pdfBuffer.length === 0) {
    throw new Error("Invalid input: pdfBuffer is empty or undefined.");
  }

  try {
    const sha256Hash = crypto.createHash("sha256").update(pdfBuffer).digest("hex");
    const fileSize = pdfBuffer.length;

    // 1. Standard pdf-parse extraction (use copied Uint8Arrays to avoid detached ArrayBuffer races)
    const infoParser = new PDFParse({ data: new Uint8Array(pdfBuffer) });
    const infoResult = await infoParser.getInfo();
    const info = infoResult.info || {};
    const dateNode = infoResult.getDateNode();
    const pageCount = infoResult.total || 1;
    const pdfVersion = info.PDFFormatVersion || "unknown";
    await infoParser.destroy();

    let extractedText = "";
    try {
      const textParser = new PDFParse({ data: new Uint8Array(pdfBuffer) });
      const textResult = await textParser.getText();
      extractedText = (textResult.text || "").replace(/\s+/g, " ").trim().slice(0, 4000);
      await textParser.destroy();
    } catch {
      extractedText = "";
    }

    // 2. Deep binary / structural inspection on raw PDF bytes
    const rawStr = pdfBuffer.toString("latin1");

    // 2a. Raw /Info dictionary fallback (picks up fields even in trailing incremental updates)
    const rawCreatorMatches = Array.from(rawStr.matchAll(/\/Creator\s*\(([^)]{1,200})\)/g)).map((m) =>
      decodePdfLiteral(m[1])
    );
    const rawProducerMatches = Array.from(rawStr.matchAll(/\/Producer\s*\(([^)]{1,200})\)/g)).map((m) =>
      decodePdfLiteral(m[1])
    );
    const rawCreationMatch = rawStr.match(/\/CreationDate\s*\((D:[^)]{4,40})\)/);
    const rawModMatches = Array.from(rawStr.matchAll(/\/ModDate\s*\((D:[^)]{4,40})\)/g)).map((m) => m[1]);

    // 2b. XMP XML metadata stream extraction
    let xmpCreatorTool: string | undefined;
    let xmpProducer: string | undefined;
    let xmpCreateDate: Date | undefined;
    let xmpModifyDate: Date | undefined;
    let xmpDocumentId: string | undefined;
    let xmpInstanceId: string | undefined;
    const xmpHistoryActions: string[] = [];

    const xmpMatch = rawStr.match(/<x:xmpmeta[\s\S]*?<\/x:xmpmeta>/i);
    if (xmpMatch) {
      const xmp = xmpMatch[0];
      xmpCreatorTool = extractXmlTag(xmp, "xmp:CreatorTool");
      xmpProducer = extractXmlTag(xmp, "pdf:Producer");
      xmpCreateDate = parsePdfDateString(extractXmlTag(xmp, "xmp:CreateDate"));
      xmpModifyDate = parsePdfDateString(extractXmlTag(xmp, "xmp:ModifyDate"));
      xmpDocumentId =
        extractXmlTag(xmp, "xmpMM:DocumentID") || extractXmlTag(xmp, "xmpMM:OriginalDocumentID");
      xmpInstanceId = extractXmlTag(xmp, "xmpMM:InstanceID");

      for (const hm of xmp.matchAll(/stEvt:action(?:\s*=\s*"([^"]+)"|>([^<]+)<)/gi)) {
        const act = (hm[1] || hm[2] || "").trim().toLowerCase();
        if (act && !xmpHistoryActions.includes(act)) {
          xmpHistoryActions.push(act);
        }
      }
    }

    // 2c. Incremental update / revision chain detection
    const eofMatches = rawStr.match(/%%EOF/g) || [];
    const eofCount = eofMatches.length;
    const hasPrevPointer = /\/Prev\s+\d+/.test(rawStr);
    // Note: Linearized PDFs have /Linearized + 2 %%EOF without /Prev modification; check carefully
    const isLinearized = /\/Linearized\s+\d/.test(rawStr.slice(0, 1024));
    const hasIncrementalUpdate = hasPrevPointer || (!isLinearized && eofCount > 1) || (isLinearized && eofCount > 2);

    // 2d. ISO 32000-1 Trailer /ID [ <permanentId> <modifiedId> ] comparison
    let trailerIdsDiffer = false;
    const idMatches = Array.from(
      rawStr.matchAll(/\/ID\s*\[\s*<([0-9a-fA-F]{8,})>\s*<([0-9a-fA-F]{8,})>\s*\]/g)
    );
    for (const m of idMatches) {
      if (m[1].toLowerCase() !== m[2].toLowerCase()) {
        trailerIdsDiffer = true;
        break;
      }
    }
    // Also check parenthesized string /ID [(...) (...)]
    if (!trailerIdsDiffer) {
      const parenIdMatches = Array.from(
        rawStr.matchAll(/\/ID\s*\[\s*\(([^)]{4,})\)\s*\(([^)]{4,})\)\s*\]/g)
      );
      for (const m of parenIdMatches) {
        if (m[1] !== m[2]) {
          trailerIdsDiffer = true;
          break;
        }
      }
    }

    // 2e. Suspicious editing / overlay annotations (/FreeText, /Stamp, /Square, /Redact, /Ink)
    const annotSet = new Set<string>();
    for (const am of rawStr.matchAll(/\/Subtype\s*\/(FreeText|Stamp|Square|Ink|Redact|Polygon|Caret)\b/g)) {
      annotSet.add(am[1]);
    }
    const suspiciousAnnotations = Array.from(annotSet);

    // 2f. Multiple content streams on a single page (overlay drawing/text injection)
    const hasMultipleContentStreams = /\/Contents\s*\[\s*(?:\d+\s+\d+\s+R\s*){2,}\]/.test(rawStr);

    // 2g. Editor signature scan across metadata, XMP, and raw PDF structural regions
    // Scan first 16 KB, last 32 KB (incremental updates & trailers live at the end!), and XMP
    const scanText = [
      info.Creator || "",
      info.Producer || "",
      rawCreatorMatches.join(" "),
      rawProducerMatches.join(" "),
      xmpCreatorTool || "",
      xmpProducer || "",
      xmpMatch ? xmpMatch[0] : "",
      rawStr.slice(0, 16384),
      rawStr.slice(Math.max(0, rawStr.length - 32768)),
    ]
      .join("\n")
      .toLowerCase();

    const rawEditorSignatures = KNOWN_EDITOR_SIGNATURES.filter((sig) =>
      matchesWordBoundary(scanText, sig)
    );

    // Merge best available metadata values
    const title = info.Title || info.title || undefined;
    const author = info.Author || info.author || undefined;
    const creator =
      info.Creator ||
      info.creator ||
      rawCreatorMatches[rawCreatorMatches.length - 1] ||
      xmpCreatorTool ||
      undefined;
    const producer =
      info.Producer ||
      info.producer ||
      rawProducerMatches[rawProducerMatches.length - 1] ||
      xmpProducer ||
      undefined;
    const creationDate =
      dateNode.CreationDate || parsePdfDateString(rawCreationMatch?.[1]) || xmpCreateDate || undefined;
    const modificationDate =
      dateNode.ModDate ||
      parsePdfDateString(rawModMatches[rawModMatches.length - 1]) ||
      xmpModifyDate ||
      undefined;

    return {
      title,
      author,
      producer,
      creator,
      creationDate,
      modificationDate,
      pageCount,
      pdfVersion,
      sha256Hash,
      fileSize,
      xmpCreatorTool,
      xmpProducer,
      xmpCreateDate,
      xmpModifyDate,
      xmpDocumentId,
      xmpInstanceId,
      xmpHistoryActions,
      eofCount,
      hasIncrementalUpdate,
      trailerIdsDiffer,
      suspiciousAnnotations,
      hasMultipleContentStreams,
      rawEditorSignatures,
      extractedText,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown extraction error";
    throw new Error(`Failed to extract PDF metadata: ${message}`);
  }
}
