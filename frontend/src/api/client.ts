/**
 * Typed API client transparently routing to either the Starlette backend
 * (`/api/*`) or the decoupled `mockAdapter` when `mockMode` is enabled.
 */
import type { PipelineConfig } from "@/schemas/pipelineConfig";
import { mockAdapter } from "./mockAdapter";
import {
  ApiError,
  type Benchmark6cziResponse,
  type ColabHealth,
  type DnaOptimizeResult,
  type ExecMode,
  type ExportFormat,
  type JobStatus,
  type OptimizeCandidateOptions,
  type PdbBuildResult,
  type PdbInspectResult,
  type PresetItem,
  type RunDetail,
  type RunSummary,
  type StructureKind,
  type StructurePayload,
  type VariantDiagnostics,
  type WorkspaceInfo,
} from "./types";

let mockEnabled = false;
export function setApiMockMode(enabled: boolean): void {
  mockEnabled = enabled;
}
export function isApiMockMode(): boolean {
  return mockEnabled;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new ApiError(
      "Impossible de contacter le serveur OptoBind Studio.",
      0,
      err instanceof Error ? err.message : String(err),
    );
  }
  const text = await resp.text();
  if (!resp.ok) {
    let message = `Erreur HTTP ${resp.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string; detail?: string };
      message = parsed.error || parsed.detail || message;
    } catch {
      /* keep raw text as technicalDetail */
    }
    throw new ApiError(message, resp.status, text.slice(0, 600));
  }
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    throw new ApiError("Réponse serveur invalide (JSON).", resp.status, String(err));
  }
}

export const api = {
  async getWorkspace(): Promise<WorkspaceInfo> {
    if (mockEnabled) return mockAdapter.getWorkspace();
    return fetchJson<WorkspaceInfo>("/api/workspace");
  },

  async getSchema(): Promise<{ schema: Record<string, unknown>; defaults: Record<string, unknown> }> {
    return fetchJson("/api/schema");
  },

  async listRuns(): Promise<RunSummary[]> {
    if (mockEnabled) return mockAdapter.listRuns();
    const res = await fetchJson<{ runs: RunSummary[] }>("/api/runs");
    return res.runs;
  },

  async getRunDetail(runId: string): Promise<RunDetail> {
    if (mockEnabled) return mockAdapter.getRunDetail(runId);
    return fetchJson<RunDetail>(`/api/runs/${encodeURIComponent(runId)}`);
  },

  async getStructure(
    runId: string,
    variantName: string,
    kind: StructureKind = "predicted",
    alignTo?: StructureKind,
    alignToVariant?: { variantName: string; kind?: StructureKind },
  ): Promise<StructurePayload> {
    if (mockEnabled) return mockAdapter.getStructure(runId, variantName, kind, alignTo, alignToVariant);
    const params = new URLSearchParams({ kind });
    if (alignTo) params.set("align_to", alignTo);
    if (alignToVariant) {
      params.set("align_to_variant", alignToVariant.variantName);
      if (alignToVariant.kind) params.set("align_to_kind", alignToVariant.kind);
    }
    return fetchJson<StructurePayload>(
      `/api/runs/${encodeURIComponent(runId)}/structure/${encodeURIComponent(variantName)}?${params.toString()}`,
    );
  },

  async getDiagnostics(runId: string, variantName: string): Promise<VariantDiagnostics> {
    if (mockEnabled) return mockAdapter.getDiagnostics(runId, variantName);
    return fetchJson<VariantDiagnostics>(
      `/api/runs/${encodeURIComponent(runId)}/variant/${encodeURIComponent(variantName)}/diagnostics`,
    );
  },

  async listPresets(): Promise<PresetItem[]> {
    if (mockEnabled) return mockAdapter.listPresets();
    const res = await fetchJson<{ presets: PresetItem[] }>("/api/presets");
    return res.presets;
  },

  async savePreset(preset: { id?: string; name: string; description?: string; config: PipelineConfig }): Promise<PresetItem> {
    if (mockEnabled) {
      return {
        id: preset.id || `user_${Date.now()}`,
        name: preset.name,
        description: preset.description || "",
        source: "user",
        updated_at: new Date().toISOString(),
        config: preset.config,
      };
    }
    return fetchJson<PresetItem>("/api/presets", {
      method: "POST",
      body: JSON.stringify(preset),
    });
  },

  async deletePreset(presetId: string): Promise<void> {
    if (mockEnabled) return;
    await fetchJson(`/api/presets/${encodeURIComponent(presetId)}`, { method: "DELETE" });
  },

  async connectColab(url: string, token = ""): Promise<ColabHealth> {
    return fetchJson<ColabHealth>("/api/colab/connect", {
      method: "POST",
      body: JSON.stringify({ url, token }),
    });
  },

  async disconnectColab(): Promise<ColabHealth> {
    return fetchJson<ColabHealth>("/api/colab/disconnect", { method: "POST" });
  },

  async getColabStatus(): Promise<ColabHealth> {
    if (mockEnabled) return (await mockAdapter.getWorkspace()).colab;
    return fetchJson<ColabHealth>("/api/colab/status");
  },

  async previewPdb(path: string): Promise<{ filename: string; format: "pdb" | "cif"; pdb_text: string; embedded_contigs?: string | null }> {
    if (mockEnabled) {
      const s = await mockAdapter.getStructure("demo", path, "scaffold");
      return { filename: path.split("/").pop() || "target.pdb", format: s.format, pdb_text: s.pdb_text, embedded_contigs: "38-48,A1-12,70-90" };
    }
    return fetchJson(`/api/pdb/preview?path=${encodeURIComponent(path)}`);
  },

  async inspectPdb(source: string): Promise<PdbInspectResult> {
    return fetchJson<PdbInspectResult>("/api/pdb/inspect", {
      method: "POST",
      body: JSON.stringify({ source }),
    });
  },

  async buildPdb(payload: Record<string, unknown>): Promise<PdbBuildResult> {
    return fetchJson<PdbBuildResult>("/api/pdb/build", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async fetchPubchem(query: string): Promise<{ name: string; path: string; n_heavy_atoms: number }> {
    return fetchJson("/api/pdb/pubchem", {
      method: "POST",
      body: JSON.stringify({ query }),
    });
  },

  async uploadFile(kind: "target" | "ligand", filename: string, content_b64: string): Promise<{ name: string; path: string }> {
    return fetchJson("/api/files/upload", {
      method: "POST",
      body: JSON.stringify({ kind, filename, content_b64 }),
    });
  },

  async startJob(payload: {
    run_id?: string;
    execution_mode: ExecMode;
    config: PipelineConfig;
    target: string;
    ligand: string;
    skip_validation?: boolean;
  }): Promise<{ run_id: string; status: string; mode: string }> {
    if (mockEnabled) {
      const id = payload.run_id || `demo_${Date.now()}`;
      await mockAdapter.startJob(id, payload.config);
      return { run_id: id, status: "running", mode: "mock" };
    }
    return fetchJson("/api/jobs/start", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async listJobs(): Promise<JobStatus[]> {
    if (mockEnabled) return [];
    const res = await fetchJson<{ jobs: JobStatus[] }>("/api/jobs");
    return res.jobs;
  },

  async getJobStatus(runId: string, offset = 0): Promise<JobStatus> {
    if (mockEnabled) {
      const st = mockAdapter.pollJob(runId);
      if (!st) throw new ApiError("Job démo introuvable", 404);
      return st;
    }
    return fetchJson<JobStatus>(`/api/jobs/${encodeURIComponent(runId)}?offset=${offset}`);
  },

  async cancelJob(runId: string): Promise<void> {
    if (mockEnabled) {
      mockAdapter.cancelJob(runId);
      return;
    }
    await fetchJson(`/api/jobs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
  },

  async rerunStage(runId: string, overrides: Partial<PipelineConfig>): Promise<{ run_id: string; status: string }> {
    if (mockEnabled) {
      const newId = `${runId}_rerun_${Date.now().toString().slice(-4)}`;
      await mockAdapter.startJob(newId, { ...overrides } as PipelineConfig);
      return { run_id: newId, status: "running" };
    }
    return fetchJson(`/api/jobs/${encodeURIComponent(runId)}/rerun-stage`, {
      method: "POST",
      body: JSON.stringify({ overrides }),
    });
  },

  subscribeJobStream(
    runId: string,
    onUpdate: (status: JobStatus) => void,
    onDone?: (status: JobStatus) => void,
    onError?: (err: Error) => void,
  ): () => void {
    if (mockEnabled) {
      const timer = window.setInterval(() => {
        const st = mockAdapter.pollJob(runId);
        if (!st) return;
        onUpdate(st);
        if (st.status === "completed" || st.status === "failed" || st.status === "cancelled") {
          window.clearInterval(timer);
          onDone?.(st);
        }
      }, 650);
      return () => window.clearInterval(timer);
    }

    let closed = false;
    let accumulatedLogs: string[] = [];
    let lastOffset = 0;
    let fallbackTimer: number | null = null;

    const mergeAndEmit = (payload: JobStatus) => {
      const incoming = Array.isArray(payload.logs) ? payload.logs : [];
      if (incoming.length > 0) {
        if (payload.next_offset >= accumulatedLogs.length + incoming.length || accumulatedLogs.length === 0) {
          accumulatedLogs = [...accumulatedLogs, ...incoming];
        } else if (payload.next_offset > accumulatedLogs.length) {
          const sliceCount = payload.next_offset - accumulatedLogs.length;
          accumulatedLogs = [...accumulatedLogs, ...incoming.slice(-sliceCount)];
        }
      }
      if (typeof payload.next_offset === "number" && payload.next_offset > lastOffset) {
        lastOffset = payload.next_offset;
      }
      const fullStatus: JobStatus = { ...payload, logs: accumulatedLogs };
      onUpdate(fullStatus);
      return fullStatus;
    };

    const startPollingFallback = () => {
      if (closed || fallbackTimer !== null) return;
      const pollOnce = () => {
        if (closed) return;
        api
          .getJobStatus(runId, lastOffset)
          .then((st) => {
            if (closed) return;
            const full = mergeAndEmit(st);
            if (full.status === "completed" || full.status === "failed" || full.status === "cancelled") {
              if (fallbackTimer !== null) {
                window.clearInterval(fallbackTimer);
                fallbackTimer = null;
              }
              onDone?.(full);
            }
          })
          .catch((e) => onError?.(e instanceof Error ? e : new Error(String(e))));
      };
      pollOnce();
      fallbackTimer = window.setInterval(pollOnce, 1200);
    };

    const es = new EventSource(`/api/jobs/${encodeURIComponent(runId)}/stream?offset=0`);
    es.onmessage = (ev) => {
      if (closed) return;
      try {
        const payload = JSON.parse(ev.data) as JobStatus;
        const full = mergeAndEmit(payload);
        if (full.status === "completed" || full.status === "failed" || full.status === "cancelled") {
          closed = true;
          es.close();
          onDone?.(full);
        }
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    };
    es.onerror = () => {
      if (closed) return;
      es.close();
      startPollingFallback();
    };

    return () => {
      closed = true;
      es.close();
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
    };
  },

  async optimizeDna(sequence: string, host: string, addHisTev: boolean, variantName: string): Promise<DnaOptimizeResult> {
    if (mockEnabled) return mockAdapter.optimizeDna(sequence, host, addHisTev, variantName);
    return fetchJson<DnaOptimizeResult>("/api/dna/optimize", {
      method: "POST",
      body: JSON.stringify({ sequence, host, add_his_tev: addHisTev, variant_name: variantName }),
    });
  },

  async exportVariants(runId: string, variantNames: string[], format: ExportFormat): Promise<Blob> {
    if (mockEnabled) {
      const content = format === "json"
        ? JSON.stringify({ run_id: runId, variants: variantNames }, null, 2)
        : variantNames.map((n) => `>${n}\nDALAAFGEAVVAVAEAALAR\n`).join("");
      return new Blob([content], { type: "text/plain;charset=utf-8" });
    }
    const resp = await fetch(`/api/runs/${encodeURIComponent(runId)}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variant_names: variantNames, format }),
    });
    if (!resp.ok) {
      throw new ApiError("Export impossible.", resp.status, await resp.text());
    }
    return resp.blob();
  },

  async getBenchmark6czi(): Promise<Benchmark6cziResponse> {
    if (mockEnabled) {
      return {
        pdb_id: "6CZI",
        name: "mFAP2b · DFHBI (Nature 2018)",
        source_file: "6CZI.pdb",
        citation: "Dou et al., Nature 561, 485–491 (2018)",
        measured: {
          ligand_burial_pct: 99.5,
          solid_angle_pct: 100.0,
          pocket_contacts: 18,
          photophysics_score: 79.4,
          planarity_rmsd: 0.06,
          methine_twist_deg: 6.2,
          n_phenolate_hbonds: 3,
          n_safe_pi_stack: 1,
          two_sided_clamp: true,
          cage_density: 2.8,
        },
        experimental: {
          kd_um: 0.56,
          quantum_yield: 0.021,
          fold_activation: 10.1,
          ligand: "DFHBI",
        },
      };
    }
    return fetchJson<Benchmark6cziResponse>("/api/benchmarks/6czi");
  },

  async optimizeCandidate(
    runId: string,
    variantName: string,
    opts: OptimizeCandidateOptions,
  ): Promise<{ run_id: string; status: string; mode: string }> {
    if (mockEnabled) {
      const id = `opt_${Date.now().toString().slice(-6)}`;
      return { run_id: id, status: "running", mode: "mock" };
    }
    return fetchJson(
      `/api/runs/${encodeURIComponent(runId)}/variant/${encodeURIComponent(variantName)}/optimize`,
      {
        method: "POST",
        body: JSON.stringify(opts),
      },
    );
  },
};
