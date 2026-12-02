import { TrustScoreBreakdown } from '@verisphere/shared-types';

export class TrustCalculator {
  /**
   * Calculates the overall trust score based on individual confidence factors.
   * Weightings:
   * - Github Evidence (Does the code match the claims?): 30%
   * - Academic Score (Are the degrees and institutions verified?): 20%
   * - Resume Consistency (Are the dates/skills internally consistent?): 20%
   * - Contribution Confidence (Are they actually writing the code?): 15%
   * - Activity Confidence (Is the commit history realistic?): 15%
   *
   * Certificate Forensics Penalties:
   * - Tampered / Fake certificate (< 50): deduct 35 pts and cap overall score at 55 (High Risk / Review)
   * - Suspicious / Edited certificate (50–74): deduct 15 pts and cap overall score at 74 (Review)
   */
  public calculateOverallScore(scores: Omit<TrustScoreBreakdown, 'overallScore'>): TrustScoreBreakdown {
    const weightedScore = Math.round(
      (scores.githubEvidence * 0.30) +
      (scores.academicScore * 0.20) +
      (scores.resumeConsistency * 0.20) +
      (scores.contributionConfidence * 0.15) +
      (scores.activityConfidence * 0.15)
    );

    let finalScore = weightedScore;

    if (scores.certificateValidity < 50) {
      finalScore = Math.min(55, Math.max(0, finalScore - 35));
    } else if (scores.certificateValidity < 75) {
      finalScore = Math.min(74, Math.max(0, finalScore - 15));
    }

    return {
      ...scores,
      overallScore: finalScore
    };
  }
}
