/**
 * Calibrated compute, throughput & VRAM estimator for OptoBind-AI campaigns.
 * Timings are anchored on empirical NVIDIA A100-SXM4-40GB runs (v8: 82.8 min, v9: 74.7 min)
 * and scaled adaptively by sequence length, scaffold oversampling, active stages, and GPU tier.
 */
import type { PipelineConfig, StageId } from "@/schemas/pipelineConfig";

export type GpuProfileId = "a100_40" | "a100_80" | "l4_24" | "t4_16";

export interface GpuProfile {
  id: GpuProfileId;
  label: string;
  vramGb: number;
  /** Relative runtime multiplier vs A100-SXM4-40GB (1.0 = A100-40GB). */
  speedFactor: number;
  /** Effective parallel worker factor vs A100-40GB. */
  parallelFactor: number;
}

export const GPU_PROFILES: Record<GpuProfileId, GpuProfile> = {
  a100_40: { id: "a100_40", label: "A100 40 Go", vramGb: 40, speedFactor: 1.0, parallelFactor: 1.0 },
  a100_80: { id: "a100_80", label: "A100 80 Go", vramGb: 80, speedFactor: 0.78, parallelFactor: 1.35 },
  l4_24: { id: "l4_24", label: "L4 24 Go", vramGb: 24, speedFactor: 1.85, parallelFactor: 0.65 },
  t4_16: { id: "t4_16", label: "T4 16 Go", vramGb: 16, speedFactor: 3.1, parallelFactor: 0.45 },
};

export interface StageCostSlice {
  stage: StageId;
  label: string;
  minutes: number;
  pct: number;
  color: string;
}

export interface CampaignEstimate {
  totalMinutes: number;
  peakVramGb: number;
  vramRisk: "ok" | "tight" | "oom";
  scaffoldsDiffused: number;
  scaffoldsKept: number;
  mpnnSequences: number;
  chaiCandidates: number;
  boltz2Candidates: number;
  mdSimulations: number;
  slices: StageCostSlice[];
  warnings: string[];
}

export function estimateCampaignCost(
  cfg: PipelineConfig,
  gpuId: GpuProfileId = "a100_40",
): CampaignEstimate {
  const gpu = GPU_PROFILES[gpuId];
  const nVar = Math.max(1, Number(cfg.design.n_variants) || 4);
  const avgLen = ((Number(cfg.design.min_length) || 120) + (Number(cfg.design.max_length) || 150)) / 2;
  const lenScale = Math.pow(Math.max(0.5, avgLen / 135), 1.45);

  const oversample = Math.max(1, Number(cfg.rfdiffusion.boltzgen_oversample_factor) || 1);
  const bgSteps = Math.max(10, Number(cfg.rfdiffusion.num_steps) || 50);
  const scaffoldsDiffused = Math.min(
    Math.max(nVar, Number(cfg.rfdiffusion.boltzgen_max_designs) || 500),
    Math.round(nVar * oversample),
  );
  const scaffoldsKept = nVar;

  const numSeqPerTarget = Math.max(1, Number(cfg.proteinmpnn.num_seq_per_target) || 8);
  const mpnnSequences = scaffoldsKept * numSeqPerTarget;
  const prefilterQuota =
    Number(cfg.pre_filter.top_k_per_scaffold) > 0
      ? Number(cfg.pre_filter.top_k_per_scaffold)
      : numSeqPerTarget;
  const chaiCandidates = cfg.pre_filter.enabled
    ? Math.min(mpnnSequences, scaffoldsKept * prefilterQuota)
    : mpnnSequences;

  // Empirical A100-40GB stage durations (in minutes)
  const bgMin =
    (scaffoldsDiffused * 0.115 * (bgSteps / 50) + 1.1) * lenScale * gpu.speedFactor;

  const mpnnMin = (0.35 + scaffoldsKept * 0.06 * (numSeqPerTarget / 8)) * gpu.speedFactor;
  const prefilterMin = cfg.pre_filter.enabled ? 0.15 + mpnnSequences * 0.002 : 0;

  const expressSamples = Math.max(1, Number(cfg.alphafold.express_diffn_samples) || 1);
  const hqSamples = Math.max(1, Number(cfg.alphafold.num_diffn_samples) || 5);
  const hqSteps = Math.max(50, Number(cfg.alphafold.num_diffn_timesteps) || 200);
  const hqTopN = Math.min(
    chaiCandidates,
    Math.max(2, Number(cfg.alphafold.express_top_k) || Math.round(chaiCandidates * 0.45)),
  );

  const chaiExpressMin = cfg.alphafold.express_funnel
    ? (0.6 + chaiCandidates * 0.22 * expressSamples) * lenScale * gpu.speedFactor
    : 0;
  const chaiHqMin =
    (0.8 +
      (cfg.alphafold.express_funnel ? hqTopN : chaiCandidates) *
        0.58 *
        (hqSamples / 5) *
        (hqSteps / 200)) *
    lenScale *
    gpu.speedFactor;

  const refineMin = cfg.refinement.enabled
    ? (0.8 + Math.min(6, Number(cfg.refinement.top_k) || 3) * 0.75) * lenScale * gpu.speedFactor
    : 0;

  const alloTopK = Math.min(chaiCandidates, Number(cfg.allostery.top_k) || 5);
  const alloStates = (cfg.allostery.check_apo ? 1 : 0) + (cfg.allostery.check_competitor ? 1 : 0);
  const allosteryMin =
    cfg.allostery.enabled && alloStates > 0
      ? (0.9 + alloTopK * alloStates * 0.85) * lenScale * gpu.speedFactor
      : 0;

  const switchTopK = Math.max(1, Number(cfg.refinement.switch_top_k) || 2);
  const switchMin = cfg.refinement.multistate_switch
    ? (1.2 + switchTopK * 2.4) * lenScale * gpu.speedFactor
    : 0;

  const b2TopK = Math.max(1, Number(cfg.boltz2.top_k) || 5);
  const b2Min = cfg.boltz2.enabled
    ? (1.0 + b2TopK * 0.52 * (Number(cfg.boltz2.diffusion_samples) || 2) * 0.5) *
      lenScale *
      gpu.speedFactor
    : 0;

  const matParents = Math.max(1, Number(cfg.refinement.maturation_top_k) || 2);
  const matBatch = Math.max(1, Number(cfg.refinement.maturation_batch_per_parent) || 12);
  const matCycles = Math.max(1, Number(cfg.refinement.maturation_cycles) || 1);
  const matMin =
    cfg.boltz2.enabled && cfg.refinement.boltz2_maturation
      ? (1.8 + matParents * matBatch * matCycles * 0.34) * lenScale * gpu.speedFactor
      : 0;

  const boltz2Candidates =
    (cfg.boltz2.enabled ? b2TopK : 0) +
    (cfg.boltz2.enabled && cfg.refinement.boltz2_maturation ? matParents * matBatch * matCycles : 0);

  const mdTopK = Math.max(1, Number(cfg.md.top_k) || 4);
  const mdNs = Math.max(0.05, Number(cfg.md.md_ns) || 0.4);
  const mdApoMult = cfg.md.check_apo ? 2 : 1;
  const mdSimulations = cfg.md.enabled ? mdTopK * mdApoMult : 0;
  const gbn2Min = cfg.md.enabled
    ? (0.6 + mdSimulations * 2.6 * (mdNs / 0.4) * (1 / gpu.parallelFactor) * 0.52) *
      Math.pow(Math.max(0.6, avgLen / 135), 1.1)
    : 0;
  const expEnabled = cfg.md.enabled && Boolean(cfg.md.explicit_solvent_enabled);
  const expTopK = expEnabled ? Math.min(mdTopK, Math.max(1, cfg.md.explicit_solvent_top_k ?? 2)) : 0;
  const expSims = expEnabled ? expTopK * mdApoMult : 0;
  const expNs = cfg.md.explicit_solvent_md_ns ?? 1.0;
  const expParallel = gpu.vramGb >= 34 ? Math.min(2, expSims) : 1;
  const expMin = expEnabled
    ? (0.8 + (expSims / Math.max(1, expParallel)) * 4.2 * expNs * (1 / Math.max(0.7, gpu.parallelFactor * 0.55))) *
      Math.pow(Math.max(0.6, avgLen / 135), 1.35)
    : 0;
  const mdMin = gbn2Min + expMin;

  const candidateSlices: Array<{ stage: StageId; label: string; minutes: number; color: string }> = [
    { stage: "boltzgen", label: "BoltzGen", minutes: bgMin, color: "#3b6ef5" },
    { stage: "ligandmpnn", label: "MPNN", minutes: mpnnMin + prefilterMin, color: "#5585f7" },
    { stage: "chai_hq", label: "Chai-1", minutes: chaiExpressMin + chaiHqMin + refineMin, color: "#6da3ff" },
    { stage: "allostery", label: "Allostérie", minutes: allosteryMin + switchMin, color: "#38bdf8" },
    { stage: "boltz2", label: "Boltz-2", minutes: b2Min + matMin, color: "#2dd4bf" },
    { stage: "md_reporting", label: "MD 310 K", minutes: mdMin, color: "#38d9c0" },
  ];
  const rawSlices = candidateSlices.filter((s) => s.minutes > 0.05);

  const totalMinutes = rawSlices.reduce((acc, s) => acc + s.minutes, 0);
  const slices: StageCostSlice[] = rawSlices.map((s) => ({
    ...s,
    pct: totalMinutes > 0 ? (s.minutes / totalMinutes) * 100 : 0,
  }));

  // Peak VRAM estimate (GB)
  const basePeak = Math.max(
    11.5 * Math.pow(avgLen / 135, 1.25),
    cfg.boltz2.enabled ? 13.8 * Math.pow(avgLen / 135, 1.3) : 0,
    hqSamples >= 5 ? 14.5 * Math.pow(avgLen / 135, 1.3) : 11.0,
  );
  const peakVramGb = Number(
    Math.min(gpu.vramGb * 1.15, basePeak * (gpu.vramGb >= 36 ? 1.45 : 1.0)).toFixed(1),
  );
  const vramRatio = peakVramGb / gpu.vramGb;
  const vramRisk: "ok" | "tight" | "oom" =
    vramRatio >= 0.96 ? "oom" : vramRatio >= 0.78 ? "tight" : "ok";

  const warnings: string[] = [];
  if (vramRisk === "oom") {
    warnings.push(
      `Risque OOM sur ${gpu.label} (~${peakVramGb} Go estimés) — réduisez la longueur AA ou passez sur L4/A100.`,
    );
  } else if (vramRisk === "tight") {
    warnings.push(`Marge VRAM serrée sur ${gpu.label} (~${peakVramGb} / ${gpu.vramGb} Go).`);
  }
  if (cfg.refinement.boltz2_maturation && !cfg.boltz2.enabled) {
    warnings.push("Maturation Boltz-2 activée alors que Boltz-2 (3ter) est désactivé.");
  }
  if (cfg.md.enabled && mdNs >= 5.0 && mdTopK >= 4) {
    warnings.push(`MD ${mdNs} ns × ${mdSimulations} trajectoires : durée élevée (${Math.round(mdMin)} min).`);
  }

  return {
    totalMinutes,
    peakVramGb,
    vramRisk,
    scaffoldsDiffused,
    scaffoldsKept,
    mpnnSequences,
    chaiCandidates,
    boltz2Candidates,
    mdSimulations,
    slices,
    warnings,
  };
}

export function formatEstDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "< 1 min";
  if (minutes < 1) return "< 1 min";
  const rounded = Math.round(minutes);
  if (rounded < 60) return `~${rounded} min`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m === 0 ? `~${h}h` : `~${h}h ${String(m).padStart(2, "0")}m`;
}
