/**
 * @file jd-matcher-service.ts
 * @package apps/api
 * @purpose Extracts Job Description text from PDF, DOCX, TXT/MD, or pasted text,
 *          parses structured hiring requirements via AILayer, and evaluates candidates
 *          against the JD using VeriSphere's verified forensic evidence (without re-scraping GitHub).
 */

import mammoth from "mammoth";
import { MatchVerdict } from "@prisma/client";
import {
  AILayer,
  JdMatchCalculator,
  JdMatchOutputSchema,
  LlmTraceEvent,
  ParsedJobRequirementsSchema,
  SYSTEM_PROMPT_MATCH_JD,
  SYSTEM_PROMPT_PARSE_JD,
} from "@verisphere/ai-layer";
import { parsePdfBuffer } from "@verisphere/forensics-engine";
import {
  ParsedJobRequirements,
  RequirementEvidenceMatch,
} from "@verisphere/shared-types";
import { ValidationError } from "../../domain/entities";
import { prisma } from "../../infrastructure/db/prisma-client";
import { mongoEvidenceStore } from "../../infrastructure/db/mongo-evidence-store";
import { verificationQueue } from "./verification-queue";

function mapToPrismaVerdict(verdict: string): MatchVerdict {
  if (verdict === "STRONG_MATCH") return MatchVerdict.STRONG_MATCH;
  if (verdict === "GOOD_FIT_VERIFY_CLAIMS") return MatchVerdict.GOOD_FIT_VERIFY_CLAIMS;
  if (verdict === "PARTIAL_MATCH") return MatchVerdict.PARTIAL_MATCH;
  return MatchVerdict.LOW_MATCH;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class JdMatcherService {
  private aiLayer: AILayer;
  private calculator: JdMatchCalculator;

  constructor() {
    this.aiLayer = new AILayer();
    this.calculator = new JdMatchCalculator();
  }

  /**
   * Extracts clean plain text from an uploaded JD file (PDF, DOCX, TXT/MD) or pasted text.
   */
  public async extractJobDescriptionText(
    file?: Express.Multer.File,
    rawText?: string
  ): Promise<{ text: string; fileName: string | null }> {
    let extracted = "";
    let fileName: string | null = null;

    if (file && file.buffer && file.buffer.length > 0) {
      fileName = file.originalname || "job-description";
      const lowerName = fileName.toLowerCase();
      const mime = (file.mimetype || "").toLowerCase();

      if (lowerName.endsWith(".pdf") || mime === "application/pdf") {
        const parsed = await parsePdfBuffer(file.buffer);
        extracted = parsed.rawText || "";
      } else if (
        lowerName.endsWith(".docx") ||
        mime ===
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      ) {
        const result = await mammoth.extractRawText({ buffer: file.buffer });
        extracted = result.value || "";
      } else if (
        lowerName.endsWith(".txt") ||
        lowerName.endsWith(".md") ||
        mime.startsWith("text/")
      ) {
        extracted = file.buffer.toString("utf-8");
      } else {
        throw new ValidationError(
          "Unsupported Job Description file format. Please upload a PDF, DOCX, TXT, or MD file, or paste the JD text."
        );
      }
    } else if (typeof rawText === "string" && rawText.trim().length > 0) {
      extracted = rawText.trim();
    }

    const cleaned = extracted
      .replace(/\r/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (cleaned.length < 40) {
      throw new ValidationError(
        "Job Description text is too short (minimum 40 characters). Please upload a complete JD document or paste the role requirements."
      );
    }

    return { text: cleaned.slice(0, 20000), fileName };
  }

  /**
   * Parses a JD into structured requirements via AILayer and persists it to PostgreSQL.
   */
  public async createJobDescription(params: {
    file?: Express.Multer.File;
    rawText?: string;
    titleOverride?: string;
    orgEmail?: string | null;
  }) {
    const { text, fileName } = await this.extractJobDescriptionText(
      params.file,
      params.rawText
    );

    const rawParsed = await this.aiLayer.parseJobDescription(
      text,
      SYSTEM_PROMPT_PARSE_JD
    );

    const validated = ParsedJobRequirementsSchema.safeParse(rawParsed);
    const requirements: ParsedJobRequirements = validated.success
      ? {
          ...validated.data,
          title:
            (params.titleOverride && params.titleOverride.trim()) ||
            validated.data.title ||
            "Target Role",
        }
      : {
          title:
            (params.titleOverride && params.titleOverride.trim()) ||
            text.split("\n")[0]?.slice(0, 80) ||
            "Target Role",
          seniority: "Unspecified",
          minYearsExperience: null,
          requiredSkills: Array.isArray(rawParsed?.requiredSkills)
            ? rawParsed.requiredSkills.map(String).slice(0, 12)
            : [],
          preferredSkills: Array.isArray(rawParsed?.preferredSkills)
            ? rawParsed.preferredSkills.map(String).slice(0, 8)
            : [],
          educationRequirements: Array.isArray(rawParsed?.educationRequirements)
            ? rawParsed.educationRequirements.map(String)
            : [],
          domainKeywords: Array.isArray(rawParsed?.domainKeywords)
            ? rawParsed.domainKeywords.map(String)
            : [],
          responsibilitiesSummary: String(
            rawParsed?.responsibilitiesSummary || text.slice(0, 240)
          ),
        };

    const jd = await prisma.jobDescription.create({
      data: {
        orgEmail: params.orgEmail || null,
        title: requirements.title.slice(0, 140),
        fileName,
        rawText: text,
        requirementsJson: JSON.stringify(requirements),
      },
    });

    return {
      ...jd,
      requirements,
    };
  }

  /**
   * Evaluates a single COMPLETED VerificationJob against a JobDescription using
   * VeriSphere's already-collected forensic evidence (zero extra GitHub scraping).
   */
  public async scoreJobAgainstJd(
    jobId: string,
    jobDescriptionId: string
  ): Promise<any | null> {
    const stepStart = Date.now();
    const [job, jd] = await Promise.all([
      prisma.verificationJob.findUnique({
        where: { id: jobId },
        include: {
          report: {
            include: {
              riskIndicators: true,
            },
          },
          candidate: {
            include: {
              skills: { include: { skill: true } },
            },
          },
        },
      }),
      prisma.jobDescription.findUnique({
        where: { id: jobDescriptionId },
      }),
    ]);

    if (!job || !job.report || !jd) {
      console.warn(
        `[JdMatcher] Skipping JD match for job ${jobId} (missing completed report or JD ${jobDescriptionId}).`
      );
      return null;
    }

    const requirements = safeJsonParse<ParsedJobRequirements>(jd.requirementsJson, {
      title: jd.title,
      requiredSkills: [],
      preferredSkills: [],
      educationRequirements: [],
      domainKeywords: [],
      responsibilitiesSummary: "",
    });

    const resumeData = safeJsonParse<any>(job.resumeDataJson, {});
    const githubMetrics = safeJsonParse<any>(job.githubMetricsJson, {});
    const semanticMatches = safeJsonParse<any[]>(job.report.semanticMatchJson, []);
    const academicVerification = safeJsonParse<any[]>(
      job.report.academicVerificationJson,
      []
    );
    const riskIndicators = safeJsonParse<any[]>(job.report.riskIndicatorsJson, []);
    const certificateAnalyses = safeJsonParse<any[]>(job.certificateDataJson, []);

    const certScores = certificateAnalyses
      .map((c: any) => (typeof c?.trustScore === "number" ? c.trustScore : 100));
    const certificateValidityScore =
      certScores.length > 0 ? Math.min(...certScores) : 100;

    const collectedTraces: LlmTraceEvent[] = [];
    const aiRaw = await this.aiLayer.evaluateJdMatch(
      {
        requirements,
        resumeText: String(resumeData?.rawText || ""),
        githubMetrics,
        semanticMatches,
        academicVerification,
        certificateValidityScore,
        trustScore: job.report.trustScore,
        riskIndicators,
      },
      SYSTEM_PROMPT_MATCH_JD,
      (trace) => collectedTraces.push(trace)
    );

    const parsed = JdMatchOutputSchema.safeParse(aiRaw);
    const requirementMatches: RequirementEvidenceMatch[] = parsed.success
      ? parsed.data.requirementMatches
      : Array.isArray(aiRaw?.requirementMatches)
      ? aiRaw.requirementMatches
      : [];

    const missingCriticalSkills: string[] = parsed.success
      ? parsed.data.missingCriticalSkills
      : Array.isArray(aiRaw?.missingCriticalSkills)
      ? aiRaw.missingCriticalSkills.map(String)
      : requirementMatches
          .filter(
            (m) =>
              m.category === "REQUIRED_SKILL" &&
              (m.evidenceStatus === "MISSING" || m.evidenceStatus === "CONTRADICTORY")
          )
          .map((m) => m.requirement);

    const tailoredInterviewQuestions = parsed.success
      ? parsed.data.tailoredInterviewQuestions.slice(0, 5)
      : Array.isArray(aiRaw?.tailoredInterviewQuestions)
      ? aiRaw.tailoredInterviewQuestions.slice(0, 5)
      : [];

    const fitSummary =
      (parsed.success && parsed.data.fitSummary) ||
      (typeof aiRaw?.fitSummary === "string" && aiRaw.fitSummary.trim()) ||
      `Evaluated against ${jd.title} using verified GitHub, academic, and certificate evidence.`;

    // Deterministic evidence-weighted scoring
    const scores = this.calculator.calculate(
      requirementMatches,
      job.report.trustScore,
      0.6
    );

    const saved = await prisma.jobMatchResult.upsert({
      where: { jobId },
      update: {
        jobDescriptionId,
        jdMatchScore: scores.jdMatchScore,
        verifiedMatchScore: scores.verifiedMatchScore,
        claimedOnlyScore: scores.claimedOnlyScore,
        combinedScore: scores.combinedScore,
        verdict: mapToPrismaVerdict(scores.verdict),
        matchedRequiredCount: scores.matchedRequiredCount,
        totalRequiredCount: scores.totalRequiredCount,
        requirementMatchesJson: JSON.stringify(requirementMatches),
        missingCriticalSkills,
        interviewQuestionsJson: JSON.stringify(tailoredInterviewQuestions),
        fitSummary,
      },
      create: {
        jobId,
        jobDescriptionId,
        jdMatchScore: scores.jdMatchScore,
        verifiedMatchScore: scores.verifiedMatchScore,
        claimedOnlyScore: scores.claimedOnlyScore,
        combinedScore: scores.combinedScore,
        verdict: mapToPrismaVerdict(scores.verdict),
        matchedRequiredCount: scores.matchedRequiredCount,
        totalRequiredCount: scores.totalRequiredCount,
        requirementMatchesJson: JSON.stringify(requirementMatches),
        missingCriticalSkills,
        interviewQuestionsJson: JSON.stringify(tailoredInterviewQuestions),
        fitSummary,
      },
    });

    // Fail-open MongoDB trace & step timing logging
    void Promise.all(
      collectedTraces.map((t) =>
        mongoEvidenceStore.saveLlmTrace({
          jobId,
          candidateId: job.candidateId,
          provider: t.provider,
          model: t.model,
          prompt: t.prompt,
          response: t.response,
          promptTokens: t.promptTokens,
          completionTokens: t.completionTokens,
          totalTokens: t.totalTokens,
          latencyMs: t.latencyMs,
          status: t.status,
          errorMessage: t.errorMessage,
        })
      )
    );

    void mongoEvidenceStore.logJobEvent({
      jobId,
      step: "JD_MATCH",
      status: "COMPLETED",
      durationMs: Date.now() - stepStart,
      details: {
        jobDescriptionId,
        jdMatchScore: scores.jdMatchScore,
        verifiedMatchScore: scores.verifiedMatchScore,
        combinedScore: scores.combinedScore,
        verdict: scores.verdict,
      },
    });

    return saved;
  }

  /**
   * Attaches a JobDescription to an existing VerificationBatch and queues evidence-based
   * re-matching for all COMPLETED jobs in that batch (zero GitHub re-scraping).
   */
  public async matchBatchAgainstJd(
    batchId: string,
    jobDescriptionId: string
  ): Promise<{ totalJobs: number; queuedCount: number }> {
    await prisma.verificationBatch.update({
      where: { id: batchId },
      data: { jobDescriptionId },
    });

    const jobs = await prisma.verificationJob.findMany({
      where: { batchId },
      select: { id: true, status: true },
    });

    const completedJobs = jobs.filter((j) => j.status === "COMPLETED");

    for (const job of completedJobs) {
      verificationQueue.enqueue(`JD Match Job ${job.id}`, async () => {
        try {
          await this.scoreJobAgainstJd(job.id, jobDescriptionId);
        } catch (err: any) {
          console.error(
            `[JdMatcher] Failed to match job ${job.id} against JD ${jobDescriptionId}:`,
            err?.message || err
          );
        }
      });
    }

    return {
      totalJobs: jobs.length,
      queuedCount: completedJobs.length,
    };
  }
}

export const jdMatcherService = new JdMatcherService();
