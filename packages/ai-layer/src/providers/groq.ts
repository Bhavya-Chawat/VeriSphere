import Groq from 'groq-sdk';
import { AuditReport } from '@verisphere/shared-types';
import { TokenBucketLimiter } from './token-bucket';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compactResumeText(raw: string, maxChars: number): string {
  const normalized = (raw || '')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars) + '\n...[truncated]';
}

/**
 * Compacts githubMetrics for LLM input WITHOUT dropping any repositories (including forks).
 * Removes whitespace indentation and verbose commit payloads so requests stay well under
 * Groq's free-tier per-model TPM budget (8,000 TPM per model) while preserving 100% of repos,
 * languages, and skills.
 */
function compactGithubMetrics(metrics: any, ultraCompact: boolean = false): any {
  if (!metrics || typeof metrics !== 'object') return metrics;

  const repos = Array.isArray(metrics.analyzedRepos) ? metrics.analyzedRepos : [];
  const compactRepos = repos.map((r: any) => {
    const item: Record<string, any> = {
      name: r.name,
      lang: r.language || 'Unknown',
      commits: r.commits || 0,
    };
    if (!ultraCompact && Array.isArray(r.technologies) && r.technologies.length > 0) {
      item.tech = r.technologies.slice(0, 8);
    }
    if (!ultraCompact && Array.isArray(r.recentCommits) && r.recentCommits.length > 0) {
      item.msgs = r.recentCommits
        .slice(0, 2)
        .map((m: string) => String(m).slice(0, 55));
    }
    return item;
  });

  const alerts = Array.isArray(metrics.timelineAnomalyAlerts)
    ? Array.from(new Set(metrics.timelineAnomalyAlerts)).slice(0, 10)
    : [];

  return {
    user: metrics.githubUsername,
    reposCount: metrics.publicReposCount ?? repos.length,
    ageMonths: metrics.accountAgeMonths,
    totalCommits: metrics.totalCommitsCollected ?? 0,
    verifiedSkills: Array.isArray(metrics.verifiedSkills) ? metrics.verifiedSkills : [],
    verifiedLanguages: Array.isArray(metrics.verifiedLanguages) ? metrics.verifiedLanguages : [],
    langDist: metrics.languageDistribution || {},
    hasTimelineGaps: Boolean(metrics.hasTimelineGaps),
    alerts,
    repos: compactRepos,
  };
}

/**
 * Each Groq model has its own independent 8,000 TPM free-tier quota bucket!
 * Pooling all 3 models triples Groq's free-tier throughput to 24,000 TPM (0ms waits on 5-candidate batches).
 */
const DEFAULT_GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'llama-3.3-70b-versatile',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
];

const modelBuckets = new Map<string, TokenBucketLimiter>();
function getBucketForModel(model: string): TokenBucketLimiter {
  let bucket = modelBuckets.get(model);
  if (!bucket) {
    bucket = new TokenBucketLimiter(7200);
    modelBuckets.set(model, bucket);
  }
  return bucket;
}

export class GroqAIProvider {
  private groq: Groq;
  private models: string[];

  constructor() {
    this.groq = new Groq({
      apiKey: process.env.GROQ_API_KEY,
    });
    const configured = process.env.GROQ_MODEL?.trim();
    this.models = configured
      ? [configured, ...DEFAULT_GROQ_MODELS.filter((m) => m !== configured)]
      : [...DEFAULT_GROQ_MODELS];
  }

  /**
   * Returns true if ANY Groq model bucket currently has immediate capacity for `estimatedTokens`.
   */
  public hasImmediateCapacity(estimatedTokens: number): boolean {
    return this.models.some((m) => getBucketForModel(m).estimatedWaitMs(estimatedTokens) === 0);
  }

  /**
   * Selects the best Groq model right now: prefers one with 0ms wait, otherwise picks the one
   * with the shortest wait time, and acquires its bucket tokens.
   */
  private async acquireBestModel(estimatedTokens: number, excludeModels: Set<string>): Promise<string> {
    const candidates = this.models.filter((m) => !excludeModels.has(m));
    const pool = candidates.length > 0 ? candidates : this.models;

    // 1. Try instant zero-wait acquisition first
    for (const model of pool) {
      if (getBucketForModel(model).tryAcquire(estimatedTokens)) {
        return model;
      }
    }

    // 2. Otherwise pick the model with the lowest wait time
    let bestModel = pool[0];
    let lowestWait = getBucketForModel(bestModel).estimatedWaitMs(estimatedTokens);
    for (let i = 1; i < pool.length; i++) {
      const wait = getBucketForModel(pool[i]).estimatedWaitMs(estimatedTokens);
      if (wait < lowestWait) {
        lowestWait = wait;
        bestModel = pool[i];
      }
    }

    await getBucketForModel(bestModel).acquire(estimatedTokens);
    return bestModel;
  }

  private async callWithRetry(
    messages: Array<{ role: 'system' | 'user'; content: string }>,
    buildUltraCompactUserPrompt?: () => string,
    onTrace?: (trace: {
      provider: string;
      model: string;
      prompt: string;
      response: string;
      promptTokens?: number | null;
      completionTokens?: number | null;
      totalTokens?: number | null;
      latencyMs: number;
      status: 'SUCCESS' | 'ERROR';
      errorMessage?: string;
    }) => void
  ): Promise<string> {
    const maxAttempts = 8;
    let currentMessages = messages;
    const rateLimitedModels = new Set<string>();
    const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0);
    const estTokens = Math.min(3200, Math.ceil(totalChars / 3.6) + 650);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const model = await this.acquireBestModel(estTokens, rateLimitedModels);

      const started = Date.now();
      try {
        console.log(`[Groq AI] Sending compact request to ${model}...`);
        const completion = await this.groq.chat.completions.create({
          messages: currentMessages,
          model,
          temperature: 0.1,
          max_tokens: 4096,
          response_format: { type: 'json_object' },
        });

        const latencyMs = Date.now() - started;
        const resultString = completion.choices[0]?.message?.content;
        if (!resultString) {
          throw new Error(`Groq (${model}) returned empty response`);
        }
        console.log(`[Groq AI] ✅ ${model} completed in ${latencyMs}ms`);
        onTrace?.({
          provider: 'groq',
          model,
          prompt: currentMessages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n'),
          response: resultString,
          promptTokens: completion.usage?.prompt_tokens ?? null,
          completionTokens: completion.usage?.completion_tokens ?? null,
          totalTokens: completion.usage?.total_tokens ?? null,
          latencyMs,
          status: 'SUCCESS',
        });
        return resultString;
      } catch (error: any) {
        onTrace?.({
          provider: 'groq',
          model,
          prompt: currentMessages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n'),
          response: '',
          promptTokens: null,
          completionTokens: null,
          totalTokens: null,
          latencyMs: Date.now() - started,
          status: 'ERROR',
          errorMessage: error?.message || String(error),
        });
        const status = error?.status;
        const retryAfterHeader = error?.headers?.['retry-after'];
        const errorCode = error?.error?.error?.code || error?.error?.code || '';
        const isPayloadTooLarge = status === 413;
        const isRateLimited = status === 429;
        const isModelUnavailable = status === 404 || status === 503 || status === 500;
        const isJsonValidateFailed =
          status === 400 &&
          (errorCode === 'json_validate_failed' ||
            String(error?.message || '').includes('json_validate_failed'));

        if (
          (isPayloadTooLarge || isRateLimited || isModelUnavailable || isJsonValidateFailed) &&
          attempt < maxAttempts
        ) {
          if ((isPayloadTooLarge || isJsonValidateFailed) && buildUltraCompactUserPrompt) {
            console.warn(
              `[Groq AI] ${status} (${errorCode || 'payload/json'}) on ${model}; switching to ultra-compact payload...`
            );
            currentMessages = [
              currentMessages[0],
              { role: 'user', content: buildUltraCompactUserPrompt() },
            ];
          }

          if (isRateLimited || isPayloadTooLarge || isModelUnavailable) {
            getBucketForModel(model).markDepleted();
          }
          rateLimitedModels.add(model);

          // Immediately rotate to the next untested Groq model bucket with 0ms delay!
          const hasUntestedModel = this.models.some((m) => !rateLimitedModels.has(m));
          if (hasUntestedModel) {
            console.warn(
              `[Groq AI] ${model} returned ${status}${errorCode ? ` (${errorCode})` : ''}; immediately rotating to another Groq model bucket...`
            );
            continue;
          }

          const retryAfterSec = retryAfterHeader ? parseFloat(String(retryAfterHeader)) : NaN;
          const waitMs = !isNaN(retryAfterSec)
            ? Math.min(Math.max(retryAfterSec * 1000, 1500), 12000)
            : Math.min(2000 * attempt, 10000);

          console.warn(
            `[Groq AI] All Groq model buckets hit limits (${status}) on attempt ${attempt}/${maxAttempts}. Waiting ${Math.round(waitMs / 1000)}s before resetting pool...`
          );
          await sleep(waitMs);
          rateLimitedModels.clear();
          continue;
        }

        console.error('[Groq AI] Error during Groq API call:', error);
        throw error;
      }
    }

    throw new Error('Groq AI call failed after maximum retries.');
  }

  public async analyzeCandidate(
    resumeText: string,
    githubMetrics: any,
    systemPrompt: string,
    onTrace?: (trace: any) => void
  ): Promise<Partial<AuditReport>> {
    const buildPrompt = (ultraCompact: boolean) => {
      const trimmedResume = compactResumeText(resumeText, ultraCompact ? 3800 : 6200);
      const compactGit = compactGithubMetrics(githubMetrics, ultraCompact);
      return `RESUME:\n${trimmedResume}\n\nGITHUB:\n${JSON.stringify(compactGit)}`;
    };

    const resultString = await this.callWithRetry(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: buildPrompt(false) },
      ],
      () => buildPrompt(true),
      onTrace
    );

    return JSON.parse(resultString) as Partial<AuditReport>;
  }

  public async generateProfessionalReport(data: any): Promise<any> {
    const systemPrompt = `
You are an expert technical recruiter and auditor. Your task is to generate a professional PDF verification report for a candidate based on the raw JSON data provided.
The report must be concise, structured, and strictly recruiter-facing. Do not generate markdown tables, just structured JSON that will be injected into a Handlebars PDF template.
You must output ONLY valid JSON matching this schema exactly:
{
  "executiveSummary": "A brief overview of candidate strengths, credibility, evidence coverage, and major concerns.",
  "resumeVerificationDashboard": {
    "claimedSkillsCount": 0,
    "verifiedSkillsCount": 0,
    "unverifiedSkillsCount": 0,
    "falselyClaimedSkills": ["skill1", "skill2"],
    "verificationCoverage": "percentage string, e.g., '80%'"
  },
  "githubVerificationDashboard": {
    "repositoryCount": 0,
    "verifiedTechnologies": 0,
    "ownershipScore": 0,
    "activityScore": 0,
    "certificateStatus": "Status of the certificate e.g. 'VALID', 'UNVERIFIED', 'NOT PROVIDED'",
    "languagesUsed": ["lang1", "lang2"]
  },
  "githubAnalysisSummary": "Narrative explanation of repository quality, ownership patterns, engineering consistency, and technology evidence.",
  "riskIndicators": ["risk1", "risk2"],
  "certificateVerificationDashboard": "Explanation of whether the certificate appears legitimate, metadata appears suspicious, modifications detected, etc. (leave empty if no certificates).",
  "finalHiringRecommendation": "Concise conclusion regarding overall credibility, strength of evidence, and trust score interpretation."
}
Do not include any other text outside the JSON.
`;

    const buildReportPrompt = (ultraCompact: boolean) => {
      const compactPayload = {
        jobId: data.jobId,
        candidate: data.candidate
          ? {
              firstName: data.candidate.firstName,
              lastName: data.candidate.lastName,
              email: data.candidate.email,
              githubUrl: data.candidate.githubUrl,
            }
          : {},
        report: data.report
          ? {
              trustScore: data.report.trustScore,
              findingsSummary: data.report.findingsSummary,
              contradictions: data.report.contradictions,
              riskIndicatorsJson: data.report.riskIndicatorsJson,
              semanticMatchJson: data.report.semanticMatchJson,
            }
          : {},
        githubMetrics: compactGithubMetrics(data.githubMetrics, ultraCompact),
        certificateData: data.certificateData,
      };
      return `CANDIDATE DATA:\n${JSON.stringify(compactPayload)}`;
    };

    const resultString = await this.callWithRetry(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: buildReportPrompt(false) },
      ],
      () => buildReportPrompt(true)
    );

    return JSON.parse(resultString);
  }

  public async parseJobDescription(
    jdText: string,
    systemPrompt: string,
    onTrace?: (trace: any) => void
  ): Promise<any> {
    const buildPrompt = (ultraCompact: boolean) =>
      `JOB DESCRIPTION:\n${compactResumeText(jdText, ultraCompact ? 3500 : 6500)}`;

    const resultString = await this.callWithRetry(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: buildPrompt(false) },
      ],
      () => buildPrompt(true),
      onTrace
    );
    return JSON.parse(resultString);
  }

  public async evaluateJdMatch(
    payload: {
      requirements: any;
      resumeText: string;
      githubMetrics: any;
      semanticMatches: any[];
      academicVerification: any[];
      certificateValidityScore: number;
      trustScore: number;
      riskIndicators: any[];
    },
    systemPrompt: string,
    onTrace?: (trace: any) => void
  ): Promise<any> {
    const buildPrompt = (ultraCompact: boolean) => {
      const compactPayload = {
        jobRequirements: payload.requirements,
        resumeText: compactResumeText(payload.resumeText, ultraCompact ? 2600 : 4500),
        githubMetrics: compactGithubMetrics(payload.githubMetrics, ultraCompact),
        semanticMatches: (payload.semanticMatches || []).slice(0, ultraCompact ? 15 : 25),
        academicVerification: (payload.academicVerification || []).slice(0, 2),
        certificateValidityScore: payload.certificateValidityScore,
        trustScore: payload.trustScore,
        riskIndicators: (payload.riskIndicators || []).slice(0, 8),
      };
      return `CANDIDATE EVIDENCE & JOB REQUIREMENTS:\n${JSON.stringify(compactPayload)}`;
    };

    const resultString = await this.callWithRetry(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: buildPrompt(false) },
      ],
      () => buildPrompt(true),
      onTrace
    );
    return JSON.parse(resultString);
  }
}

