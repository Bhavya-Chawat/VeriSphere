/**
 * @file metadataRules.ts
 * @package @verisphere/forensics-engine
 * @purpose High-precision PDF certificate forensic rules that catch real manual/editor tampering
 *          while avoiding false positives on legitimate server-generated template certificates
 *          (e.g., NPTEL via MuPDF, Coursera via ReportLab/iText, AWS/Google automated PDFs).
 */

import { PdfMetadata, ForensicFinding, Severity } from "@verisphere/shared-types";

const CONSUMER_EDITOR_TOOLS = [
  "canva", "photoshop", "illustrator", "gimp", "figma", "coreldraw", "inkscape", "pixlr", "picsart", "affinity",
  "ilovepdf", "sejda", "smallpdf", "pdf24", "pdfescape", "pdf2go", "sodapdf", "soda pdf", "pdffiller",
  "docfly", "dochub", "pdfcandy", "deftpdf", "nitro", "foxit", "pdf-xchange", "wondershare", "pdfelement",
  "xodo", "kami", "camscanner", "lightpdf", "hipdf", "avepdf", "updf", "wps office", "libreoffice", "openoffice",
];

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesWholeToken(text: string, token: string): boolean {
  const re = new RegExp(`(?<![a-z0-9])${escapeRegex(token)}(?![a-z0-9])`, "i");
  return re.test(text);
}

export function checkMetadataRules(metadata: PdfMetadata): ForensicFinding[] {
  const findings: ForensicFinding[] = [];

  // Rule 1: Known Consumer PDF / Image Editing Software Signature (word-boundary match so "updf" NEVER matches "MuPDF")
  const metaSearchText = [
    metadata.creator || "",
    metadata.producer || "",
    metadata.xmpCreatorTool || "",
    metadata.xmpProducer || "",
  ].join(" ");

  const detectedEditors = new Set<string>(metadata.rawEditorSignatures || []);
  for (const sw of CONSUMER_EDITOR_TOOLS) {
    if (matchesWholeToken(metaSearchText, sw)) {
      detectedEditors.add(sw);
    }
  }

  const hasSuspiciousEditor = detectedEditors.size > 0;
  if (hasSuspiciousEditor) {
    const list = Array.from(detectedEditors);
    findings.push({
      rule: "SUSPICIOUS_EDITOR_SIGNATURE",
      category: "SUSPICIOUS_PROVIDER",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: `Certificate was created or modified using PDF/image editing software (${list.join(", ")}), strongly indicating manual alteration.`,
      evidence: `Detected editor signature(s): ${list.join(", ")} (Creator: "${metadata.creator || "none"}", Producer: "${metadata.producer || "none"}", XMP: "${metadata.xmpCreatorTool || "none"}")`,
    });
  }

  // Rule 2: Incremental PDF Update / Multiple Revisions (%%EOF > 1 or /Prev xref pointer)
  const hasIncrementalUpdate = Boolean(metadata.hasIncrementalUpdate);
  if (hasIncrementalUpdate) {
    findings.push({
      rule: "INCREMENTAL_UPDATE_DETECTED",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: `PDF contains ${metadata.eofCount || 2} incremental revisions (%%EOF / /Prev chain), indicating content was appended or edited after initial issuance.`,
      evidence: `Found ${metadata.eofCount || 2} %%EOF markers with incremental cross-reference chain (/Prev). Authentic issued certificates are written in a single revision.`,
    });
  }

  // Rule 3: XMP DocumentID vs InstanceID Mismatch or Edit History
  const hasXmpIdMismatch = Boolean(
    metadata.xmpDocumentId &&
      metadata.xmpInstanceId &&
      metadata.xmpDocumentId !== metadata.xmpInstanceId
  );
  const editActions = (metadata.xmpHistoryActions || []).filter((a) =>
    ["saved", "edited", "modified", "converted", "derived"].includes(a)
  );
  const hasXmpEdits = hasXmpIdMismatch || editActions.length > 0;
  if (hasXmpEdits) {
    findings.push({
      rule: "XMP_EDIT_HISTORY_DETECTED",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: "Embedded XMP metadata shows post-creation edit history or a changed InstanceID.",
      evidence: `XMP DocumentID=${metadata.xmpDocumentId || "n/a"}, InstanceID=${metadata.xmpInstanceId || "n/a"}, History actions=[${editActions.join(", ")}]`,
    });
  }

  // Rule 4: Injected Overlay Annotations (/FreeText, /Stamp, /Square, /Redact, /Ink)
  const hasOverlayAnnotations =
    Array.isArray(metadata.suspiciousAnnotations) && metadata.suspiciousAnnotations.length > 0;
  if (hasOverlayAnnotations) {
    findings.push({
      rule: "OVERLAY_ANNOTATION_DETECTED",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: `Detected injected PDF editing annotations (${metadata.suspiciousAnnotations!.join(", ")}), commonly used to cover and overwrite text on certificates.`,
      evidence: `Found PDF annotation subtype(s): ${metadata.suspiciousAnnotations!.join(", ")}`,
    });
  }

  // Rule 5: Creation vs Modification Date Anomaly
  const cDate = metadata.creationDate || metadata.xmpCreateDate;
  const mDate = metadata.modificationDate || metadata.xmpModifyDate;
  let hasDateTampering = false;

  if (cDate && mDate && !isNaN(cDate.getTime()) && !isNaN(mDate.getTime())) {
    const diffMs = mDate.getTime() - cDate.getTime();
    const diffMinutes = diffMs / (1000 * 60);
    const diffDays = diffMs / (1000 * 60 * 60 * 24);

    if (diffMs < -60_000) {
      hasDateTampering = true;
      findings.push({
        rule: "BACKDATED_MODIFICATION_TIMESTAMP",
        category: "TIMELINE_ANOMALY",
        severity: Severity.CRITICAL,
        isAnomaly: true,
        description: "PDF modification timestamp predates its creation timestamp, indicating clock tampering or manual metadata manipulation.",
        evidence: `CreationDate=${cDate.toISOString()}, ModDate=${mDate.toISOString()}`,
      });
    } else if (diffDays > 1) {
      hasDateTampering = true;
      findings.push({
        rule: "POST_ISSUANCE_MODIFICATION_DATE",
        category: "METADATA_MISMATCH",
        severity: Severity.HIGH,
        isAnomaly: true,
        description: `Certificate was modified ${Math.round(diffDays)} day(s) after original creation, indicating post-issuance tampering.`,
        evidence: `CreationDate=${cDate.toISOString()}, ModDate=${mDate.toISOString()}`,
      });
    } else if (diffMinutes > 2) {
      hasDateTampering = true;
      findings.push({
        rule: "POST_ISSUANCE_MODIFICATION_DATE",
        category: "METADATA_MISMATCH",
        severity: Severity.MEDIUM,
        isAnomaly: true,
        description: `Certificate was modified ${Math.round(diffMinutes)} minutes after original creation.`,
        evidence: `CreationDate=${cDate.toISOString()}, ModDate=${mDate.toISOString()}`,
      });
    }
  } else if (!cDate && mDate) {
    hasDateTampering = true;
    findings.push({
      rule: "MISSING_CREATION_DATE",
      category: "METADATA_MISMATCH",
      severity: Severity.MEDIUM,
      isAnomaly: true,
      description: "PDF has a modification date but is missing its original creation date, suggesting re-export or metadata scrubbing.",
      evidence: `ModDate=${mDate.toISOString()}, CreationDate=missing`,
    });
  }

  // Rule 6: Trailer /ID Mismatch & Multi-Stream /Contents
  // Note: Server-side template generators (e.g., NPTEL using MuPDF) legitimately produce a single-revision PDF
  // where /ID[0] (template) != /ID[1] (issued copy) and /Contents has [templateStream, studentStream].
  // Flag these as anomalies ONLY when accompanied by an incremental edit, suspicious editor, overlay annotation,
  // XMP edit history, or modification date tampering.
  const hasCorroboratingEditSignal =
    hasIncrementalUpdate || hasSuspiciousEditor || hasOverlayAnnotations || hasXmpEdits || hasDateTampering;

  if (metadata.trailerIdsDiffer && hasCorroboratingEditSignal) {
    findings.push({
      rule: "PDF_ID_MISMATCH",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: "PDF trailer File Identifier mismatch (/ID[0] != /ID[1]) alongside edit signals confirms the certificate was modified and re-saved.",
      evidence: "Per ISO 32000-1 §14.4, differing /ID values combined with revision/editor signals indicate post-issuance modification.",
    });
  }

  if (metadata.hasMultipleContentStreams && hasCorroboratingEditSignal) {
    findings.push({
      rule: "MULTIPLE_CONTENT_STREAMS",
      category: "METADATA_MISMATCH",
      severity: Severity.MEDIUM,
      isAnomaly: true,
      description: "Certificate page contains stacked /Contents streams combined with editing signals, consistent with overlaid text or whiteout shapes.",
      evidence: "Detected multi-stream /Contents [ ... ] page structure alongside modification indicators.",
    });
  }

  // Rule 7: Missing /Info metadata notice (LOW severity only — does not penalize genuine automated PDFs)
  if (!metadata.creator && !metadata.producer) {
    findings.push({
      rule: "MISSING_STANDARD_METADATA",
      category: "METADATA_MISMATCH",
      severity: Severity.LOW,
      isAnomaly: false,
      description: "Standard PDF Creator/Producer fields are absent (common in automated certificate generators or stripped files).",
      evidence: "Missing metadata field(s): Creator, Producer",
    });
  }

  return findings;
}
