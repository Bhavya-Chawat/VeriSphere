import puppeteer from 'puppeteer';
import handlebars from 'handlebars';
import fs from 'fs/promises';
import path from 'path';
import { AILayer } from '@verisphere/ai-layer';

export class PdfGeneratorService {
  private async launchBrowser() {
    const candidates = [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      process.env.CHROME_EXECUTABLE_PATH,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe')
        : undefined,
    ].filter((p): p is string => Boolean(p));

    let executablePath: string | undefined;
    for (const candidate of candidates) {
      try {
        await fs.access(candidate);
        executablePath = candidate;
        break;
      } catch {
        // Try next candidate
      }
    }

    return puppeteer.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  }

  public async generateReport(job: any): Promise<Buffer> {
    const templatePath = path.join(__dirname, '../../templates/report.hbs');
    const templateContent = await fs.readFile(templatePath, 'utf-8');
    
    const template = handlebars.compile(templateContent);
    
    // Parse data safely
    const candidateName = job.candidate ? `${job.candidate.firstName} ${job.candidate.lastName}` : "Unknown Candidate";
    const candidateEmail = job.candidate?.email || "N/A";
    const githubUrl = job.candidate?.githubUrl || "#";
    const githubUsername = githubUrl.split('/').pop() || "Unknown";
    
    let reportData: any = {};
    let githubMetrics: any = {};
    let resumeData: any = {};
    
    if (job.report) {
      reportData = job.report;
    }
    if (job.githubMetricsJson) try { githubMetrics = JSON.parse(job.githubMetricsJson); } catch (e) {}
    if (job.resumeDataJson) try { resumeData = JSON.parse(job.resumeDataJson); } catch (e) {}
    
    let certificateData: any[] = [];
    if (job.certificateDataJson) {
      try {
        const parsedCerts = JSON.parse(job.certificateDataJson);
        certificateData = Array.isArray(parsedCerts) ? parsedCerts : [parsedCerts];
      } catch (e) {}
    }

    let semanticMatches: any[] = [];
    try {
      if (reportData.semanticMatchJson) semanticMatches = JSON.parse(reportData.semanticMatchJson);
    } catch {}
    let riskIndicatorsList: any[] = [];
    try {
      if (reportData.riskIndicatorsJson) riskIndicatorsList = JSON.parse(reportData.riskIndicatorsJson);
    } catch {}

    const buildFallbackAiReport = () => {
      const verified = semanticMatches.filter(
        (m: any) => m?.evidenceLevel === 'STRONG' || m?.evidenceLevel === 'MODERATE'
      );
      const unverified = semanticMatches.filter(
        (m: any) => m?.evidenceLevel !== 'STRONG' && m?.evidenceLevel !== 'MODERATE'
      );
      const totalClaimed = semanticMatches.length;
      const coveragePct = totalClaimed > 0 ? `${Math.round((verified.length / totalClaimed) * 100)}%` : 'N/A';
      const langs = Array.isArray(githubMetrics?.verifiedLanguages)
        ? githubMetrics.verifiedLanguages.slice(0, 8)
        : Object.keys(githubMetrics?.languageDistribution || {}).slice(0, 8);
      const reposCount = githubMetrics?.publicReposCount ?? githubMetrics?.analyzedRepos?.length ?? 0;
      const certStatus =
        certificateData.length === 0
          ? 'NOT PROVIDED'
          : certificateData.some((c: any) => (c?.trustScore ?? 100) < 60)
          ? 'SUSPICIOUS'
          : 'VALID';

      return {
        executiveSummary:
          reportData.findingsSummary ||
          `${candidateName} achieved an overall VeriSphere Trust Score of ${reportData.trustScore ?? 0}/100 across resume, GitHub, and credential checks.`,
        resumeVerificationDashboard: {
          claimedSkillsCount: totalClaimed,
          verifiedSkillsCount: verified.length,
          unverifiedSkillsCount: unverified.length,
          falselyClaimedSkills: unverified.map((m: any) => m.claimedSkill || m.skill).filter(Boolean).slice(0, 12),
          verificationCoverage: coveragePct,
        },
        githubVerificationDashboard: {
          repositoryCount: reposCount,
          verifiedTechnologies: Array.isArray(githubMetrics?.verifiedSkills) ? githubMetrics.verifiedSkills.length : verified.length,
          ownershipScore: Math.round(githubMetrics?.ownershipScore ?? reportData.trustScore ?? 0),
          activityScore: Math.round(githubMetrics?.activityScore ?? reportData.trustScore ?? 0),
          certificateStatus: certStatus,
          languagesUsed: langs,
        },
        githubAnalysisSummary: `Analyzed ${reposCount} public repositories with ${githubMetrics?.totalCommitsCollected ?? 0} commits collected across ${langs.join(', ') || 'detected languages'}.`,
        riskIndicators: riskIndicatorsList.map((r: any) => r?.description || r?.category).filter(Boolean).slice(0, 8),
        certificateVerificationDashboard:
          certificateData.length > 0
            ? `${certificateData.length} certificate(s) inspected via PDF metadata and cryptographic hash checks (Status: ${certStatus}).`
            : '',
        finalHiringRecommendation:
          (reportData.trustScore ?? 0) >= 75
            ? 'High evidence alignment. Recommended to proceed with technical interviews.'
            : (reportData.trustScore ?? 0) >= 55
            ? 'Moderate evidence alignment. Probe unverified resume claims during interviews.'
            : 'Significant discrepancies or limited evidence detected. Manual verification recommended.',
      };
    };

    const aiLayer = new AILayer();
    let aiReport: any;
    try {
      aiReport = await aiLayer.generateProfessionalReport({
        jobId: job.id,
        candidate: job.candidate
          ? {
              firstName: job.candidate.firstName,
              lastName: job.candidate.lastName,
              email: job.candidate.email,
              githubUrl: job.candidate.githubUrl,
            }
          : {},
        report: {
          trustScore: reportData.trustScore,
          findingsSummary: reportData.findingsSummary,
          semanticMatches: semanticMatches.slice(0, 20),
          riskIndicators: riskIndicatorsList.slice(0, 8),
        },
        githubMetrics: {
          githubUsername: githubMetrics?.githubUsername,
          publicReposCount: githubMetrics?.publicReposCount,
          totalCommitsCollected: githubMetrics?.totalCommitsCollected,
          verifiedLanguages: (githubMetrics?.verifiedLanguages || []).slice(0, 10),
          verifiedSkills: (githubMetrics?.verifiedSkills || []).slice(0, 25),
        },
        certificateData: certificateData.map((c: any) => ({
          title: c?.title,
          issuer: c?.issuer,
          trustScore: c?.trustScore,
        })),
      });
    } catch (err: any) {
      console.warn(
        `[PdfGenerator] AI report generation failed (${err?.message || err}); using deterministic fallback.`
      );
      aiReport = buildFallbackAiReport();
    }

    let highlightedResume = resumeData.rawText || "No resume data available.";
    const falselyClaimedSkills = aiReport.resumeVerificationDashboard?.falselyClaimedSkills || [];
    
    // Highlight falsely claimed skills
    falselyClaimedSkills.forEach((skill: string) => {
      if (skill && skill.trim() !== '') {
        const escapedSkill = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(?<!\\w)(${escapedSkill})(?!\\w)`, 'gi');
        highlightedResume = highlightedResume.replace(regex, `<span style="color: #9B1C1C; font-weight: 600; background: #FDE8E8; padding: 0 4px; border-radius: 4px;">$1 <span class="badge badge-red" style="font-size: 7pt;">⚠ Unverified Skill</span></span>`);
      }
    });

    // The resume text should be left as raw string to preserve its exact original formatting via CSS white-space: pre-wrap

    const data = {
      jobId: job.id,
      timestamp: new Date().toLocaleString(),
      candidateName,
      candidateEmail,
      githubUrl,
      githubUsername,
      trustScore: reportData.trustScore || 0,
      
      aiReport,
      highlightedResume
    };

    const html = template(data);

    const browser = await this.launchBrowser();
    try {
      const page = await browser.newPage();

      await page.setContent(html, { waitUntil: 'load' });

      const pdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '0', bottom: '0', left: '0', right: '0' }
      });

      return Buffer.from(pdfBuffer);
    } finally {
      await browser.close();
    }
  }

  public async generateBatchSummary(summaryData: any): Promise<Buffer> {
    const templatePath = path.join(__dirname, '../../templates/batch-summary.hbs');
    const templateContent = await fs.readFile(templatePath, 'utf-8');
    const template = handlebars.compile(templateContent);
    const html = template(summaryData);

    const browser = await this.launchBrowser();
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      const pdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '0', bottom: '0', left: '0', right: '0' },
      });
      return Buffer.from(pdfBuffer);
    } finally {
      await browser.close();
    }
  }
}
