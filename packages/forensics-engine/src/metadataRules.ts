/**
 * @file metadataRules.ts
 * @package @verisphere/forensics-engine
 * @purpose Deep PDF certificate forensic rules covering:
 *          1. Known PDF/image editing software signatures (/Info, XMP XML, and raw trailers)
 *          2. Incremental update / multi-revision tampering (%%EOF > 1, /Prev xref chain)
 *          3. ISO 32000-1 trailer /ID [id1 != id2] post-creation modification proof
 *          4. XMP DocumentID vs InstanceID mismatch & saved/edited history events
 *          5. Injected overlay annotations (/FreeText, /Stamp, /Square, /Redact, /Ink)
 *          6. Multi-stream page /Contents overlay injection
 *          7. Creation vs Modification timestamp anomalies (> 2 min, > 1 day, or backdated)
 *          8. Missing/stripped metadata notice (LOW when alone, does not false-positive clean PDFs)
 */

import { PdfMetadata, ForensicFinding, Severity } from "@verisphere/shared-types";

export function checkMetadataRules(metadata: PdfMetadata): ForensicFinding[] {
  const findings: ForensicFinding[] = [];

  // Rule 1: Known PDF / Image Editing Software Signature (checked across /Info, XMP, and raw PDF bytes)
  const highRiskEditors = [
    "canva", "photoshop", "illustrator", "gimp", "figma", "coreldraw", "inkscape", "pixlr", "picsart", "affinity",
    "ilovepdf", "sejda", "smallpdf", "pdf24", "pdfescape", "pdf2go", "sodapdf", "soda pdf", "pdffiller",
    "docfly", "dochub", "pdfcandy", "deftpdf", "nitro", "foxit", "pdf-xchange", "wondershare", "pdfelement",
    "xodo", "kami", "pdf-lib", "qpdf", "pypdf", "pymupdf", "pdftk", "pdfbox", "camscanner", "lightpdf",
    "hipdf", "avepdf", "updf", "wps office", "ghostscript", "libreoffice", "openoffice"
  ];

  const metaSearchText = [
    metadata.creator || "",
    metadata.producer || "",
    metadata.xmpCreatorTool || "",
    metadata.xmpProducer || "",
  ]
    .join(" ")
    .toLowerCase();

  const detectedEditors = new Set<string>(metadata.rawEditorSignatures || []);
  for (const sw of highRiskEditors) {
    if (metaSearchText.includes(sw)) {
      detectedEditors.add(sw);
    }
  }

  if (detectedEditors.size > 0) {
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
  if (metadata.hasIncrementalUpdate) {
    findings.push({
      rule: "INCREMENTAL_UPDATE_DETECTED",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: `PDF contains ${metadata.eofCount || 2} incremental revisions (%%EOF / /Prev chain), indicating content was appended or edited after initial issuance.`,
      evidence: `Found ${metadata.eofCount || 2} %%EOF markers with incremental cross-reference chain (/Prev). Authentic issued certificates are normally written in a single revision.`,
    });
  }

  // Rule 3: ISO 32000-1 Trailer /ID Mismatch ([permanentId != modifiedId])
  if (metadata.trailerIdsDiffer) {
    findings.push({
      rule: "PDF_ID_MISMATCH",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: "PDF trailer File Identifier mismatch (/ID[0] != /ID[1]) confirms the certificate was modified and re-saved after original generation.",
      evidence: "Per ISO 32000-1 §14.4, differing /ID values prove the PDF file has been edited since it was originally issued.",
    });
  }

  // Rule 4: XMP DocumentID vs InstanceID Mismatch or Edit History
  const hasXmpIdMismatch = Boolean(
    metadata.xmpDocumentId &&
      metadata.xmpInstanceId &&
      metadata.xmpDocumentId !== metadata.xmpInstanceId
  );
  const editActions = (metadata.xmpHistoryActions || []).filter((a) =>
    ["saved", "edited", "modified", "converted", "derived"].includes(a)
  );
  if (hasXmpIdMismatch || editActions.length > 0) {
    findings.push({
      rule: "XMP_EDIT_HISTORY_DETECTED",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: "Embedded XMP metadata shows post-creation edit history or a changed InstanceID.",
      evidence: `XMP DocumentID=${metadata.xmpDocumentId || "n/a"}, InstanceID=${metadata.xmpInstanceId || "n/a"}, History actions=[${editActions.join(", ")}]`,
    });
  }

  // Rule 5: Injected Overlay Annotations (/FreeText, /Stamp, /Square, /Redact, /Ink)
  if (Array.isArray(metadata.suspiciousAnnotations) && metadata.suspiciousAnnotations.length > 0) {
    findings.push({
      rule: "OVERLAY_ANNOTATION_DETECTED",
      category: "METADATA_MISMATCH",
      severity: Severity.HIGH,
      isAnomaly: true,
      description: `Detected injected PDF editing annotations (${metadata.suspiciousAnnotations.join(", ")}), commonly used to cover and overwrite text on certificates.`,
      evidence: `Found PDF annotation subtype(s): ${metadata.suspiciousAnnotations.join(", ")}`,
    });
  }

  // Rule 6: Multiple Content Streams on a Single Page (Overlay Layer Injection)
  if (metadata.hasMultipleContentStreams) {
    findings.push({
      rule: "MULTIPLE_CONTENT_STREAMS",
      category: "METADATA_MISMATCH",
      severity: Severity.MEDIUM,
      isAnomaly: true,
      description: "Certificate page contains multiple stacked /Contents streams, a common pattern when text or whiteout shapes are overlaid onto an existing PDF.",
      evidence: "Detected array-based multi-stream /Contents [ ... ] page structure.",
    });
  }

  // Rule 7: Creation vs Modification Date Anomaly
  const cDate = metadata.creationDate || metadata.xmpCreateDate;
  const mDate = metadata.modificationDate || metadata.xmpModifyDate;

  if (cDate && mDate && !isNaN(cDate.getTime()) && !isNaN(mDate.getTime())) {
    const diffMs = mDate.getTime() - cDate.getTime();
    const diffMinutes = diffMs / (1000 * 60);
    const diffDays = diffMs / (1000 * 60 * 60 * 24);

    if (diffMs < -60_000) {
      findings.push({
        rule: "BACKDATED_MODIFICATION_TIMESTAMP",
        category: "TIMELINE_ANOMALY",
        severity: Severity.CRITICAL,
        isAnomaly: true,
        description: "PDF modification timestamp predates its creation timestamp, indicating clock tampering or manual metadata manipulation.",
        evidence: `CreationDate=${cDate.toISOString()}, ModDate=${mDate.toISOString()}`,
      });
    } else if (diffDays > 1) {
      findings.push({
        rule: "POST_ISSUANCE_MODIFICATION_DATE",
        category: "METADATA_MISMATCH",
        severity: Severity.HIGH,
        isAnomaly: true,
        description: `Certificate was modified ${Math.round(diffDays)} day(s) after original creation, indicating post-issuance tampering.`,
        evidence: `CreationDate=${cDate.toISOString()}, ModDate=${mDate.toISOString()}`,
      });
    } else if (diffMinutes > 2) {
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
    findings.push({
      rule: "MISSING_CREATION_DATE",
      category: "METADATA_MISMATCH",
      severity: Severity.MEDIUM,
      isAnomaly: true,
      description: "PDF has a modification date but is missing its original creation date, suggesting re-export or metadata scrubbing.",
      evidence: `ModDate=${mDate.toISOString()}, CreationDate=missing`,
    });
  }

  // Rule 8: Missing /Info metadata notice (LOW severity only — clean NPTEL/automated PDFs often omit /Creator & /Producer)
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
