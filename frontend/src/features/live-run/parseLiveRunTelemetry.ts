import type { JobStatus } from "@/api/types";
import { PIPELINE_STAGES, type StageId } from "@/schemas/pipelineConfig";

export type LiveStageState = "pending" | "running" | "done" | "failed" | "skipped";

export interface LiveCandidateRecord {
  variantName: string;
  orderIndex: number;
  latestStage: StageId;
  plddt: number | null;
  iptm: number | null;
  mrmsd: number | null;
  photo: number | null;
  switchScore: number | null;
  deltaPhoto: number | null;
  bindProb: number | null;
  kdUm: number | null;
  ligShift: number | null;
  mdHoloLig: number | null;
  mdApoLig: number | null;
  mdScore: number | null;
  status: "PASS" | "FAIL" | "RUNNING";
  failReason: string | null;
}

export interface LiveStageSummary {
  id: StageId;
  label: string;
  shortLabel: string;
  moduleTag: string;
  description: string;
  state: LiveStageState;
  badgeText: string | null;
  highlights: string[];
  logIndices: number[];
  warnCount: number;
  errorCount: number;
}

export interface LiveRunFunnel {
  scaffoldsGenerated: number | null;
  scaffoldsKept: number | null;
  sequencesGenerated: number | null;
  sequencesKept: number | null;
  validated3D: number;
  passCount: number;
  allosteryCount: number;
  boltz2Count: number;
  mdCount: number;
}

export interface LiveRunTelemetry {
  activeStageId: StageId | null;
  stages: LiveStageSummary[];
  candidates: LiveCandidateRecord[];
  funnel: LiveRunFunnel;
  best: {
    plddt: number | null;
    mrmsd: number | null;
    switchScore: number | null;
    bindProb: number | null;
    kdUm: number | null;
    mdHoloLig: number | null;
    championName: string | null;
  };
  totalWarnings: number;
  totalErrors: number;
}

const STAGE_ORDER: StageId[] = PIPELINE_STAGES.map((s) => s.id);

const STAGE_MODULE_TAG: Record<StageId, string> = {
  boltzgen: "Module 1 · Squelettes 3D",
  ligandmpnn: "Module 2 · Séquences",
  prefilter: "Module 2bis · Pré-filtrage",
  chai_express: "Module 3 · Chai-1 Express",
  chai_hq: "Module 3 · Chai-1 HQ",
  auto_refine: "Module 3bis · Affinage",
  allostery: "Module 3bis · Holo vs Apo",
  switch_design: "Module 3bis · Switch",
  boltz2: "Module 3ter · Affinité",
  maturation: "Module 3quater · Poche",
  md_reporting: "Modules 4–5 · MD & Rapport",
};

const STAGE_ALIAS_MAP: Record<string, StageId> = {
  boltzgen: "boltzgen",
  rfdiffusion: "boltzgen",
  scaffolding: "boltzgen",
  mpnn: "ligandmpnn",
  ligandmpnn: "ligandmpnn",
  proteinmpnn: "ligandmpnn",
  prefilter: "prefilter",
  pre_filter: "prefilter",
  chai_express: "chai_express",
  express: "chai_express",
  chai_hq: "chai_hq",
  chai1: "chai_hq",
  "chai-1": "chai_hq",
  validation: "chai_hq",
  alphafold: "chai_hq",
  auto_refine: "auto_refine",
  refinement: "auto_refine",
  refine: "auto_refine",
  allostery: "allostery",
  allostery_validation: "allostery",
  switch_design: "switch_design",
  switch_refinement: "switch_design",
  "3bis": "switch_design",
  boltz2: "boltz2",
  "boltz-2": "boltz2",
  maturation: "maturation",
  "3quater": "maturation",
  md_reporting: "md_reporting",
  md: "md_reporting",
  openmm: "md_reporting",
  md_relax: "md_reporting",
  report: "md_reporting",
  reporting: "md_reporting",
};

function detectStageFromLine(line: string): StageId | null {
  const l = line.toLowerCase();
  if (l.includes("module 5") || l.includes("rapport final") || l.includes("report.csv")) return "md_reporting";
  if (l.includes("module 4") || l.includes("[openmm") || l.includes("dynamique moléculaire") || l.includes("md holo")) return "md_reporting";
  if (l.includes("3quater") || l.includes("[maturation") || l.includes("maturation de poche")) return "maturation";
  if (l.includes("3ter") || l.includes("[boltz-2") || l.includes("[boltz2") || l.includes("consensus boltz-2")) return "boltz2";
  if (l.includes("3bis-switch") || l.includes("switch multi-états")) return "switch_design";
  if (l.includes("allostérie") || l.includes("allostery") || l.includes("holo (on) vs apo")) return "allostery";
  if (l.includes("module 3bis") || l.includes("[refine") || l.includes("affinage") || l.includes("solublempnn")) return "auto_refine";
  if (l.includes("chai-1 express") || l.includes("express funnel") || l.includes("[express")) return "chai_express";
  if (l.includes("module 3") || l.includes("[chai-1") || l.includes("[chai1")) return "chai_hq";
  if (l.includes("module 2bis") || l.includes("[pre-filter") || l.includes("smart pre-filter")) return "prefilter";
  if (l.includes("module 2") || l.includes("[ligandmpnn") || l.includes("[proteinmpnn") || l.includes("[mpnn")) return "ligandmpnn";
  if (l.includes("module 1") || l.includes("[boltzgen") || l.includes("[rfdiffusion")) return "boltzgen";
  return null;
}

function extractFloat(line: string, pattern: RegExp): number | null {
  const m = pattern.exec(line);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

function extractVariantName(line: string): string | null {
  // Matches OptoBind naming: scaffold_004_seq_01, scaffold_004_seq_01_r1, scaffold_004_seq_01_m2, design_01_seq_02, etc.
  const m = /\b((?:scaffold|design|cand|var)_[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*)\b/i.exec(line);
  return m ? m[1] : null;
}

/**
 * Pure, deterministic parser turning raw OptoBind job status & streaming log lines into
 * structured per-stage telemetry, funnel counts, and a live candidate leaderboard.
 */
export function parseLiveRunTelemetry(
  jobStatus: JobStatus | null,
  enabledMap?: Partial<Record<StageId, boolean>>,
): LiveRunTelemetry {
  const logs = jobStatus?.logs ?? [];
  const rawStage = String(jobStatus?.stage ?? "").trim().toLowerCase();
  const isCompleted = jobStatus?.status === "completed" || rawStage === "completed";
  const isFailed = jobStatus?.status === "failed" || rawStage === "failed";
  const isCancelled = jobStatus?.status === "cancelled" || rawStage === "cancelled";

  let activeStageId: StageId | null = STAGE_ALIAS_MAP[rawStage] ?? null;

  const stageLogIndices: Record<StageId, number[]> = {} as Record<StageId, number[]>;
  const stageHighlights: Record<StageId, string[]> = {} as Record<StageId, string[]>;
  const stageWarns: Record<StageId, number> = {} as Record<StageId, number>;
  const stageErrors: Record<StageId, number> = {} as Record<StageId, number>;
  const stagesSeen = new Set<StageId>();

  for (const id of STAGE_ORDER) {
    stageLogIndices[id] = [];
    stageHighlights[id] = [];
    stageWarns[id] = 0;
    stageErrors[id] = 0;
  }

  const funnel: LiveRunFunnel = {
    scaffoldsGenerated: null,
    scaffoldsKept: null,
    sequencesGenerated: null,
    sequencesKept: null,
    validated3D: 0,
    passCount: 0,
    allosteryCount: 0,
    boltz2Count: 0,
    mdCount: 0,
  };

  const candMap = new Map<string, LiveCandidateRecord>();
  let candOrder = 0;
  let currentParsedStage: StageId = "boltzgen";
  let totalWarnings = 0;
  let totalErrors = 0;

  for (let i = 0; i < logs.length; i++) {
    const line = logs[i];
    const detected = detectStageFromLine(line);
    if (detected) {
      currentParsedStage = detected;
      stagesSeen.add(detected);
    }
    stageLogIndices[currentParsedStage].push(i);

    const upper = line.toUpperCase();
    if (upper.includes("ERROR") || upper.includes("EXCEPTION") || upper.includes("TRACEBACK")) {
      stageErrors[currentParsedStage]++;
      totalErrors++;
    } else if (upper.includes("WARN")) {
      stageWarns[currentParsedStage]++;
      totalWarnings++;
    }

    // Parse stage-level funnel counts
    if (currentParsedStage === "boltzgen") {
      const mGen = /(\d+)\s+(?:squelettes?|designs?|backbones?)\s+(?:générés?|produits?)/i.exec(line);
      if (mGen) funnel.scaffoldsGenerated = Number(mGen[1]);
      const mKept = /(\d+)\s+(?:retenus?|conservés?|sélectionnés?)/i.exec(line);
      if (mKept) funnel.scaffoldsKept = Number(mKept[1]);
      if (mGen || mKept) stageHighlights.boltzgen.push(line.replace(/^\[INFO\]\s*/i, "").trim());
    } else if (currentParsedStage === "ligandmpnn") {
      const mSeq = /(\d+)\s+séquences?\s+(?:générées?|conçues?)/i.exec(line);
      if (mSeq) funnel.sequencesGenerated = Number(mSeq[1]);
      if (mSeq) stageHighlights.ligandmpnn.push(line.replace(/^\[INFO\]\s*/i, "").trim());
    } else if (currentParsedStage === "prefilter") {
      const mPf = /(\d+)\s*\/\s*(\d+)\s+séquences?\s+(?:retenues?|qualifiées?)/i.exec(line);
      if (mPf) {
        funnel.sequencesKept = Number(mPf[1]);
        if (funnel.sequencesGenerated === null) funnel.sequencesGenerated = Number(mPf[2]);
        stageHighlights.prefilter.push(line.replace(/^\[INFO\]\s*/i, "").trim());
      }
    }

    // Parse per-candidate scientific metrics
    const vName = extractVariantName(line);
    if (vName) {
      const plddt = extractFloat(line, /pLDDT\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const iptm = extractFloat(line, /ipTM\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mrmsd = extractFloat(line, /mRMSD\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const photo = extractFloat(line, /\bPhoto\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const switchScore = extractFloat(line, /\bSwitch\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const deltaPhoto = extractFloat(line, /ΔPhoto\s*[=:]\s*([+-]?\d+(?:\.\d+)?)/i);
      const bindProb = extractFloat(line, /P\(bind\)\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const kdUm = extractFloat(line, /\bKd\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const ligShift = extractFloat(line, /LigΔ\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mdHoloLig = extractFloat(line, /MD\s*Holo\s*Lig\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mdApoLig = extractFloat(line, /MD\s*Apo\s*Lig\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mdScore = extractFloat(line, /MD\s*Score\s*[=:]\s*(\d+(?:\.\d+)?)/i);

      const hasAnyMetric =
        plddt !== null ||
        iptm !== null ||
        mrmsd !== null ||
        photo !== null ||
        switchScore !== null ||
        bindProb !== null ||
        mdHoloLig !== null ||
        mdScore !== null;

      if (hasAnyMetric) {
        let rec = candMap.get(vName);
        if (!rec) {
          rec = {
            variantName: vName,
            orderIndex: ++candOrder,
            latestStage: currentParsedStage,
            plddt: null,
            iptm: null,
            mrmsd: null,
            photo: null,
            switchScore: null,
            deltaPhoto: null,
            bindProb: null,
            kdUm: null,
            ligShift: null,
            mdHoloLig: null,
            mdApoLig: null,
            mdScore: null,
            status: "RUNNING",
            failReason: null,
          };
          candMap.set(vName, rec);
        }
        rec.latestStage = currentParsedStage;
        if (plddt !== null && plddt <= 100) rec.plddt = plddt;
        if (iptm !== null && iptm <= 1.05) rec.iptm = iptm;
        if (mrmsd !== null && mrmsd < 90) rec.mrmsd = mrmsd;
        if (photo !== null) rec.photo = photo;
        if (switchScore !== null) rec.switchScore = switchScore;
        if (deltaPhoto !== null) rec.deltaPhoto = deltaPhoto;
        if (bindProb !== null) rec.bindProb = bindProb;
        if (kdUm !== null) rec.kdUm = kdUm;
        if (ligShift !== null) rec.ligShift = ligShift;
        if (mdHoloLig !== null) rec.mdHoloLig = mdHoloLig;
        if (mdApoLig !== null) rec.mdApoLig = mdApoLig;
        if (mdScore !== null) rec.mdScore = mdScore;

        if (/\bFAIL\b/.test(line)) {
          rec.status = "FAIL";
          const reasonMatch = /FAIL\s*\[([^\]]+)\]/i.exec(line);
          if (reasonMatch) rec.failReason = reasonMatch[1].trim();
        } else if (/\bPASS\b/.test(line)) {
          rec.status = "PASS";
          rec.failReason = null;
        }
      }
    }
  }

  // Fallback active stage from parsed logs if jobStatus.stage is generic
  if (!activeStageId && !isCompleted && !isFailed && !isCancelled && stagesSeen.size > 0) {
    activeStageId = currentParsedStage;
  }

  const candidates = Array.from(candMap.values());
  funnel.validated3D = candidates.filter((c) => c.plddt !== null).length;
  funnel.passCount = candidates.filter((c) => c.status === "PASS").length;
  funnel.allosteryCount = candidates.filter((c) => c.switchScore !== null).length;
  funnel.boltz2Count = candidates.filter((c) => c.bindProb !== null).length;
  funnel.mdCount = candidates.filter((c) => c.mdHoloLig !== null || c.mdScore !== null).length;

  // Compute live bests & champion
  let bestPlddt: number | null = null;
  let bestMrmsd: number | null = null;
  let bestSwitch: number | null = null;
  let bestBindProb: number | null = null;
  let bestKd: number | null = null;
  let bestMdLig: number | null = null;
  let championName: string | null = null;
  let championScore = -Infinity;

  for (const c of candidates) {
    if (c.plddt !== null && (bestPlddt === null || c.plddt > bestPlddt)) bestPlddt = c.plddt;
    if (c.mrmsd !== null && (bestMrmsd === null || c.mrmsd < bestMrmsd)) bestMrmsd = c.mrmsd;
    if (c.switchScore !== null && (bestSwitch === null || c.switchScore > bestSwitch)) bestSwitch = c.switchScore;
    if (c.bindProb !== null && (bestBindProb === null || c.bindProb > bestBindProb)) bestBindProb = c.bindProb;
    if (c.kdUm !== null && (bestKd === null || c.kdUm < bestKd)) bestKd = c.kdUm;
    if (c.mdHoloLig !== null && (bestMdLig === null || c.mdHoloLig < bestMdLig)) bestMdLig = c.mdHoloLig;

    const rankScore =
      (c.status === "PASS" ? 100 : 0) +
      (c.plddt ?? 0) * 0.6 +
      (c.switchScore ?? 0) * 0.5 +
      (c.bindProb ?? 0) * 40 +
      (c.mdScore ?? 0) * 0.4;
    if (rankScore > championScore) {
      championScore = rankScore;
      championName = c.variantName;
    }
  }

  // Sort leaderboard: PASS first, then deepest stage / highest quality
  const sortedCandidates = [...candidates].sort((a, b) => {
    const passDiff = (b.status === "PASS" ? 1 : 0) - (a.status === "PASS" ? 1 : 0);
    if (passDiff !== 0) return passDiff;
    const scoreA = (a.plddt ?? 0) + (a.switchScore ?? 0) * 0.5 + (a.bindProb ?? 0) * 50;
    const scoreB = (b.plddt ?? 0) + (b.switchScore ?? 0) * 0.5 + (b.bindProb ?? 0) * 50;
    return scoreB - scoreA;
  });

  // Determine per-stage state & right-side badge
  const activeIdx = activeStageId ? STAGE_ORDER.indexOf(activeStageId) : -1;
  const stages: LiveStageSummary[] = PIPELINE_STAGES.map((st, idx) => {
    const disabled = enabledMap ? enabledMap[st.id] === false : false;
    let state: LiveStageState = "pending";
    if (disabled) {
      state = "skipped";
    } else if (isCompleted) {
      state = "done";
    } else if (isFailed) {
      if (idx === activeIdx || (activeIdx < 0 && st.id === currentParsedStage)) {
        state = "failed";
      } else if (activeIdx >= 0 && idx < activeIdx) {
        state = "done";
      } else if (stagesSeen.has(st.id)) {
        state = "done";
      }
    } else if (activeIdx >= 0) {
      if (idx < activeIdx) state = "done";
      else if (idx === activeIdx) state = isCancelled ? "pending" : "running";
    } else if (stagesSeen.has(st.id)) {
      state = "done";
    }

    let badgeText: string | null = null;
    if (st.id === "boltzgen" && (funnel.scaffoldsGenerated !== null || funnel.scaffoldsKept !== null)) {
      badgeText =
        funnel.scaffoldsKept !== null
          ? `${funnel.scaffoldsKept} sq.`
          : `${funnel.scaffoldsGenerated} diff.`;
    } else if (st.id === "ligandmpnn" && funnel.sequencesGenerated !== null) {
      badgeText = `${funnel.sequencesGenerated} séq.`;
    } else if (st.id === "prefilter" && funnel.sequencesKept !== null) {
      badgeText = `${funnel.sequencesKept} ret.`;
    } else if (st.id === "chai_hq" && funnel.validated3D > 0) {
      badgeText = `${funnel.validated3D} 3D · ${funnel.passCount} PASS`;
    } else if (st.id === "allostery" && bestSwitch !== null) {
      badgeText = `Sw ${bestSwitch.toFixed(1)}`;
    } else if (st.id === "boltz2" && bestBindProb !== null) {
      badgeText = `P(b) ${bestBindProb.toFixed(2)}`;
    } else if (st.id === "maturation" && stagesSeen.has("maturation")) {
      badgeText = bestKd !== null ? `Kd ${bestKd.toFixed(2)} µM` : "OK";
    } else if (st.id === "md_reporting") {
      if (bestMdLig !== null) badgeText = `${bestMdLig.toFixed(2)} Å`;
      else if (isCompleted) badgeText = `${funnel.passCount} PASS`;
    }

    return {
      id: st.id,
      label: st.label,
      shortLabel: st.shortLabel,
      moduleTag: STAGE_MODULE_TAG[st.id],
      description: st.description,
      state,
      badgeText,
      highlights: stageHighlights[st.id].slice(-4),
      logIndices: stageLogIndices[st.id],
      warnCount: stageWarns[st.id],
      errorCount: stageErrors[st.id],
    };
  });

  return {
    activeStageId,
    stages,
    candidates: sortedCandidates,
    funnel,
    best: {
      plddt: bestPlddt,
      mrmsd: bestMrmsd,
      switchScore: bestSwitch,
      bindProb: bestBindProb,
      kdUm: bestKd,
      mdHoloLig: bestMdLig,
      championName,
    },
    totalWarnings,
    totalErrors,
  };
}
