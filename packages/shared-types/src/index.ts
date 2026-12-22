/**
 * @file index.ts
 * @package @verisphere/shared-types
 * @purpose Defines the highly simplified TypeScript interfaces, enums, types, and DTOs used across frontend (web) and backend (api).
 */

// --- ENUMS ---

export enum VerificationStatus {
  QUEUED = "QUEUED",
  DOWNLOADING = "DOWNLOADING",
  EXTRACTING = "EXTRACTING",
  ANALYZING = "ANALYZING",
  COMPLETED = "COMPLETED",
  FAILED = "FAILED"
}

export enum RiskLevel {
  LOW = "LOW",
  MEDIUM = "MEDIUM",
  HIGH = "HIGH",
  CRITICAL = "CRITICAL"
}

// --- CORE INTERFACES ---

export interface DocumentMetadata {
  producer?: string;
  creator?: string;
  creationDate?: Date;
  modificationDate?: Date;
  pageCount: number;
  pdfVersion: string;
  sha256Hash: string;
  fileSize: number;
}

export interface Candidate {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  institutionalEmail?: string;
  githubUrl?: string;
  createdAt: Date;
}

export interface VerificationJob {
  id: string;
  candidateId: string;
  status: VerificationStatus;
  startedAt: Date;
  completedAt?: Date;
  errorMsg?: string;
  githubMetricsJson?: string;
  resumeDataJson?: string;
  certificateDataJson?: string;
  report?: AuditReport;
  createdAt: Date;
}

export interface AcademicVerificationResult {
  claimedInstitution: string;
  normalizedInstitution: string;
  degree: string;
  specialization?: string;
  graduationTimeline: string;
  domainMatch: boolean;
  institutionVerified: boolean;
  confidenceScore: number; // 0-1
  evidenceLevel: "STRONG" | "MODERATE" | "NONE" | "CONTRADICTORY";
  riskFlags: string[];
}

export interface AuditReport {
  id: string;
  jobId: string;
  trustScore: number; // 0-100 overall score
  findingsSummary: string;
  semanticMatchJson: string; // Stores the detailed matches
  academicVerificationJson?: string; // Stores AcademicVerificationResult[] as JSON
  contradictions: string[];
  riskIndicatorsJson: string; // Stores risks as JSON
  createdAt: Date;
}

// --- API DATA TRANSFER OBJECTS (DTOs) ---

export interface CreateCandidateRequest {
  firstName: string;
  lastName: string;
  email: string;
  institutionalEmail?: string;
  githubUrl?: string;
  resumeFileUrl: string;
  certificateUrls: string[];
  certificateAnalyses?: any[];
}

export interface CreateCandidateResponse {
  success: boolean;
  candidateId: string;
  jobId: string;
}

export interface GetJobStatusResponse {
  jobId: string;
  candidateId: string;
  status: VerificationStatus;
  progressPercent: number;
  startedAt: Date;
  completedAt?: Date;
  errors?: string[];
}

export interface VerificationReportResponse {
  candidate: Candidate;
  job: VerificationJob;
  report: AuditReport;
}

// Need to keep these so that the AI layer doesn't break
export interface GithubProfileMetrics {
  id: string;
  candidateId: string;
  githubUsername: string;
  publicReposCount: number;
  followersCount: number;
  followingCount: number;
  accountAgeMonths: number;
  totalCommitsCollected: number;
  analyzedRepos: any[];
  timelineAnomalyAlerts: string[];
  hasTimelineGaps: boolean;
}

export interface AcademicProfile {
  institutionName: string;
  degreeName: string;
  branchOrSpecialization: string;
  cgpaOrPercentage: string;
  graduationYear: string;
  enrollmentYear: string;
  honors: string[];
  certifications: string[];
}

export interface ResumeData {
  id: string;
  candidateId: string;
  fileUrl: string;
  rawText: string;
  skills: string[];
  education: Array<any>;
  academicProfile?: AcademicProfile; // Extracted academic claims
  experience: Array<any>;
  projects: Array<any>;
}

export interface TrustScoreBreakdown {
  overallScore: number; // 0-100
  resumeConsistency: number; // 0-100
  githubEvidence: number; // 0-100
  academicScore: number; // 0-100
  certificateValidity: number; // 0-100
  contributionConfidence: number; // 0-100
  activityConfidence: number; // 0-100
}

export interface SemanticMatchResult {
  claimedSkill: string;
  matchedRepo?: string;
  evidenceLevel: "STRONG" | "MODERATE" | "NONE" | "CONTRADICTORY";
  notes: string;
}

// --- JOB DESCRIPTION & EVIDENCE-WEIGHTED MATCHING ---

export type RequirementEvidenceStatus =
  | "VERIFIED"
  | "PARTIAL"
  | "CLAIMED_ONLY"
  | "MISSING"
  | "CONTRADICTORY";

export type RequirementCategory =
  | "REQUIRED_SKILL"
  | "PREFERRED_SKILL"
  | "EXPERIENCE"
  | "EDUCATION"
  | "DOMAIN";

export type RequirementEvidenceSource =
  | "GITHUB"
  | "CERTIFICATE"
  | "ACADEMIC"
  | "RESUME"
  | "NONE";

export type MatchVerdictType =
  | "STRONG_MATCH"
  | "GOOD_FIT_VERIFY_CLAIMS"
  | "PARTIAL_MATCH"
  | "LOW_MATCH";

export interface ParsedJobRequirements {
  title: string;
  seniority?: string;
  minYearsExperience?: number | null;
  requiredSkills: string[];
  preferredSkills: string[];
  educationRequirements: string[];
  domainKeywords: string[];
  responsibilitiesSummary: string;
}

export interface RequirementEvidenceMatch {
  requirement: string;
  category: RequirementCategory;
  evidenceStatus: RequirementEvidenceStatus;
  evidenceSource: RequirementEvidenceSource;
  matchedArtifact?: string;
  notes: string;
}

export interface JdInterviewQuestion {
  question: string;
  targetedRequirement: string;
  reason: string;
}

export interface JobDescriptionDTO {
  id: string;
  orgEmail?: string | null;
  title: string;
  fileName?: string | null;
  rawText?: string;
  requirements: ParsedJobRequirements;
  createdAt: Date | string;
}

export interface JdMatchResultDTO {
  id: string;
  jobId: string;
  jobDescriptionId: string;
  jdMatchScore: number;
  verifiedMatchScore: number;
  claimedOnlyScore: number;
  combinedScore: number;
  verdict: MatchVerdictType;
  matchedRequiredCount: number;
  totalRequiredCount: number;
  requirementMatches: RequirementEvidenceMatch[];
  missingCriticalSkills: string[];
  tailoredInterviewQuestions: JdInterviewQuestion[];
  fitSummary: string;
  jobDescription?: JobDescriptionDTO;
  createdAt: Date | string;
}

export * from "./forensics";

