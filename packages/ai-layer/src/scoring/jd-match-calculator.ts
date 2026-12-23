/**
 * @file jd-match-calculator.ts
 * @package @verisphere/ai-layer
 * @purpose Deterministic, evidence-weighted Job Description matching scorer.
 *          Computes jdMatchScore, verifiedMatchScore, claimedOnlyScore, combinedScore,
 *          and MatchVerdict from RequirementEvidenceMatch[] and candidate trustScore.
 */

import {
  MatchVerdictType,
  RequirementCategory,
  RequirementEvidenceMatch,
  RequirementEvidenceStatus,
} from "@verisphere/shared-types";

export const EVIDENCE_MULTIPLIERS: Record<RequirementEvidenceStatus, number> = {
  VERIFIED: 1.0,
  PARTIAL: 0.75,
  CLAIMED_ONLY: 0.45,
  MISSING: 0.0,
  CONTRADICTORY: -0.2,
};

export const CATEGORY_WEIGHTS: Record<RequirementCategory, number> = {
  REQUIRED_SKILL: 0.65,
  PREFERRED_SKILL: 0.15,
  EXPERIENCE: 0.12,
  DOMAIN: 0.03,
  EDUCATION: 0.05,
};

export interface JdScoreCalculationResult {
  jdMatchScore: number;
  verifiedMatchScore: number;
  claimedOnlyScore: number;
  combinedScore: number;
  verdict: MatchVerdictType;
  matchedRequiredCount: number;
  totalRequiredCount: number;
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export class JdMatchCalculator {
  /**
   * Calculates evidence-weighted JD fit scores and blends them with the candidate's
   * forensic Trust Score.
   *
   * @param requirementMatches Evaluated JD requirements with evidence statuses
   * @param trustScore Candidate's forensic Trust Score (0-100)
   * @param fitWeight Fraction weight for JD Fit in combinedScore (default 0.60 -> 60% Fit / 40% Trust)
   */
  public calculate(
    requirementMatches: RequirementEvidenceMatch[],
    trustScore: number,
    fitWeight: number = 0.6
  ): JdScoreCalculationResult {
    const safeTrust = clampScore(trustScore);
    const clampedFitWeight = Math.max(0, Math.min(1, Number.isFinite(fitWeight) ? fitWeight : 0.6));
    const trustWeight = 1 - clampedFitWeight;

    if (!Array.isArray(requirementMatches) || requirementMatches.length === 0) {
      const combined = clampScore(safeTrust * trustWeight);
      return {
        jdMatchScore: 0,
        verifiedMatchScore: 0,
        claimedOnlyScore: 0,
        combinedScore: combined,
        verdict: "LOW_MATCH",
        matchedRequiredCount: 0,
        totalRequiredCount: 0,
      };
    }

    // Group matches by category so empty categories re-normalize cleanly
    const grouped = new Map<RequirementCategory, RequirementEvidenceMatch[]>();
    for (const item of requirementMatches) {
      const cat: RequirementCategory =
        item.category in CATEGORY_WEIGHTS ? item.category : "REQUIRED_SKILL";
      const list = grouped.get(cat) || [];
      list.push(item);
      grouped.set(cat, list);
    }

    let activeWeightSum = 0;
    for (const cat of grouped.keys()) {
      activeWeightSum += CATEGORY_WEIGHTS[cat];
    }
    if (activeWeightSum <= 0) activeWeightSum = 1;

    let weightedTotal = 0;
    let verifiedWeightedTotal = 0;
    let claimedOnlyWeightedTotal = 0;

    for (const [cat, items] of grouped.entries()) {
      const normalizedCatWeight = CATEGORY_WEIGHTS[cat] / activeWeightSum;
      const count = items.length;
      if (count === 0) continue;

      let catScoreSum = 0;
      let catVerifiedSum = 0;
      let catClaimedSum = 0;

      for (const item of items) {
        const status: RequirementEvidenceStatus =
          item.evidenceStatus in EVIDENCE_MULTIPLIERS ? item.evidenceStatus : "MISSING";
        const mult = EVIDENCE_MULTIPLIERS[status];
        catScoreSum += mult;

        if (status === "VERIFIED") {
          catVerifiedSum += 1.0;
        } else if (status === "PARTIAL") {
          catVerifiedSum += 0.75;
        } else if (status === "CLAIMED_ONLY") {
          catClaimedSum += 1.0;
        }
      }

      weightedTotal += normalizedCatWeight * (catScoreSum / count);
      verifiedWeightedTotal += normalizedCatWeight * (catVerifiedSum / count);
      claimedOnlyWeightedTotal += normalizedCatWeight * (catClaimedSum / count);
    }

    const jdMatchScore = clampScore(weightedTotal * 100);
    const verifiedMatchScore = clampScore(verifiedWeightedTotal * 100);
    const claimedOnlyScore = clampScore(claimedOnlyWeightedTotal * 100);

    let combinedScore = clampScore(jdMatchScore * clampedFitWeight + safeTrust * trustWeight);

    // Safety cap: tampered/high-risk profiles (trustScore < 50) cannot exceed 59 combined
    if (safeTrust < 50) {
      combinedScore = Math.min(59, combinedScore);
    }

    const requiredItems = requirementMatches.filter((m) => m.category === "REQUIRED_SKILL");
    const totalRequiredCount = requiredItems.length;
    const matchedRequiredCount = requiredItems.filter(
      (m) =>
        m.evidenceStatus === "VERIFIED" ||
        m.evidenceStatus === "PARTIAL" ||
        m.evidenceStatus === "CLAIMED_ONLY"
    ).length;

    let verdict: MatchVerdictType;
    if (safeTrust < 50) {
      verdict = combinedScore >= 50 ? "PARTIAL_MATCH" : "LOW_MATCH";
    } else if (combinedScore >= 75 && verifiedMatchScore >= 55) {
      verdict = "STRONG_MATCH";
    } else if (jdMatchScore >= 60 && claimedOnlyScore >= 20) {
      verdict = "GOOD_FIT_VERIFY_CLAIMS";
    } else if (combinedScore >= 50) {
      verdict = "PARTIAL_MATCH";
    } else {
      verdict = "LOW_MATCH";
    }

    return {
      jdMatchScore,
      verifiedMatchScore,
      claimedOnlyScore,
      combinedScore,
      verdict,
      matchedRequiredCount,
      totalRequiredCount,
    };
  }
}
