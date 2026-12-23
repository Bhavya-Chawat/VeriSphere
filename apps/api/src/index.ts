import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import * as dotenv from "dotenv";
import path from "path";

// Load environment variables
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

import { prisma } from "./infrastructure/db/prisma-client";
import { initMongoDb, mongoManager } from "./infrastructure/db/mongo-client";
import { createVerificationRouter } from "./infrastructure/routes/verification-routes";
import { createForensicsRouter } from "./modules/forensics/forensics.routes";
import { UploadCandidateUseCase } from "./application/use-cases/upload-candidate";
import { VerificationOrchestrator } from "./application/verification-orchestrator";
import { mapRelationalJobToLegacyShape } from "./application/services/report-mapper";

const app = express();
const PORT = process.env.PORT || 4000;

app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));
app.use(morgan("combined"));

// Normalized Relational Repository Implementations
const mockCandidateRepo = {
  findById: async (id: string) => prisma.candidate.findUnique({ where: { id } }) as any,
  findByEmail: async (email: string) =>
    prisma.candidate.findUnique({ where: { email: email.trim().toLowerCase() } }) as any,
  create: async (c: any) => {
    const cleanEmail = (c.email || "test@example.com").trim().toLowerCase();
    const newGithubUrl = c.githubUrl ? c.githubUrl.trim() : null;

    // Never preserve stale bogus GitHub URLs (e.g. /LinkedIn, /LeetCode, /Built) from earlier runs
    let githubUpdateValue: string | null | undefined = newGithubUrl || undefined;
    if (!newGithubUrl) {
      const existing = await prisma.candidate.findUnique({
        where: { email: cleanEmail },
        select: { githubUrl: true },
      });
      if (existing?.githubUrl) {
        const lowerExisting = existing.githubUrl.toLowerCase();
        if (
          lowerExisting.endsWith("/linkedin") ||
          lowerExisting.endsWith("/leetcode") ||
          lowerExisting.endsWith("/built")
        ) {
          githubUpdateValue = null;
        }
      }
    }

    const candidate = await prisma.candidate.upsert({
      where: { email: cleanEmail },
      update: {
        firstName: (c.firstName || "John").trim(),
        lastName: (c.lastName || "Doe").trim(),
        institutionalEmail: c.institutionalEmail ? c.institutionalEmail.trim() : undefined,
        phone: c.phone ? c.phone.trim() : undefined,
        githubUrl: githubUpdateValue,
      },
      create: {
        firstName: (c.firstName || "John").trim(),
        lastName: (c.lastName || "Doe").trim(),
        email: cleanEmail,
        institutionalEmail: c.institutionalEmail ? c.institutionalEmail.trim() : null,
        phone: c.phone ? c.phone.trim() : null,
        githubUrl: newGithubUrl,
      },
    });
    return candidate as any;
  },
  listAll: async (org: string) => prisma.candidate.findMany() as any,
};

const mockJobRepo = {
  findById: async (id: string) => {
    const job = await prisma.verificationJob.findUnique({
      where: { id },
      include: {
        batch: {
          include: {
            jobDescription: {
              select: {
                id: true,
                title: true,
                fileName: true,
                requirementsJson: true,
                createdAt: true,
              },
            },
          },
        },
        jdMatch: {
          include: {
            jobDescription: {
              select: {
                id: true,
                title: true,
                fileName: true,
                requirementsJson: true,
                createdAt: true,
              },
            },
          },
        },
        report: {
          include: {
            riskIndicators: true,
            contradictionItems: true,
          },
        },
        certificates: true,
        candidate: {
          include: {
            institution: true,
            educations: { include: { institution: true } },
            certificates: true,
            githubProfile: { include: { repositories: true } },
            skills: { include: { skill: true } },
          },
        },
      },
    });
    return mapRelationalJobToLegacyShape(job);
  },
  create: async (cId: string, batchId?: string, ownerEmail?: string) => {
    const cleanOwner =
      typeof ownerEmail === "string" && ownerEmail.trim()
        ? ownerEmail.trim().toLowerCase()
        : null;
    const job = await prisma.verificationJob.create({
      data: {
        candidateId: cId,
        batchId: batchId || null,
        ownerEmail: cleanOwner,
        status: "QUEUED",
      },
    });
    return job as any;
  },
  updateStatus: async (jId: string, status: string, error?: string) => {},
  saveResults: async () => {},
} as any;

const orchestrator = new VerificationOrchestrator();
const uploadUseCase = new UploadCandidateUseCase(mockCandidateRepo, mockJobRepo, orchestrator);

// Health Check
app.get("/health", (req, res) => {
  const mongo = mongoManager.getStatus();
  res.status(200).json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    databases: {
      postgres: "configured",
      mongodb: mongo.connected
        ? `connected (${mongo.dbName})`
        : mongo.configured
        ? "degraded (retrying)"
        : "not configured (PostgreSQL-only mode)",
    },
  });
});

// Route mount
app.use("/api/verification", createVerificationRouter(uploadUseCase, mockJobRepo));
app.use("/api/forensics", createForensicsRouter());

// Global Error Handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error("[Global Error]", err);
  if (err?.name === "MulterError") {
    const msg =
      err.code === "LIMIT_FILE_SIZE"
        ? "Uploaded file exceeds the 15MB size limit."
        : err.code === "LIMIT_FILE_COUNT"
        ? "Too many files uploaded in a single request."
        : err.message || "Invalid file upload.";
    return res.status(400).json({ success: false, error: msg });
  }
  res.status(err.status || 500).json({
    success: false,
    error: err.message || "Internal Server Error",
  });
});

app.listen(PORT, () => {
  console.log(`[VeriSphere API] Running on http://localhost:${PORT}`);
  // Non-blocking MongoDB bootstrap (creates 5 schema-validated collections + indexes + 90d TTL)
  void initMongoDb();
});
