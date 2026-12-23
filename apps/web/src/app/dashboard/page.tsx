"use client";

import { useState, useEffect, Suspense, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Search,
  CheckCircle2,
  Clock,
  AlertTriangle,
  XCircle,
  ChevronRight,
  BarChart2,
  Users,
  TrendingUp,
  Zap,
  Layers,
  Calendar,
  FolderOpen,
  Loader2,
  FileDown,
  Briefcase,
  SlidersHorizontal,
  Upload,
  ClipboardList,
  FileText,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/components/auth-provider";
import { useVerisphereStore, CachedBatchSummary } from "@/hooks/use-store";

function computeDynamicCombinedScore(
  jdMatchScore: number,
  trustScore: number,
  fitWeightPct: number
): number {
  const fitW = Math.max(0, Math.min(100, fitWeightPct)) / 100;
  let score = Math.round(jdMatchScore * fitW + trustScore * (1 - fitW));
  if (trustScore < 50) {
    score = Math.min(59, score);
  }
  return Math.max(0, Math.min(100, score));
}

function VerdictBadge({ verdict }: { verdict?: string | null }) {
  if (!verdict) return null;
  const map: Record<string, { cls: string; label: string }> = {
    STRONG_MATCH: { cls: "bg-emerald-100 text-emerald-700", label: "Strong Match" },
    GOOD_FIT_VERIFY_CLAIMS: { cls: "bg-amber-100 text-amber-800", label: "Verify Claims" },
    PARTIAL_MATCH: { cls: "bg-blue-100 text-blue-700", label: "Partial Match" },
    LOW_MATCH: { cls: "bg-red-100 text-red-700", label: "Low Match" },
  };
  const v = map[verdict] || { cls: "bg-slate-100 text-slate-600", label: verdict };
  return (
    <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold ${v.cls}`}>
      {v.label}
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { color: string; icon: React.ReactNode; label: string }> = {
    COMPLETED: {
      color: "bg-emerald-100 text-emerald-700",
      icon: <CheckCircle2 size={12} />,
      label: "Completed",
    },
    FAILED: {
      color: "bg-red-100 text-red-700",
      icon: <XCircle size={12} />,
      label: "Failed",
    },
    ANALYZING: {
      color: "bg-blue-100 text-blue-700",
      icon: <Zap size={12} />,
      label: "Analyzing",
    },
    QUEUED: {
      color: "bg-slate-100 text-slate-600",
      icon: <Clock size={12} />,
      label: "Queued",
    },
    DOWNLOADING: {
      color: "bg-amber-100 text-amber-700",
      icon: <Clock size={12} />,
      label: "Downloading",
    },
  };
  const s = map[status] || map["QUEUED"];
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold ${s.color}`}
    >
      {s.icon} {s.label}
    </span>
  );
}

function ScoreRing({ score }: { score: number }) {
  const color = score >= 75 ? "#10B981" : score >= 50 ? "#F59E0B" : "#EF4444";
  const circ = 2 * Math.PI * 18;
  return (
    <div className="relative w-12 h-12">
      <svg viewBox="0 0 44 44" className="w-full h-full -rotate-90">
        <circle cx="22" cy="22" r="18" fill="none" stroke="var(--border)" strokeWidth="4" />
        <circle
          cx="22"
          cy="22"
          r="18"
          fill="none"
          stroke={color}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${circ}`}
          strokeDashoffset={`${circ * (1 - score / 100)}`}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="text-xs font-bold" style={{ color }}>
          {score}
        </span>
      </div>
    </div>
  );
}

function formatBatchTitle(isoDate: string): { dateDay: string; time: string } {
  const d = new Date(isoDate);
  const shortDate = d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
  });
  const shortDay = d.toLocaleDateString("en-IN", {
    weekday: "short",
  });
  const timeStr = d.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  return {
    dateDay: `${shortDate}, ${shortDay}`,
    time: timeStr,
  };
}

function DashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialBatchParam = searchParams.get("batchId");
  const { user, effectiveRole, billing, loading: authLoading, consumeCredits } = useAuth();
  const isOrg = effectiveRole === "org" || effectiveRole === "admin";

  // Instant cache from Zustand (0ms render on tab switches, strictly scoped per user email)
  const {
    dashboardJobs,
    dashboardBatches,
    dashboardOwnerEmail,
    dashboardLoaded,
    setDashboardData,
    clearDashboardData,
  } = useVerisphereStore();

  const currentUserEmail = user?.email ? user.email.trim().toLowerCase() : null;
  const cacheMatchesUser = Boolean(
    dashboardLoaded && currentUserEmail && dashboardOwnerEmail === currentUserEmail
  );

  const [apiKey, setApiKey] = useState<string | null>(() =>
    typeof window !== "undefined" ? localStorage.getItem("verisphere_api_key") : null
  );
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(initialBatchParam);
  const [batchScopedJobs, setBatchScopedJobs] = useState<any[] | null>(null);
  const [loading, setLoading] = useState(!cacheMatchesUser);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [loadingBatchJobs, setLoadingBatchJobs] = useState(false);
  const [downloadingBatchId, setDownloadingBatchId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  // Fit vs Trust interactive ranking controls
  const [fitWeightPct, setFitWeightPct] = useState<number>(60);
  const [sortBy, setSortBy] = useState<"combined" | "jdMatch" | "trust">("combined");
  const [verdictFilter, setVerdictFilter] = useState<string>("ALL");

  // Attach / Replace JD Modal state (for re-matching existing batches)
  const [jdModalOpen, setJdModalOpen] = useState(false);
  const [jdModalMode, setJdModalMode] = useState<"file" | "text">("file");
  const [jdModalFile, setJdModalFile] = useState<File | null>(null);
  const [jdModalTitle, setJdModalTitle] = useState("");
  const [jdModalText, setJdModalText] = useState("");
  const [isRematching, setIsRematching] = useState(false);
  const [rematchPollingJdId, setRematchPollingJdId] = useState<string | null>(null);

  const lastFetchedEmailRef = useRef<string | null>(null);
  const redirectedRef = useRef(false);

  useEffect(() => {
    if (initialBatchParam) {
      setSelectedBatchId(initialBatchParam);
    }
  }, [initialBatchParam]);

  // Single deduplicated fetch scoped strictly to the logged-in user's account email
  // (Reads fresh Zustand store via getState() to avoid dependency-loop re-renders!)
  useEffect(() => {
    if (authLoading) return;

    if (!currentUserEmail) {
      lastFetchedEmailRef.current = null;
      clearDashboardData();
      if (!redirectedRef.current) {
        redirectedRef.current = true;
        router.replace("/login");
      }
      return;
    }

    redirectedRef.current = false;
    const ownerEmail = currentUserEmail;
    const key = localStorage.getItem("verisphere_api_key") || "demo-api-key-1234";
    if (!localStorage.getItem("verisphere_api_key")) {
      localStorage.setItem("verisphere_api_key", key);
    }
    setApiKey((prev) => (prev === key ? prev : key));

    const store = useVerisphereStore.getState();

    // If cached data belongs to a different account, clear it immediately
    if (store.dashboardOwnerEmail && store.dashboardOwnerEmail !== ownerEmail) {
      clearDashboardData();
      setBatchScopedJobs(null);
      setSelectedBatchId(null);
      lastFetchedEmailRef.current = null;
    }

    if (lastFetchedEmailRef.current === ownerEmail) return;

    const hasInFlightJobs =
      store.dashboardOwnerEmail === ownerEmail &&
      store.dashboardJobs.some(
        (j) => j.status === "ANALYZING" || j.status === "QUEUED" || j.status === "DOWNLOADING"
      );
    const cacheFresh =
      store.dashboardLoaded &&
      store.dashboardOwnerEmail === ownerEmail &&
      !hasInFlightJobs &&
      Date.now() - store.dashboardLastFetchedAt < 15_000;
    if (cacheFresh) {
      lastFetchedEmailRef.current = ownerEmail;
      setLoading(false);
      return;
    }

    lastFetchedEmailRef.current = ownerEmail;
    setLoading(store.dashboardOwnerEmail !== ownerEmail || !store.dashboardLoaded);
    setFetchError(null);

    const reqHeaders = {
      "x-api-key": key,
      "x-user-email": ownerEmail,
    };
    const qs = `ownerEmail=${encodeURIComponent(ownerEmail)}`;

    Promise.all([
      fetch(`http://localhost:4000/api/verification/dashboard?${qs}`, {
        headers: reqHeaders,
      }).then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) {
          throw new Error(body?.details || body?.error || `Dashboard API error (HTTP ${r.status})`);
        }
        return body;
      }),
      fetch(`http://localhost:4000/api/verification/batches?${qs}`, {
        headers: reqHeaders,
      })
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []),
    ])
      .then(([jobsData, batchesData]) => {
        const list = Array.isArray(jobsData) ? jobsData : [];
        const batchList: CachedBatchSummary[] = Array.isArray(batchesData) ? batchesData : [];
        setDashboardData(list, batchList, ownerEmail);
        setFetchError(null);
        setLoading(false);
      })
      .catch((err: any) => {
        const msg = err?.message || "Failed to load verifications from backend.";
        setFetchError(
          msg.includes("Can't reach database server")
            ? "Cannot reach Supabase PostgreSQL (port 5432 blocked by current Wi-Fi/firewall or DB paused). Switch to a mobile hotspot and refresh."
            : msg
        );
        setLoading(false);
      });
  }, [authLoading, currentUserEmail, router, setDashboardData, clearDashboardData]);

  // Fetch exact batch records when a specific batch card is selected (scoped to current user)
  useEffect(() => {
    setVerdictFilter("ALL");
    if (!apiKey || !currentUserEmail) return;
    if (!selectedBatchId) {
      setBatchScopedJobs(null);
      return;
    }

    // Show immediate local filter first (0ms), then confirm from DB
    const localFiltered = dashboardJobs.filter((j) => j.batchId === selectedBatchId);
    setBatchScopedJobs(localFiltered);

    setLoadingBatchJobs(localFiltered.length === 0);
    fetch(
      `http://localhost:4000/api/verification/dashboard?batchId=${encodeURIComponent(
        selectedBatchId
      )}&ownerEmail=${encodeURIComponent(currentUserEmail)}`,
      {
        headers: {
          "x-api-key": apiKey,
          "x-user-email": currentUserEmail,
        },
      }
    )
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) {
          setBatchScopedJobs(data);
        }
        setLoadingBatchJobs(false);
      })
      .catch(() => setLoadingBatchJobs(false));
  }, [selectedBatchId, apiKey, currentUserEmail]);

  const handleDownloadBatchSummary = async (batchId: string) => {
    if (!apiKey) return;
    setDownloadingBatchId(batchId);
    const toastId = toast.loading("Generating Executive Batch Summary PDF...");
    try {
      const res = await fetch(
        `http://localhost:4000/api/verification/batches/${encodeURIComponent(batchId)}/summary/pdf`,
        { headers: { "x-api-key": apiKey } }
      );
      if (!res.ok) {
        throw new Error(`Failed to generate summary PDF (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `VeriSphere_Batch_Summary_${batchId.slice(0, 6)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Batch Summary PDF downloaded!", { id: toastId });
    } catch (err: any) {
      toast.error(err?.message || "Could not generate batch summary PDF.", { id: toastId });
    } finally {
      setDownloadingBatchId(null);
    }
  };

  // Poll batch jobs after attaching/replacing a JD until all completed candidates are re-matched
  useEffect(() => {
    if (!rematchPollingJdId || !selectedBatchId || !apiKey || !currentUserEmail) return;

    let attempts = 0;
    const interval = setInterval(async () => {
      attempts++;
      try {
        const reqHeaders = {
          "x-api-key": apiKey,
          "x-user-email": currentUserEmail,
        };
        const [jobsRes, batchesRes] = await Promise.all([
          fetch(
            `http://localhost:4000/api/verification/dashboard?batchId=${encodeURIComponent(
              selectedBatchId
            )}&ownerEmail=${encodeURIComponent(currentUserEmail)}`,
            { headers: reqHeaders }
          ),
          fetch(
            `http://localhost:4000/api/verification/batches?ownerEmail=${encodeURIComponent(
              currentUserEmail
            )}`,
            { headers: reqHeaders }
          ),
        ]);

        const freshJobs = jobsRes.ok ? await jobsRes.json() : null;
        const freshBatches = batchesRes.ok ? await batchesRes.json() : null;

        if (Array.isArray(freshJobs)) {
          setBatchScopedJobs(freshJobs);
          const completed = freshJobs.filter((j: any) => j.status === "COMPLETED");
          const allMatched =
            completed.length === 0 ||
            completed.every(
              (j: any) => j.jdMatch && j.jdMatch.jobDescriptionId === rematchPollingJdId
            );
          if (allMatched || attempts >= 24) {
            setRematchPollingJdId(null);
            if (allMatched && completed.length > 0) {
              toast.success("All candidates re-matched against the Job Description!");
            }
          }
        }
        if (Array.isArray(freshBatches)) {
          const currentAll = useVerisphereStore.getState().dashboardJobs;
          setDashboardData(currentAll, freshBatches, currentUserEmail);
        }
      } catch {
        // ignore transient error
      }
    }, 2500);

    return () => clearInterval(interval);
  }, [rematchPollingJdId, selectedBatchId, apiKey, currentUserEmail, setDashboardData]);

  const handleRematchBatchJd = async () => {
    if (!selectedBatchId || !apiKey || !currentUserEmail) return;
    if (jdModalMode === "file" && !jdModalFile) {
      toast.error("Please select a Job Description file (PDF, DOCX, or TXT).");
      return;
    }
    if (jdModalMode === "text" && jdModalText.trim().length < 40) {
      toast.error("Please paste at least 40 characters of Job Description text.");
      return;
    }

    const completedInBatch = (batchScopedJobs || []).filter((j) => j.status === "COMPLETED").length;
    const creditCost = Math.max(1, completedInBatch);
    if (billing.credits !== "Unlimited" && billing.credits < creditCost) {
      toast.error(
        `Re-matching ${completedInBatch} candidate${completedInBatch === 1 ? "" : "s"} requires ${creditCost} credit${creditCost === 1 ? "" : "s"}, but you only have ${billing.credits} remaining.`
      );
      router.push("/pricing?reason=limit_reached");
      return;
    }

    setIsRematching(true);
    const toastId = toast.loading("Parsing Job Description & queuing evidence-based re-match...");
    try {
      const formData = new FormData();
      if (jdModalTitle.trim()) {
        formData.append("jobDescriptionTitle", jdModalTitle.trim());
      }
      if (jdModalMode === "file" && jdModalFile) {
        formData.append("jobDescriptionFile", jdModalFile);
      } else {
        formData.append("jobDescriptionText", jdModalText.trim());
      }
      formData.append("orgEmail", currentUserEmail);

      const res = await fetch(
        `http://localhost:4000/api/verification/batches/${encodeURIComponent(
          selectedBatchId
        )}/job-description`,
        {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "x-user-email": currentUserEmail,
          },
          body: formData,
        }
      );

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to attach Job Description.");
      }

      // Deduct credits only after the server confirms the re-match was accepted
      consumeCredits(creditCost);

      toast.success(
        `JD "${data.jobDescription.title}" attached! Re-matching ${data.queuedCount} verified candidate${data.queuedCount === 1 ? "" : "s"} (${creditCost} credit${creditCost === 1 ? "" : "s"} used).`,
        { id: toastId }
      );
      setJdModalOpen(false);
      setJdModalFile(null);
      setJdModalText("");
      setJdModalTitle("");
      setRematchPollingJdId(data.jobDescription.id);
    } catch (err: any) {
      toast.error(err?.message || "Failed to attach Job Description.", { id: toastId });
    } finally {
      setIsRematching(false);
    }
  };

  const allJobs = cacheMatchesUser ? dashboardJobs : [];
  const batches = cacheMatchesUser ? dashboardBatches : [];
  const displayedJobs = selectedBatchId ? batchScopedJobs ?? [] : allJobs;
  const activeBatchObj = batches.find((b) => b.id === selectedBatchId) || null;
  const hasActiveJd = Boolean(
    activeBatchObj?.jobDescription || displayedJobs.some((j) => Boolean(j.jdMatch))
  );

  const filtered = displayedJobs
    .filter((job) => {
      const name = `${job.candidate?.firstName || ""} ${job.candidate?.lastName || ""}`.toLowerCase();
      const email = (job.candidate?.email || "").toLowerCase();
      const q = searchQuery.toLowerCase();
      const matchesSearch = name.includes(q) || email.includes(q);
      const matchesStatus = statusFilter === "ALL" || job.status === statusFilter;
      const matchesVerdict =
        !hasActiveJd ||
        verdictFilter === "ALL" ||
        (job.jdMatch && job.jdMatch.verdict === verdictFilter);
      return matchesSearch && matchesStatus && matchesVerdict;
    })
    .sort((a, b) => {
      if (!hasActiveJd) return 0;
      const trustA = a.report?.trustScore ?? -1;
      const trustB = b.report?.trustScore ?? -1;
      const fitA = a.jdMatch?.jdMatchScore ?? -1;
      const fitB = b.jdMatch?.jdMatchScore ?? -1;
      const combA =
        a.jdMatch && trustA >= 0
          ? computeDynamicCombinedScore(fitA, trustA, fitWeightPct)
          : trustA;
      const combB =
        b.jdMatch && trustB >= 0
          ? computeDynamicCombinedScore(fitB, trustB, fitWeightPct)
          : trustB;

      if (sortBy === "jdMatch") return fitB - fitA;
      if (sortBy === "trust") return trustB - trustA;
      return combB - combA;
    });

  // Top-level Stats
  const completedJobs = allJobs.filter((j) => j.status === "COMPLETED");
  const avgScore =
    completedJobs.length > 0
      ? Math.round(
          completedJobs.reduce((acc, j) => acc + (j.report?.trustScore || 0), 0) /
            completedJobs.length
        )
      : 0;
  const highRisk = completedJobs.filter((j) => (j.report?.trustScore || 0) < 60).length;

  const statCards = [
    {
      label: "Total Verifications",
      value: allJobs.length,
      icon: Users,
      color: "text-blue-500",
      bg: "bg-blue-50",
    },
    {
      label: "Completed",
      value: completedJobs.length,
      icon: CheckCircle2,
      color: "text-emerald-500",
      bg: "bg-emerald-50",
    },
    {
      label: "Avg Trust Score",
      value: avgScore ? `${avgScore}%` : "—",
      icon: TrendingUp,
      color: "text-purple-500",
      bg: "bg-purple-50",
    },
    {
      label: "High Risk Flags",
      value: highRisk,
      icon: AlertTriangle,
      color: "text-amber-500",
      bg: "bg-amber-50",
    },
    ...(isOrg
      ? [
          {
            label: "Batches Verified",
            value: batches.length,
            icon: Layers,
            color: "text-indigo-500",
            bg: "bg-indigo-50",
          },
        ]
      : []),
  ];

  if (authLoading || !currentUserEmail || apiKey === null) {
    return (
      <div className="min-h-screen bg-[var(--bg-page)] flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-[var(--brand-blue)]" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-page)]">
      <div className="max-w-7xl mx-auto px-6 py-10">
        {fetchError && (
          <div className="mb-6 px-4 py-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-3">
            <AlertTriangle size={18} className="text-red-600 shrink-0" />
            <span>{fetchError}</span>
          </div>
        )}
        {/* Top Row Stats */}
        <div
          className={`grid grid-cols-2 ${
            isOrg ? "md:grid-cols-5" : "md:grid-cols-4"
          } gap-4 mb-8`}
        >
          {statCards.map((s) => (
            <div
              key={s.label}
              className="bg-[var(--bg-surface)] border border-[var(--border)] rounded-2xl p-5 shadow-[var(--shadow-sm)]"
            >
              <div className={`w-10 h-10 ${s.bg} rounded-xl flex items-center justify-center mb-3`}>
                <s.icon size={20} className={s.color} />
              </div>
              <div className="text-2xl font-bold text-[var(--text-primary)] mb-0.5">{s.value}</div>
              <div className="text-xs text-[var(--text-secondary)]">{s.label}</div>
            </div>
          ))}
        </div>

        {/* Organization Batch Cards Grid */}
        {isOrg && (
          <div className="mb-8">
            <div className="flex items-center justify-between mb-3.5">
              <div>
                <h2 className="font-heading font-bold text-base text-[var(--text-primary)] flex items-center gap-2">
                  <Layers size={17} className="text-[var(--brand-blue)]" />
                  <span>Verification Batches</span>
                </h2>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Select a batch to filter candidates verified in that upload, or download an executive Batch Summary PDF.
                </p>
              </div>
              <Link
                href="/verify"
                className="px-3.5 py-2 rounded-xl bg-[var(--brand-blue)] text-white text-xs font-semibold hover:bg-blue-700 transition-colors"
              >
                + New Bulk Batch
              </Link>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
              {/* First Card: All Verifications */}
              <button
                type="button"
                onClick={() => setSelectedBatchId(null)}
                className={`text-left p-4 rounded-2xl border transition-colors flex flex-col justify-between min-h-[122px] ${
                  selectedBatchId === null
                    ? "bg-[var(--brand-blue)] text-white border-[var(--brand-blue)] shadow-md"
                    : "bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border)] hover:border-[var(--brand-blue)]/60 shadow-[var(--shadow-sm)]"
                }`}
              >
                <div className="flex items-center justify-between w-full">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      selectedBatchId === null
                        ? "bg-white/20 text-white"
                        : "bg-[var(--brand-blue-light)] text-[var(--brand-blue)]"
                    }`}
                  >
                    <FolderOpen size={16} />
                  </div>
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                      selectedBatchId === null
                        ? "bg-white/20 text-white"
                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {allJobs.length} total
                  </span>
                </div>

                <div className="mt-3">
                  <div className="font-heading font-bold text-sm leading-tight">
                    All Verifications
                  </div>
                  <div
                    className={`text-[11px] mt-0.5 ${
                      selectedBatchId === null ? "text-white/80" : "text-[var(--text-tertiary)]"
                    }`}
                  >
                    Complete candidate table
                  </div>
                </div>
              </button>

              {/* Clickable Batch Cards */}
              {batches.map((batch) => {
                const { dateDay, time } = formatBatchTitle(batch.createdAt);
                const isSelected = selectedBatchId === batch.id;
                const isDownloadingThis = downloadingBatchId === batch.id;

                return (
                  <div
                    key={batch.id}
                    onClick={() => setSelectedBatchId(batch.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") setSelectedBatchId(batch.id);
                    }}
                    className={`cursor-pointer text-left p-4 rounded-2xl border transition-colors flex flex-col justify-between min-h-[122px] ${
                      isSelected
                        ? "bg-[var(--brand-blue)] text-white border-[var(--brand-blue)] shadow-md"
                        : "bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border)] hover:border-[var(--brand-blue)]/60 shadow-[var(--shadow-sm)]"
                    }`}
                  >
                    <div className="flex items-center justify-between w-full gap-1">
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          isSelected
                            ? "bg-white/20 text-white"
                            : "bg-indigo-50 text-indigo-600"
                        }`}
                      >
                        <Calendar size={15} />
                      </div>

                      <div className="flex items-center gap-1">
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                            isSelected
                              ? "bg-white/20 text-white"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {batch.totalJobs} {batch.totalJobs === 1 ? "resume" : "resumes"}
                        </span>
                        <button
                          type="button"
                          title="Download Batch Summary PDF"
                          disabled={isDownloadingThis}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDownloadBatchSummary(batch.id);
                          }}
                          className={`p-1.5 rounded-lg transition-colors ${
                            isSelected
                              ? "hover:bg-white/20 text-white"
                              : "hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--brand-blue)]"
                          }`}
                        >
                          {isDownloadingThis ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : (
                            <FileDown size={14} />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="mt-3">
                      <div className="font-heading font-bold text-sm leading-tight">
                        {dateDay}
                      </div>
                      <div
                        className={`text-xs font-mono mt-0.5 ${
                          isSelected ? "text-white/85" : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {time}
                      </div>
                      {batch.jobDescription ? (
                        <div
                          className={`mt-1.5 inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-full text-[10px] font-semibold truncate ${
                            isSelected
                              ? "bg-white/20 text-white"
                              : "bg-indigo-50 text-indigo-700"
                          }`}
                        >
                          <Briefcase size={10} className="shrink-0" />
                          <span className="truncate">{batch.jobDescription.title}</span>
                          {batch.avgJdMatchScore != null && (
                            <span className="shrink-0 opacity-85">· {batch.avgJdMatchScore}%</span>
                          )}
                        </div>
                      ) : batch.label ? (
                        <div
                          className={`text-[10px] truncate mt-1 ${
                            isSelected ? "text-white/75" : "text-[var(--text-tertiary)]"
                          }`}
                        >
                          {batch.label}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Active Batch Indicator Banner + Attach/Change JD + Executive Batch Summary PDF */}
        {isOrg && activeBatchObj && (
          <div className="mb-4 px-4 py-3.5 rounded-2xl bg-[var(--brand-blue-light)] border border-[var(--brand-blue)]/25 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[var(--brand-blue)] font-semibold">
                <Layers size={14} />
                <span>
                  Viewing Batch: {formatBatchTitle(activeBatchObj.createdAt).dateDay} ·{" "}
                  {formatBatchTitle(activeBatchObj.createdAt).time}
                  {activeBatchObj.label ? ` — ${activeBatchObj.label}` : ""}
                </span>
                <span className="font-normal opacity-80">
                  ({displayedJobs.length} candidate{displayedJobs.length === 1 ? "" : "s"})
                </span>
                {rematchPollingJdId && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[11px]">
                    <Loader2 size={11} className="animate-spin" /> Re-matching candidates...
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setJdModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition-colors"
                >
                  <Briefcase size={13} />
                  <span>{activeBatchObj.jobDescription ? "Change JD & Re-Match" : "Attach JD & Match"}</span>
                </button>
                <button
                  type="button"
                  disabled={downloadingBatchId === activeBatchObj.id}
                  onClick={() => handleDownloadBatchSummary(activeBatchObj.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--brand-blue)] text-white font-semibold hover:bg-blue-700 disabled:opacity-60 transition-colors"
                >
                  {downloadingBatchId === activeBatchObj.id ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <FileDown size={13} />
                  )}
                  <span>Download Batch Summary PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedBatchId(null)}
                  className="font-bold text-[var(--brand-blue)] hover:underline"
                >
                  Show All
                </button>
              </div>
            </div>

            {activeBatchObj.jobDescription && (
              <div className="pt-2 border-t border-[var(--brand-blue)]/15 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-indigo-800 inline-flex items-center gap-1 mr-1">
                    <Briefcase size={12} /> Role: {activeBatchObj.jobDescription.title}
                  </span>
                  {(activeBatchObj.jobDescription.requiredSkills || []).slice(0, 8).map((skill) => (
                    <span
                      key={skill}
                      className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white/80 text-indigo-700 border border-indigo-200"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
                {activeBatchObj.avgJdMatchScore != null && (
                  <span className="text-[11px] font-semibold text-indigo-800">
                    Avg JD Fit: {activeBatchObj.avgJdMatchScore}% · Strong Matches:{" "}
                    {activeBatchObj.strongMatchCount ?? 0}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Separate Fit vs. Trust Ranking Slider Panel (shown when JD matching data is present) */}
        {hasActiveJd && (
          <div className="mb-6 bg-[var(--bg-surface)] border border-[var(--border)] rounded-2xl p-5 shadow-[var(--shadow-sm)]">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  <SlidersHorizontal size={15} className="text-indigo-600" />
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">
                    Fit vs. Trust Ranking Weight
                  </h3>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700">
                    {fitWeightPct}% JD Fit · {100 - fitWeightPct}% Forensic Trust
                  </span>
                </div>
                <div className="flex items-center gap-3 mt-2">
                  <span className="text-[11px] font-semibold text-emerald-700 whitespace-nowrap">
                    Trust-First
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={fitWeightPct}
                    onChange={(e) => setFitWeightPct(Number(e.target.value))}
                    aria-label="JD Fit vs Forensic Trust weight slider"
                    className="w-full max-w-md accent-indigo-600 cursor-pointer"
                  />
                  <span className="text-[11px] font-semibold text-indigo-700 whitespace-nowrap">
                    Role-Fit First
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  {[
                    { label: "Balanced (60/40)", val: 60 },
                    { label: "Role-First (80/20)", val: 80 },
                    { label: "Trust-First (30/70)", val: 30 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setFitWeightPct(preset.val)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                        fitWeightPct === preset.val
                          ? "bg-indigo-600 text-white"
                          : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-tertiary)] mb-1">
                    Sort By
                  </div>
                  <div className="flex gap-1.5">
                    {(
                      [
                        { id: "combined", label: "Combined" },
                        { id: "jdMatch", label: "JD Fit" },
                        { id: "trust", label: "Trust" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSortBy(opt.id)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                          sortBy === opt.id
                            ? "bg-[var(--brand-blue)] text-white"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-tertiary)] mb-1">
                    Match Verdict
                  </div>
                  <div className="flex gap-1.5">
                    {[
                      { id: "ALL", label: "All" },
                      { id: "STRONG_MATCH", label: "Strong Match" },
                      { id: "GOOD_FIT_VERIFY_CLAIMS", label: "Verify Claims" },
                    ].map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setVerdictFilter(v.id)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                          verdictFilter === v.id
                            ? "bg-indigo-600 text-white"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {v.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Search & Status Filter Controls */}
        <div className="flex flex-col sm:flex-row gap-3 mb-6">
          <div className="relative flex-1">
            <Search
              className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
              size={16}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by name or email..."
              className="w-full pl-10 pr-4 py-2.5 bg-[var(--bg-surface)] border border-[var(--border)] rounded-xl text-sm text-[var(--text-primary)] outline-none focus:border-[var(--brand-blue)] transition-colors"
            />
          </div>
          <div className="flex gap-2">
            {["ALL", "COMPLETED", "ANALYZING", "FAILED"].map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className={`px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                  statusFilter === s
                    ? "bg-[var(--brand-blue)] text-white"
                    : "bg-[var(--bg-surface)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {s === "ALL" ? "All" : s.charAt(0) + s.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
        </div>

        {/* Table */}
        <div className="bg-[var(--bg-surface)] border border-[var(--border)] rounded-2xl shadow-[var(--shadow-sm)] overflow-hidden">
          {hasActiveJd ? (
            <div className="grid grid-cols-12 gap-4 px-6 py-3 bg-[var(--bg-subtle)] border-b border-[var(--border)] text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-wider">
              <div className="col-span-3">Candidate</div>
              <div className="col-span-3">JD Fit (Proven vs Claimed)</div>
              <div className="col-span-2">Combined · Trust</div>
              <div className="col-span-2">Verdict</div>
              <div className="col-span-2 text-right">Action</div>
            </div>
          ) : (
            <div className="grid grid-cols-12 gap-4 px-6 py-3 bg-[var(--bg-subtle)] border-b border-[var(--border)] text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-wider">
              <div className="col-span-4">Candidate</div>
              <div className="col-span-2">Status</div>
              <div className="col-span-2">Trust Score</div>
              <div className="col-span-2">Submitted</div>
              <div className="col-span-2 text-right">Action</div>
            </div>
          )}

          {loading || loadingBatchJobs ? (
            <div className="px-6 py-16 text-center text-[var(--text-secondary)]">
              <Loader2 className="w-7 h-7 animate-spin text-[var(--brand-blue)] mx-auto mb-3" />
              Loading verifications from database...
            </div>
          ) : filtered.length === 0 ? (
            <div className="px-6 py-20 text-center">
              <BarChart2 className="mx-auto text-[var(--text-tertiary)] mb-4" size={40} />
              <p className="text-[var(--text-secondary)] font-medium mb-1">
                No verifications found
              </p>
              <p className="text-sm text-[var(--text-tertiary)] mb-6">
                {displayedJobs.length === 0
                  ? "Submit your first candidate or batch to get started."
                  : "Try adjusting your search or filter."}
              </p>
              {displayedJobs.length === 0 && (
                <Link href="/verify">
                  <button className="px-5 py-2.5 bg-[var(--brand-blue)] text-white rounded-xl text-sm font-semibold hover:bg-blue-700 transition-colors">
                    Start Verification
                  </button>
                </Link>
              )}
            </div>
          ) : (
            filtered.map((job) => {
              const name = `${job.candidate?.firstName || "Unknown"} ${
                job.candidate?.lastName || ""
              }`;
              const email = job.candidate?.email || "N/A";
              const score = job.report?.trustScore;
              const jm = job.jdMatch;
              const dynamicCombined =
                jm && score != null
                  ? computeDynamicCombinedScore(jm.jdMatchScore, score, fitWeightPct)
                  : null;
              const date = new Date(job.createdAt).toLocaleDateString("en-IN", {
                day: "numeric",
                month: "short",
                year: "numeric",
              });

              if (hasActiveJd) {
                return (
                  <div
                    key={job.id}
                    className="grid grid-cols-12 gap-4 px-6 py-4 border-b border-[var(--border)] last:border-0 items-center hover:bg-[var(--bg-subtle)] transition-colors"
                  >
                    <div className="col-span-3">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-gradient-to-br from-blue-400 to-indigo-600 flex items-center justify-center text-white text-sm font-bold shrink-0">
                          {name.charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--text-primary)] text-sm truncate">
                            {name}
                          </p>
                          <p className="text-xs text-[var(--text-secondary)] truncate">{email}</p>
                        </div>
                      </div>
                    </div>

                    <div className="col-span-3">
                      {jm ? (
                        <div>
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="font-bold text-indigo-700">
                              {jm.jdMatchScore}% Fit
                            </span>
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              {jm.matchedRequiredCount}/{jm.totalRequiredCount} req
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-[var(--border)] overflow-hidden flex">
                            <div
                              style={{ width: `${Math.min(100, jm.verifiedMatchScore)}%` }}
                              className="bg-emerald-500 h-full"
                              title={`Proven by evidence: ${jm.verifiedMatchScore}%`}
                            />
                            <div
                              style={{
                                width: `${Math.min(
                                  100 - Math.min(100, jm.verifiedMatchScore),
                                  jm.claimedOnlyScore
                                )}%`,
                              }}
                              className="bg-amber-400 h-full"
                              title={`Claimed on resume only: ${jm.claimedOnlyScore}%`}
                            />
                          </div>
                          <div className="flex items-center gap-2 mt-1 text-[10px] text-[var(--text-tertiary)]">
                            <span className="text-emerald-700 font-medium">
                              {jm.verifiedMatchScore}% proven
                            </span>
                            <span>·</span>
                            <span className="text-amber-700 font-medium">
                              {jm.claimedOnlyScore}% claimed
                            </span>
                          </div>
                        </div>
                      ) : job.status === "COMPLETED" ? (
                        <span className="text-xs text-[var(--text-tertiary)]">
                          {rematchPollingJdId ? "Matching..." : "No JD match yet"}
                        </span>
                      ) : (
                        <StatusBadge status={job.status} />
                      )}
                    </div>

                    <div className="col-span-2">
                      <div className="flex items-center gap-2.5">
                        {dynamicCombined != null ? (
                          <ScoreRing score={dynamicCombined} />
                        ) : score != null ? (
                          <ScoreRing score={score} />
                        ) : (
                          <span className="text-xs text-[var(--text-tertiary)]">—</span>
                        )}
                        {score != null && (
                          <div className="text-[11px] leading-tight">
                            <div className="font-bold text-[var(--text-primary)]">
                              {dynamicCombined != null ? `${dynamicCombined} comb` : `${score} trust`}
                            </div>
                            <div className="text-[var(--text-secondary)]">Trust: {score}</div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="col-span-2">
                      {jm ? <VerdictBadge verdict={jm.verdict} /> : <StatusBadge status={job.status} />}
                    </div>

                    <div className="col-span-2 flex justify-end">
                      {job.status === "COMPLETED" ? (
                        <Link href={`/report/${job.id}`}>
                          <button className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--brand-blue)] text-white rounded-lg text-xs font-semibold hover:bg-blue-700 transition-colors">
                            View Report <ChevronRight size={12} />
                          </button>
                        </Link>
                      ) : (
                        <span className="text-xs text-[var(--text-tertiary)]">
                          {job.status === "FAILED" ? "Failed" : "In Progress..."}
                        </span>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={job.id}
                  className="grid grid-cols-12 gap-4 px-6 py-4 border-b border-[var(--border)] last:border-0 items-center hover:bg-[var(--bg-subtle)] transition-colors"
                >
                  <div className="col-span-4">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full bg-gradient-to-br from-blue-400 to-blue-600 flex items-center justify-center text-white text-sm font-bold shrink-0">
                        {name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-[var(--text-primary)] text-sm truncate">
                          {name}
                        </p>
                        <p className="text-xs text-[var(--text-secondary)] truncate">{email}</p>
                      </div>
                    </div>
                  </div>
                  <div className="col-span-2">
                    <StatusBadge status={job.status} />
                  </div>
                  <div className="col-span-2">
                    {score != null ? (
                      <ScoreRing score={score} />
                    ) : (
                      <span className="text-xs text-[var(--text-tertiary)]">—</span>
                    )}
                  </div>
                  <div className="col-span-2">
                    <span className="text-sm text-[var(--text-secondary)]">{date}</span>
                  </div>
                  <div className="col-span-2 flex justify-end">
                    {job.status === "COMPLETED" ? (
                      <Link href={`/report/${job.id}`}>
                        <button className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--brand-blue)] text-white rounded-lg text-xs font-semibold hover:bg-blue-700 transition-colors">
                          View Report <ChevronRight size={12} />
                        </button>
                      </Link>
                    ) : (
                      <span className="text-xs text-[var(--text-tertiary)]">
                        {job.status === "FAILED" ? "Failed" : "In Progress..."}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Attach / Replace Job Description Modal (Re-Match Existing Batch) */}
      {jdModalOpen && activeBatchObj && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-[var(--bg-surface)] border border-[var(--border)] rounded-3xl shadow-2xl max-w-lg w-full p-6 sm:p-7">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-600 mb-1">
                  <Briefcase size={13} />
                  <span>Evidence-Weighted Role Matching</span>
                </div>
                <h3 className="text-lg font-bold text-[var(--text-primary)]">
                  {activeBatchObj.jobDescription ? "Change Job Description & Re-Match" : "Attach Job Description to Batch"}
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Reuses existing GitHub, academic, and certificate evidence — no re-scraping needed.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setJdModalOpen(false)}
                className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setJdModalMode("file")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                    jdModalMode === "file"
                      ? "bg-[var(--brand-blue)] text-white"
                      : "bg-[var(--bg-subtle)] border border-[var(--border)] text-[var(--text-secondary)]"
                  }`}
                >
                  <Upload size={13} />
                  Upload File (PDF, DOCX, TXT)
                </button>
                <button
                  type="button"
                  onClick={() => setJdModalMode("text")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                    jdModalMode === "text"
                      ? "bg-[var(--brand-blue)] text-white"
                      : "bg-[var(--bg-subtle)] border border-[var(--border)] text-[var(--text-secondary)]"
                  }`}
                >
                  <ClipboardList size={13} />
                  Paste JD Text
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                  Role Title (Optional — auto-detected from JD)
                </label>
                <input
                  type="text"
                  value={jdModalTitle}
                  onChange={(e) => setJdModalTitle(e.target.value)}
                  placeholder="e.g., Full-Stack TypeScript Engineer"
                  className="w-full bg-[var(--bg-subtle)] border border-[var(--border)] focus:border-[var(--brand-blue)] rounded-xl py-2 px-3.5 text-sm text-[var(--text-primary)] outline-none"
                />
              </div>

              {jdModalMode === "file" ? (
                jdModalFile ? (
                  <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[var(--bg-subtle)] border border-indigo-300 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText size={15} className="text-indigo-600 shrink-0" />
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {jdModalFile.name}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setJdModalFile(null)}
                      className="text-[var(--text-tertiary)] hover:text-red-600 p-1"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ) : (
                  <div className="relative border-2 border-dashed border-indigo-300 hover:border-[var(--brand-blue)] rounded-xl p-6 text-center bg-[var(--bg-subtle)]">
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) setJdModalFile(f);
                        e.target.value = "";
                      }}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                    <p className="text-xs font-semibold text-[var(--text-primary)]">
                      Click or drop Job Description file here
                    </p>
                    <p className="text-[11px] text-[var(--text-tertiary)] mt-0.5">
                      Supports PDF, DOCX, TXT, or Markdown
                    </p>
                  </div>
                )
              ) : (
                <textarea
                  rows={6}
                  value={jdModalText}
                  onChange={(e) => setJdModalText(e.target.value)}
                  placeholder="Paste the Job Description here (minimum 40 characters)..."
                  className="w-full bg-[var(--bg-subtle)] border border-[var(--border)] focus:border-[var(--brand-blue)] rounded-xl py-2.5 px-3.5 text-sm text-[var(--text-primary)] outline-none resize-y"
                />
              )}

              {/* Credit usage notice */}
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-center justify-between gap-2">
                <span>
                  Re-matching consumes{" "}
                  <strong>
                    {Math.max(
                      1,
                      (batchScopedJobs || []).filter((j) => j.status === "COMPLETED").length
                    )}{" "}
                    credit
                    {Math.max(
                      1,
                      (batchScopedJobs || []).filter((j) => j.status === "COMPLETED").length
                    ) === 1
                      ? ""
                      : "s"}
                  </strong>{" "}
                  (1 per verified candidate).
                </span>
                <span className="font-mono font-semibold shrink-0">
                  {billing.credits === "Unlimited" ? "Unlimited" : `${billing.credits} left`}
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setJdModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isRematching}
                  onClick={handleRematchBatchJd}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold transition-colors"
                >
                  {isRematching ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Parsing &amp; Queuing...</span>
                    </>
                  ) : (
                    <>
                      <Briefcase size={14} />
                      <span>Match Candidates</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[var(--bg-page)] flex items-center justify-center">
          <Loader2 className="w-7 h-7 animate-spin text-[var(--brand-blue)]" />
        </div>
      }
    >
      <DashboardContent />
    </Suspense>
  );
}
