/**
 * Frozen Phase 1 Zustand store contract shared across all views & Phase 2 agents.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { setApiMockMode } from "@/api/client";
import type { ActiveFilters, AppView, DensityMode, ExecMode, JobStatus, StructureKind, ThemeMode } from "@/api/types";
import { DEFAULT_PIPELINE_CONFIG, mergePipelineConfig, type PipelineConfig } from "@/schemas/pipelineConfig";

export const DEFAULT_FILTERS: ActiveFilters = {
  status: "all",
  search: "",
  minPlddt: null,
  maxMrmsd: null,
  maxRmsd: null,
  minIptm: null,
  minSwitch: null,
  minBindProb: null,
  maxLigShift: null,
  maxMdLig: null,
  brushedVariantNames: null,
};

export interface ActiveJobMeta {
  runId: string;
  execMode: ExecMode;
  target: string;
  ligand: string;
  config: PipelineConfig;
  startedAt: number;
}

export interface StudioState {
  // Navigation & UI preferences
  activeView: AppView;
  theme: ThemeMode;
  density: DensityMode;
  mockMode: boolean;
  sidebarCollapsed: boolean;
  commandOpen: boolean;
  shortcutsOpen: boolean;
  colabModalOpen: boolean;

  // Frozen cross-workspace scientific selection state
  currentRunId: string | null;
  selectedVariantId: string | null;
  activeFilters: ActiveFilters;
  compareSelection: string[]; // max 4 variant_name entries
  highlightedResidue: number | null;
  selectedStructureKind: StructureKind;

  // Pipeline builder & active live job
  draftConfig: PipelineConfig;
  activeJobId: string | null;
  activeJobMeta: ActiveJobMeta | null;
  liveJobStatus: JobStatus | null;
  liveJobError: string | null;

  // Actions
  setActiveView: (view: AppView) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setDensity: (density: DensityMode) => void;
  toggleDensity: () => void;
  setMockMode: (enabled: boolean) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setColabModalOpen: (open: boolean) => void;

  setCurrentRunId: (runId: string | null) => void;
  setSelectedVariantId: (variantName: string | null) => void;
  updateFilters: (patch: Partial<ActiveFilters>) => void;
  resetFilters: () => void;
  toggleCompareVariant: (variantName: string) => void;
  setCompareSelection: (names: string[]) => void;
  clearCompareSelection: () => void;
  setHighlightedResidue: (residueNum: number | null) => void;
  setSelectedStructureKind: (kind: StructureKind) => void;

  setDraftConfig: (cfg: PipelineConfig) => void;
  patchDraftConfig: (partial: Record<string, unknown>) => void;
  setActiveJobId: (jobId: string | null) => void;
  setActiveJobMeta: (meta: ActiveJobMeta | null) => void;
  setLiveJobStatus: (status: JobStatus | null) => void;
  setLiveJobError: (err: string | null) => void;
  dismissActiveJob: () => void;
}

export const useStudioStore = create<StudioState>()(
  persist(
    (set) => ({
      activeView: "overview",
      theme: "dark",
      density: "comfort",
      mockMode: false,
      sidebarCollapsed: false,
      commandOpen: false,
      shortcutsOpen: false,
      colabModalOpen: false,

      currentRunId: null,
      selectedVariantId: null,
      activeFilters: { ...DEFAULT_FILTERS },
      compareSelection: [],
      highlightedResidue: null,
      selectedStructureKind: "predicted",

      draftConfig: structuredClone(DEFAULT_PIPELINE_CONFIG),
      activeJobId: null,
      activeJobMeta: null,
      liveJobStatus: null,
      liveJobError: null,

      setActiveView: (activeView) => set({ activeView }),
      setTheme: (theme) => {
        document.documentElement.setAttribute("data-theme", theme);
        set({ theme });
      },
      toggleTheme: () =>
        set((s) => {
          const next: ThemeMode = s.theme === "dark" ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", next);
          return { theme: next };
        }),
      setDensity: (density) => {
        document.documentElement.setAttribute("data-density", density);
        set({ density });
      },
      toggleDensity: () =>
        set((s) => {
          const next: DensityMode = s.density === "comfort" ? "compact" : "comfort";
          document.documentElement.setAttribute("data-density", next);
          return { density: next };
        }),
      setMockMode: (mockMode) => {
        setApiMockMode(mockMode);
        set({ mockMode, currentRunId: null, selectedVariantId: null, compareSelection: [] });
      },
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      setCommandOpen: (commandOpen) => set({ commandOpen }),
      setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
      setColabModalOpen: (colabModalOpen) => set({ colabModalOpen }),

      setCurrentRunId: (currentRunId) =>
        set({
          currentRunId,
          selectedVariantId: null,
          highlightedResidue: null,
          activeFilters: { ...DEFAULT_FILTERS },
        }),
      setSelectedVariantId: (selectedVariantId) =>
        set({ selectedVariantId, highlightedResidue: null }),
      updateFilters: (patch) =>
        set((s) => ({ activeFilters: { ...s.activeFilters, ...patch } })),
      resetFilters: () => set({ activeFilters: { ...DEFAULT_FILTERS } }),
      toggleCompareVariant: (variantName) =>
        set((s) => {
          if (s.compareSelection.includes(variantName)) {
            return { compareSelection: s.compareSelection.filter((v) => v !== variantName) };
          }
          if (s.compareSelection.length >= 4) return s;
          return { compareSelection: [...s.compareSelection, variantName] };
        }),
      setCompareSelection: (names) => set({ compareSelection: names.slice(0, 4) }),
      clearCompareSelection: () => set({ compareSelection: [] }),
      setHighlightedResidue: (highlightedResidue) => set({ highlightedResidue }),
      setSelectedStructureKind: (selectedStructureKind) => set({ selectedStructureKind }),

      setDraftConfig: (draftConfig) => set({ draftConfig }),
      patchDraftConfig: (partial) =>
        set((s) => ({ draftConfig: mergePipelineConfig({ ...s.draftConfig, ...partial }) })),
      setActiveJobId: (activeJobId) => set({ activeJobId }),
      setActiveJobMeta: (activeJobMeta) => set({ activeJobMeta }),
      setLiveJobStatus: (liveJobStatus) => set({ liveJobStatus }),
      setLiveJobError: (liveJobError) => set({ liveJobError }),
      dismissActiveJob: () =>
        set((s) => ({
          activeJobId: null,
          activeJobMeta: null,
          liveJobStatus: null,
          liveJobError: null,
          activeView: s.activeView === "live-run" ? "pipeline" : s.activeView,
        })),
    }),
    {
      name: "optobind-studio-v2-prefs",
      partialize: (s) => ({
        theme: s.theme,
        density: s.density,
        mockMode: s.mockMode,
        sidebarCollapsed: s.sidebarCollapsed,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          document.documentElement.setAttribute("data-theme", state.theme);
          document.documentElement.setAttribute("data-density", state.density);
          setApiMockMode(state.mockMode);
        }
      },
    },
  ),
);
