/**
 * @file use-store.ts
 * @package apps/web
 * @purpose Global Zustand store caching dashboard jobs, batches, and UI filters
 *          scoped strictly by the logged-in user's email so switching accounts never
 *          leaks another user's cached verifications.
 */

import { create } from "zustand";
import { Candidate, VerificationJob } from "@verisphere/shared-types";

export interface CachedBatchSummary {
  id: string;
  orgEmail?: string | null;
  label?: string | null;
  createdAt: string;
  totalJobs: number;
  completedCount: number;
  failedCount: number;
  analyzingCount: number;
  avgTrustScore: number | null;
  jobDescription?: {
    id: string;
    title: string;
    fileName?: string | null;
    requiredSkills?: string[];
  } | null;
  matchedCount?: number;
  avgJdMatchScore?: number | null;
  avgCombinedScore?: number | null;
  strongMatchCount?: number;
}

interface VerisphereState {
  candidates: Candidate[];
  activeJob: VerificationJob | null;

  // Instant dashboard cache across route transitions (scoped per account email)
  dashboardJobs: any[];
  dashboardBatches: CachedBatchSummary[];
  dashboardOwnerEmail: string | null;
  dashboardLoaded: boolean;
  dashboardLastFetchedAt: number;

  // Dashboard UI Filters
  searchQuery: string;
  statusFilter: string;

  // Actions
  setCandidates: (candidates: Candidate[]) => void;
  setActiveJob: (job: VerificationJob | null) => void;
  setDashboardData: (
    jobs: any[],
    batches: CachedBatchSummary[],
    ownerEmail: string | null
  ) => void;
  clearDashboardData: () => void;
  setSearchQuery: (query: string) => void;
  setStatusFilter: (filter: string) => void;
  resetFilters: () => void;
}

export const useVerisphereStore = create<VerisphereState>((set) => ({
  candidates: [],
  activeJob: null,
  dashboardJobs: [],
  dashboardBatches: [],
  dashboardOwnerEmail: null,
  dashboardLoaded: false,
  dashboardLastFetchedAt: 0,
  searchQuery: "",
  statusFilter: "ALL",

  setCandidates: (candidates) => set({ candidates }),
  setActiveJob: (activeJob) => set({ activeJob }),
  setDashboardData: (dashboardJobs, dashboardBatches, ownerEmail) =>
    set({
      dashboardJobs,
      dashboardBatches,
      dashboardOwnerEmail: ownerEmail ? ownerEmail.trim().toLowerCase() : null,
      dashboardLoaded: true,
      dashboardLastFetchedAt: Date.now(),
    }),
  clearDashboardData: () =>
    set((state) => {
      if (
        !state.dashboardLoaded &&
        state.dashboardJobs.length === 0 &&
        state.dashboardBatches.length === 0 &&
        state.dashboardOwnerEmail === null
      ) {
        return state;
      }
      return {
        dashboardJobs: [],
        dashboardBatches: [],
        dashboardOwnerEmail: null,
        dashboardLoaded: false,
        dashboardLastFetchedAt: 0,
      };
    }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setStatusFilter: (statusFilter) => set({ statusFilter }),
  resetFilters: () => set({ searchQuery: "", statusFilter: "ALL" }),
}));
