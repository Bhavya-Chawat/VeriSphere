import fs from 'fs';
import path from 'path';
import { AuditReport } from '@verisphere/shared-types';

export class MockAIProvider {
  /**
   * Generates a hardcoded mock AI response for demonstration.
   */
  public async analyzeCandidate(resumeText: string, githubMetrics: any): Promise<Partial<AuditReport>> {
    console.log("[Mock AI] Generating dynamic candidate analysis using local fallback...");
    
    // Simulate network delay
    await new Promise(resolve => setTimeout(resolve, 1500));
    
    // Extract candidate name from our generated resume string if possible
    let candidateName = "Candidate";
    if (resumeText.includes(" - Candidate Profile.")) {
      candidateName = resumeText.split(" - Candidate Profile.")[0];
    }
    
    // Extract skills if passed
    let skillsStr = "various technologies";
    if (resumeText.includes("Detected skills from GitHub: ")) {
      skillsStr = resumeText.split("Detected skills from GitHub: ")[1].replace(".", "");
    }
    
    const hasGitHub = githubMetrics && githubMetrics.githubUsername !== "unknown" && githubMetrics.publicReposCount > 0;
    
    const trustScore = hasGitHub ? {
      overallScore: 85,
      resumeConsistency: 90,
      githubEvidence: 88,
      certificateValidity: 100,
      contributionConfidence: 80,
      activityConfidence: 82
    } : {
      overallScore: 40,
      resumeConsistency: 50,
      githubEvidence: 10,
      certificateValidity: 100,
      contributionConfidence: 10,
      activityConfidence: 10
    };

    let semanticMatches: any[] = [];
    if (hasGitHub && githubMetrics.analyzedRepos) {
      const matchMap = new Map<string, any>();
      for (const repo of githubMetrics.analyzedRepos) {
        const skillName = repo.language || "General Programming";
        if (!matchMap.has(skillName)) {
          const confScore = Math.round((0.85 + (Math.random() * 0.1)) * 100) / 100;
          matchMap.set(skillName, {
            claimedSkill: skillName,
            matchedRepo: repo.name,
            evidenceLevel: confScore > 0.7 ? "STRONG" : "MODERATE",
            notes: `Found substantial activity in repository '${repo.name}' with ${repo.commits || 'multiple'} commits`,
            confidenceScore: confScore
          });
        }
      }
      semanticMatches = Array.from(matchMap.values());
    } else {
      semanticMatches = [{
        claimedSkill: "General Development",
        matchedRepo: "None",
        evidenceLevel: "NONE",
        notes: "No GitHub repositories found to verify skill claims.",
        confidenceScore: 0.1
      }];
    }

    // Extract academic profile from resume text (best effort)
    let academicProfile: any = {
      institutionName: "",
      degreeName: "",
      branchOrSpecialization: "",
      cgpaOrPercentage: "",
      graduationYear: "",
      enrollmentYear: "",
      honors: [],
      certifications: []
    };

    // Try to detect institution, degree, year patterns from raw resume text
    const educationPatterns = [
      /(?:university|college|institute|school)\s+(?:of\s+)?([\w\s,]+)/gi,
      /(?:B\.?Tech|B\.?E|B\.?Sc|M\.?Tech|M\.?S|M\.?Sc|MBA|PhD|Ph\.?D)/gi,
    ];
    const yearPattern = /\b(20\d{2}|19\d{2})\b/g;
    const years = (resumeText.match(yearPattern) || []).map(Number).sort();
    if (years.length >= 2) {
      academicProfile.enrollmentYear = String(years[0]);
      academicProfile.graduationYear = String(years[years.length > 2 ? years.length - 2 : years.length - 1]);
    }

    const mockReport: any = {
      findingsSummary: `${candidateName} appears to have experience with ${skillsStr}. ${hasGitHub ? "GitHub activity supports these claims." : "Insufficient GitHub evidence to fully verify profile."}`,
      trustScore,
      semanticMatches,
      academicProfile,
      contradictions: hasGitHub ? [] : ["Claimed developer experience but no GitHub evidence provided"],
      riskIndicators: hasGitHub ? [] : [{
        type: "LACK_OF_EVIDENCE",
        description: "Candidate profile lacks sufficient public repository activity.",
        level: "MEDIUM"
      }],
      unsupportedClaims: [],
      interviewQuestions: [
        {
          category: "Technical Validation",
          question: `Walk me through the architecture of your most active repository.`,
          reason: "To verify deep technical understanding of the technologies used."
        },
        {
          category: "Experience Validation",
          question: "Describe a complex backend system you designed from scratch.",
          reason: "To validate system design experience claimed on resume."
        }
      ]
    };
    
    return mockReport as Partial<AuditReport>;
  }

  public async parseJobDescription(jdText: string): Promise<any> {
    const text = (jdText || '').trim();
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const firstLine = lines[0] || 'Software Engineer';
    const title = firstLine.length <= 80 ? firstLine.replace(/^(job title|role|position)\s*:\s*/i, '') : 'Software Engineer';

    const knownSkills = [
      'TypeScript', 'JavaScript', 'Python', 'Java', 'C++', 'Go', 'Rust',
      'React', 'Next.js', 'Node.js', 'Express', 'Django', 'FastAPI', 'Spring Boot',
      'PostgreSQL', 'MongoDB', 'Redis', 'MySQL', 'Prisma', 'GraphQL', 'REST',
      'Docker', 'Kubernetes', 'AWS', 'GCP', 'Azure', 'CI/CD', 'Git',
      'Machine Learning', 'PyTorch', 'TensorFlow', 'Tailwind CSS', 'SQL'
    ];
    const lower = text.toLowerCase();
    const foundSkills = knownSkills.filter((skill) => {
      const escaped = skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<!\\w)${escaped}(?!\\w)`, 'i').test(lower);
    });

    const requiredSkills = foundSkills.slice(0, 8);
    const preferredSkills = foundSkills.slice(8, 13);
    if (requiredSkills.length === 0) {
      requiredSkills.push('JavaScript', 'Git', 'SQL');
    }

    const yearsMatch = text.match(/(\d+)\+?\s*(?:years|yrs)\s*(?:of\s+)?experience/i);
    const minYearsExperience = yearsMatch ? parseInt(yearsMatch[1], 10) : null;

    const eduReqs: string[] = [];
    if (/(b\.?tech|b\.?e\.?|b\.?s\.?|bachelor|computer science|engineering)/i.test(text)) {
      eduReqs.push("Bachelor's degree in Computer Science or related field");
    }

    return {
      title,
      seniority: /senior|staff|lead/i.test(text) ? 'Senior' : /intern/i.test(text) ? 'Intern' : 'Mid',
      minYearsExperience,
      requiredSkills,
      preferredSkills,
      educationRequirements: eduReqs,
      domainKeywords: foundSkills.slice(0, 4),
      responsibilitiesSummary: lines.slice(0, 3).join(' ').slice(0, 260) || 'Build and maintain software systems.',
    };
  }

  public async evaluateJdMatch(payload: {
    requirements: any;
    resumeText: string;
    githubMetrics: any;
    semanticMatches: any[];
    academicVerification: any[];
    certificateValidityScore: number;
    trustScore: number;
    riskIndicators: any[];
  }): Promise<any> {
    const reqs = payload.requirements || {};
    const resumeLower = (payload.resumeText || '').toLowerCase();
    const verifiedSkills = new Set<string>([
      ...((payload.githubMetrics?.verifiedSkills || []).map((s: string) => s.toLowerCase())),
      ...((payload.githubMetrics?.verifiedLanguages || []).map((s: string) => s.toLowerCase())),
    ]);
    const repos: any[] = Array.isArray(payload.githubMetrics?.analyzedRepos)
      ? payload.githubMetrics.analyzedRepos
      : [];
    const semanticStrong = new Set<string>(
      (payload.semanticMatches || [])
        .filter((m: any) => m.evidenceLevel === 'STRONG')
        .map((m: any) => String(m.claimedSkill || '').toLowerCase())
    );

    const matchSkill = (skill: string, category: 'REQUIRED_SKILL' | 'PREFERRED_SKILL') => {
      const lower = skill.toLowerCase();
      const matchedRepo = repos.find(
        (r: any) =>
          String(r.language || '').toLowerCase() === lower ||
          (Array.isArray(r.technologies) && r.technologies.some((t: string) => t.toLowerCase().includes(lower)))
      );
      if (verifiedSkills.has(lower) || semanticStrong.has(lower) || matchedRepo) {
        return {
          requirement: skill,
          category,
          evidenceStatus: 'VERIFIED',
          evidenceSource: 'GITHUB',
          matchedArtifact: matchedRepo?.name || payload.githubMetrics?.githubUsername || 'GitHub Profile',
          notes: `Verified in candidate's GitHub activity${matchedRepo ? ` (${matchedRepo.name})` : ''}.`,
        };
      }
      if (resumeLower.includes(lower)) {
        return {
          requirement: skill,
          category,
          evidenceStatus: 'CLAIMED_ONLY',
          evidenceSource: 'RESUME',
          notes: `Listed on resume, but no public GitHub or certificate evidence was detected.`,
        };
      }
      return {
        requirement: skill,
        category,
        evidenceStatus: 'MISSING',
        evidenceSource: 'NONE',
        notes: `Not found in candidate's resume or verified GitHub repositories.`,
      };
    };

    const requirementMatches: any[] = [
      ...(reqs.requiredSkills || []).map((s: string) => matchSkill(s, 'REQUIRED_SKILL')),
      ...(reqs.preferredSkills || []).map((s: string) => matchSkill(s, 'PREFERRED_SKILL')),
    ];

    if (Array.isArray(reqs.educationRequirements) && reqs.educationRequirements.length > 0) {
      const acad = payload.academicVerification?.[0];
      const verified = Boolean(acad?.institutionVerified || acad?.domainMatch);
      requirementMatches.push({
        requirement: reqs.educationRequirements[0],
        category: 'EDUCATION',
        evidenceStatus: verified ? 'VERIFIED' : acad ? 'CLAIMED_ONLY' : 'MISSING',
        evidenceSource: verified ? 'ACADEMIC' : acad ? 'RESUME' : 'NONE',
        matchedArtifact: acad?.normalizedInstitution || acad?.claimedInstitution,
        notes: verified
          ? `Academic background verified (${acad?.normalizedInstitution || 'accredited institution'}).`
          : 'Education claimed on resume without institutional domain verification.',
      });
    }

    const missingCriticalSkills = requirementMatches
      .filter((m) => m.category === 'REQUIRED_SKILL' && (m.evidenceStatus === 'MISSING' || m.evidenceStatus === 'CONTRADICTORY'))
      .map((m) => m.requirement);

    const probeTargets = requirementMatches
      .filter((m) => m.category === 'REQUIRED_SKILL' && (m.evidenceStatus === 'CLAIMED_ONLY' || m.evidenceStatus === 'MISSING'))
      .slice(0, 3);

    const tailoredInterviewQuestions = probeTargets.map((m) => ({
      question: `Can you walk through a concrete production problem you solved using ${m.requirement}, including trade-offs and debugging steps?`,
      targetedRequirement: m.requirement,
      reason:
        m.evidenceStatus === 'CLAIMED_ONLY'
          ? `Candidate claimed ${m.requirement} on resume without verifiable public repository evidence.`
          : `${m.requirement} is a required JD skill missing from the candidate's profile.`,
    }));

    const verifiedCount = requirementMatches.filter((m) => m.evidenceStatus === 'VERIFIED').length;
    const claimedCount = requirementMatches.filter((m) => m.evidenceStatus === 'CLAIMED_ONLY').length;

    return {
      requirementMatches,
      missingCriticalSkills,
      fitSummary: `Candidate has ${verifiedCount} evidence-verified requirement(s), ${claimedCount} resume-only claim(s), and ${missingCriticalSkills.length} missing critical skill(s) for ${reqs.title || 'this role'}.`,
      tailoredInterviewQuestions,
    };
  }
}

