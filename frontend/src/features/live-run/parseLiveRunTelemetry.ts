import type { JobStatus } from "@/api/types";
import { PIPELINE_STAGES, type StageId } from "@/schemas/pipelineConfig";

export type LiveStageState = "pending" | "running" | "done" | "failed" | "skipped";
export type RunKind = "de_novo" | "lead_opt" | "skip_validation";

export interface LiveCandidateRecord {
  variantName: string;
  orderIndex: number;
  latestStage: StageId;
  stagesVisited: StageId[];
  stageVerdicts: Partial<Record<StageId, "PASS" | "FAIL" | "RUNNING">>;
  plddt: number | null;
  iptm: number | null;
  mrmsd: number | null;
  metLigDist: number | null;
  photo: number | null;
  switchScore: number | null;
  deltaBurial: number | null;
  deltaIptm: number | null;
  deltaPhoto: number | null;
  pocketDeltaRmsd: number | null;
  bindProb: number | null;
  kdUm: number | null;
  deltaG: number | null;
  deltaDeltaG: number | null;
  kdRatioApoHolo: number | null;
  ligShift: number | null;
  consensus: number | null;
  mdHoloLig: number | null;
  mdApoLig: number | null;
  mdScore: number | null;
  status: "PASS" | "FAIL" | "RUNNING";
  failReason: string | null;
  demotedPostMd: boolean;
}

export interface StageBreakdownSegment {
  label: string;
  count: number;
  pct: number;
  tone: "pass" | "accent" | "warn" | "fail" | "muted";
}

export interface StageArtifactItem {
  name: string;
  lengthAa?: number | null;
  hetatmCount?: number | null;
  burialPct?: number | null;
  plddt?: number | null;
  seqCount?: number | null;
  temperature?: number | null;
  biasLabel?: string | null;
  detail: string;
  badge: string;
  tone: "pass" | "accent" | "warn" | "fail" | "muted";
}

export interface LiveStageSummary {
  id: StageId;
  label: string;
  shortLabel: string;
  moduleTag: string;
  description: string;
  state: LiveStageState;
  executed: boolean;
  skipLabel: string | null;
  badgeText: string | null;
  nextStageId: StageId | null;
  nextStageLabel: string | null;
  inputCount: number | null;
  producedCount: number | null;
  passedCount: number | null;
  eliminatedCount: number | null;
  passRatePct: number | null;
  breakdown: StageBreakdownSegment[];
  artifacts: StageArtifactItem[];
  stageCandidates: LiveCandidateRecord[];
  highlights: string[];
  skipReason: string | null;
  logIndices: number[];
  warnCount: number;
  errorCount: number;
}

export interface LiveRunFunnel {
  scaffoldsGenerated: number | null;
  scaffoldsKept: number | null;
  sequencesGenerated: number | null;
  sequencesKept: number | null;
  sentTo3D: number | null;
  expressScreened: number | null;
  expressPromoted: number | null;
  validated3D: number;
  passCount: number;
  allosteryCount: number;
  boltz2Count: number;
  mdCount: number;
}

export interface LiveRunTelemetry {
  runKind: RunKind;
  leadOptParent: string | null;
  mdExecuted: boolean;
  maturationCycles: number | null;
  activeStageId: StageId | null;
  computedProgressPct: number;
  estimatedEtaSec: number | null;
  parsedTargetName: string | null;
  parsedLigandName: string | null;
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

// Realistic GPU wall-clock time weights (sums to 100 when all 11 stages are enabled;
// dynamically re-normalized when optional stages are disabled).
const STAGE_TIME_WEIGHT: Record<StageId, number> = {
  boltzgen: 16,
  ligandmpnn: 3,
  prefilter: 1,
  chai_express: 14,
  chai_hq: 14,
  auto_refine: 10,
  allostery: 12,
  switch_design: 6,
  boltz2: 7,
  maturation: 9,
  md_reporting: 8,
};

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
  if (l.includes("module 5") || l.includes("rapport final") || l.includes("┌─ rapport") || l.includes("rapport sauvegardé") || l.includes("report.csv")) return "md_reporting";
  if (l.includes("module 4") || l.includes("[openmm") || l.includes("dynamique moléculaire") || l.includes("md holo") || l.includes("gate post-md")) return "md_reporting";
  if (l.includes("3quater") || l.includes("[maturation") || l.includes("maturation de poche") || l.includes("maturation poche")) return "maturation";
  if (l.includes("3ter") || l.includes("[boltz-2") || l.includes("[boltz2") || l.includes("consensus boltz-2")) return "boltz2";
  if (l.includes("3bis-switch") || l.includes("switch multi-états") || l.includes("multi-state switch")) return "switch_design";
  if (l.includes("allostérie") || l.includes("allostery") || l.includes("holo (on) vs apo")) return "allostery";
  // Check Pre-Filter BEFORE Auto-Refine (Pre-Filter safety-net log mentions "corrigeable par Auto-Refine")
  if (l.includes("module 2bis") || l.includes("[pre-filter") || l.includes("smart pre-filter")) return "prefilter";
  if (
    l.includes("module 3-refine") ||
    l.includes("auto-refine") ||
    l.includes("[refine") ||
    l.includes("affinement itératif") ||
    l.includes("solublempnn")
  ) {
    return "auto_refine";
  }
  if (l.includes("[chai-1 hq") || l.includes("passe 2 haute précision") && !l.includes("passe 1 express")) return "chai_hq";
  if (l.includes("chai-1 express") || l.includes("chai-1 funnel") || l.includes("express funnel") || l.includes("[express") || l.includes("passe 1 express")) return "chai_express";
  if (l.includes("module 3 :") || l.includes("module 3 ") || l.includes("[chai-1") || l.includes("[chai1")) return "chai_hq";
  if (l.includes("module 2 :") || l.includes("module 2 ") || l.includes("[ligandmpnn") || l.includes("[proteinmpnn") || l.includes("[mpnn")) return "ligandmpnn";
  if (l.includes("module 1 :") || l.includes("module 1 ") || l.includes("[boltzgen") || l.includes("[rfdiffusion") || l.includes("[bindcraft")) return "boltzgen";
  return null;
}

function extractFloat(line: string, pattern: RegExp): number | null {
  const m = pattern.exec(line);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

function extractVariantName(line: string): string | null {
  // Match canonical scaffold_XXX_seq_YY (or scaffold_XXX) even when prefixed by camp_174139_ or mega_a100_...
  const m = /(?:^|[\s_/|[(])((?:scaffold|design|cand|var)_[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*)(?=[\s.,;:|\])]|$)/i.exec(line);
  return m ? m[1] : null;
}

function normalizeBreakdown(
  items: Array<{ label: string; count: number; tone: StageBreakdownSegment["tone"] }>,
): StageBreakdownSegment[] {
  const filtered = items.filter((i) => i.count > 0);
  const total = filtered.reduce((acc, i) => acc + i.count, 0);
  if (total <= 0) return [];
  return filtered.map((i) => ({
    ...i,
    pct: Math.max(2, Math.round((i.count / total) * 100)),
  }));
}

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
  const stageArtifacts: Record<StageId, StageArtifactItem[]> = {} as Record<StageId, StageArtifactItem[]>;
  const stageWarns: Record<StageId, number> = {} as Record<StageId, number>;
  const stageErrors: Record<StageId, number> = {} as Record<StageId, number>;
  const stageSkipReason: Record<StageId, string | null> = {} as Record<StageId, string | null>;
  const stageSubProgress: Record<StageId, number> = {} as Record<StageId, number>;
  const stagesSeen = new Set<StageId>();

  for (const id of STAGE_ORDER) {
    stageLogIndices[id] = [];
    stageHighlights[id] = [];
    stageArtifacts[id] = [];
    stageWarns[id] = 0;
    stageErrors[id] = 0;
    stageSkipReason[id] = null;
    stageSubProgress[id] = 0;
  }

  const funnel: LiveRunFunnel = {
    scaffoldsGenerated: null,
    scaffoldsKept: null,
    sequencesGenerated: null,
    sequencesKept: null,
    sentTo3D: null,
    expressScreened: null,
    expressPromoted: null,
    validated3D: 0,
    passCount: 0,
    allosteryCount: 0,
    boltz2Count: 0,
    mdCount: 0,
  };

  const prefilterRejects: Array<{ label: string; count: number; tone: StageBreakdownSegment["tone"] }> = [];
  let mpnnSeqPerScaffold: number | null = null;
  let mpnnTemp: number | null = null;
  let mpnnBias: string | null = null;

  const candMap = new Map<string, LiveCandidateRecord>();
  let candOrder = 0;
  let currentParsedStage: StageId | null = null;
  let parsedTargetName: string | null = null;
  let parsedLigandName: string | null = null;
  let totalWarnings = 0;
  let totalErrors = 0;
  let detectedLeadOpt =
    jobStatus?.run_kind === "lead_opt" ||
    String(jobStatus?.run_id ?? "").toLowerCase().startsWith("opt_");
  let detectedSkipValidation =
    jobStatus?.run_kind === "skip_validation" || Boolean(jobStatus?.skip_validation);
  let leadOptParent: string | null = jobStatus?.lead_opt_parent ?? null;
  let mdExecuted = false;
  let maturationCycles: number | null = null;
  let inSummaryTable = false;

  const cfgObj = (jobStatus?.config && typeof jobStatus.config === "object"
    ? jobStatus.config
    : null) as Record<string, Record<string, unknown> | undefined> | null;
  const rawGenBackend = String(cfgObj?.rfdiffusion?.backend ?? "").toLowerCase();
  let generatorBackend: "boltzgen" | "rfdiffusion" | "bindcraft" =
    rawGenBackend === "rfdiffusion"
      ? "rfdiffusion"
      : rawGenBackend === "bindcraft"
        ? "bindcraft"
        : "boltzgen";
  let mpnnModelLabel: string | null = null;

  for (let i = 0; i < logs.length; i++) {
    const line = logs[i];
    if (!parsedTargetName) {
      const mTgt = /\[INPUT\]\s*Cible\s*\(target\)\s*:\s*([^\s✓]+)/i.exec(line);
      if (mTgt) parsedTargetName = mTgt[1].split(/[\\/]/).pop() ?? null;
    }
    if (!parsedLigandName) {
      const mLig = /\[INPUT\]\s*Fluorophore\s*\(ligand\)\s*:\s*([^\s✓]+)/i.exec(line);
      if (mLig) parsedLigandName = mLig[1].split(/[\\/]/).pop() ?? null;
    }
    if (!detectedLeadOpt && (/MODE LEAD OPTIMIZATION|--lead-opt-bundle/i.test(line))) {
      detectedLeadOpt = true;
    }
    if (!leadOptParent) {
      const mPar = /Reprise directe depuis\s+([^\s─]+)|Parent\s+([A-Za-z0-9_.-]+)\s+chargé/i.exec(line);
      if (mPar) leadOptParent = (mPar[1] || mPar[2] || "").trim() || null;
    }
    if (!detectedSkipValidation && (/--skip-validation|\[SKIP\]\s*Étape de validation AlphaFold ignorée/i.test(line))) {
      detectedSkipValidation = true;
    }
    if (!mdExecuted && (/MODULE 4\s*:|\[OPENMM|OpenMM Relaxation|✓\s*\[MD\s+\d+\/\d+/i.test(line))) {
      mdExecuted = true;
    }
    const mGenChoice = /Générateur 3D\s*:\s*(BOLTZGEN|RFDIFFUSION|BINDCRAFT)/i.exec(line);
    if (mGenChoice) {
      const g = mGenChoice[1].toLowerCase();
      if (g === "rfdiffusion" || g === "bindcraft" || g === "boltzgen") generatorBackend = g;
    }
    const mMpnnMod = /Modèle sélectionné\s*:\s*(LIGANDMPNN|PROTEINMPNN|SOLUBLEMPNN)/i.exec(line);
    if (mMpnnMod && currentParsedStage === "ligandmpnn") {
      const m = mMpnnMod[1].toUpperCase();
      mpnnModelLabel = m === "PROTEINMPNN" ? "ProteinMPNN" : m === "SOLUBLEMPNN" ? "SolubleMPNN" : "LigandMPNN";
    }
    const mMatCyc = /MATURATION\s+Cycle\s+(\d+)\s*\/\s*(\d+)/i.exec(line);
    if (mMatCyc) {
      const totCyc = Number(mMatCyc[2]);
      if (Number.isFinite(totCyc) && totCyc > 0) maturationCycles = totCyc;
    }

    // Also prevent Maturation from regressing back to Boltz-2 / Allostery on internal sub-calls
    const detected = detectStageFromLine(line);
    if (detected) {
      const isInternalSubCall =
        (currentParsedStage === "chai_express" &&
          detected === "chai_hq" &&
          !line.toLowerCase().includes("module 3") &&
          !line.toLowerCase().includes("haute précision") &&
          !line.toLowerCase().includes("chai-1 hq")) ||
        ((currentParsedStage === "auto_refine" ||
          currentParsedStage === "switch_design" ||
          currentParsedStage === "maturation") &&
          (detected === "ligandmpnn" ||
            detected === "prefilter" ||
            detected === "chai_express" ||
            detected === "chai_hq" ||
            (currentParsedStage === "maturation" && (detected === "boltz2" || detected === "allostery"))) &&
          !line.toLowerCase().includes("module 2") &&
          !line.toLowerCase().includes("module 3 :"));
      if (!isInternalSubCall) {
        currentParsedStage = detected;
        stagesSeen.add(detected);
      }
    }
    if (currentParsedStage) {
      stageLogIndices[currentParsedStage].push(i);
    }

    if (currentParsedStage && /ignor[ée]e|aucun parent ne passe|aucune séquence.*générée/i.test(line)) {
      stageSkipReason[currentParsedStage] = line
        .replace(/^\d{2}:\d{2}:\d{2}\s+(?:INFO|WARNING|WARN|ERROR)\s*/i, "")
        .replace(/^\[(INFO|WARN|WARNING|ERROR|DEBUG)\]\s*/i, "")
        .replace(/^[⚠️⚠\s]+/, "")
        .trim();
    }

    // Track fine-grained intra-stage completion fraction (0..1) from real worker counters
    // e.g. "[Chai-1 8/21 | ...]", "[Allostery 5/12 | ...]", "[BoltzGen W2/4] ✓", "[Boltz-2 2/6]", etc.
    const mFrac = /✓\s*\[(?:Chai-1|Allostery|Boltz-?2|Maturation|OpenMM|MD)[^\]\d]*(\d+)\s*\/\s*(\d+)/i.exec(line);
    if (mFrac && currentParsedStage) {
      const doneN = Number(mFrac[1]);
      const totN = Number(mFrac[2]);
      if (totN > 0 && doneN >= 0) {
        stageSubProgress[currentParsedStage] = Math.max(
          stageSubProgress[currentParsedStage],
          Math.min(0.98, doneN / totN),
        );
      }
    } else if (currentParsedStage === "boltzgen") {
      const mBgW = /\[BoltzGen\s+W(\d+)\/(\d+)\]\s*✓/i.exec(line);
      if (mBgW) {
        const totW = Math.max(1, Number(mBgW[2]));
        stageSubProgress.boltzgen = Math.min(0.9, stageSubProgress.boltzgen + 0.85 / totW);
      } else if (line.includes("Classement 3D")) {
        stageSubProgress.boltzgen = Math.max(stageSubProgress.boltzgen, 0.95);
      }
    } else if (currentParsedStage === "allostery") {
      // Fallback: count completed "✓" lines if total candidates was announced
      const mAlloTot = /Validation Allostérique ON\/OFF\s*\((\d+)\s*candidat/i.exec(line);
      if (mAlloTot) stageSubProgress.allostery = Math.max(stageSubProgress.allostery, 0.05);
    }

    const upper = line.toUpperCase();
    if (upper.includes("ERROR") || upper.includes("EXCEPTION") || upper.includes("TRACEBACK")) {
      if (currentParsedStage) stageErrors[currentParsedStage]++;
      totalErrors++;
    } else if (upper.includes("WARN")) {
      if (currentParsedStage) stageWarns[currentParsedStage]++;
      totalWarnings++;
    }

    const cleanLine = line.replace(/^\[(INFO|WARN|WARNING|ERROR|DEBUG)\]\s*/i, "").trim();

    if (currentParsedStage === "boltzgen") {
      const mGen = /(\d+)\s+(?:squelettes?|designs?|backbones?)\s+(?:générés?|produits?|diffusés?)/i.exec(line);
      if (mGen) {
        const n = Number(mGen[1]);
        if (funnel.scaffoldsGenerated === null || n > funnel.scaffoldsGenerated) {
          funnel.scaffoldsGenerated = n;
        }
      }
      const mClass = /Classement 3D de\s+(\d+)\s+squelettes?.*?Top[- ]?(\d+)\s+cavités?\s+retenues?/i.exec(line);
      if (mClass) {
        funnel.scaffoldsGenerated = Number(mClass[1]);
        funnel.scaffoldsKept = Number(mClass[2]);
      }
      const mKept = /(\d+)\s+(?:retenus?|conservés?|sélectionnés?)/i.exec(line);
      if (mKept && funnel.scaffoldsKept === null) funnel.scaffoldsKept = Number(mKept[1]);
      const mEnd = /Scaffolding terminé.*?(\d+)\s+squelettes?\s+générés?/i.exec(line);
      if (mEnd && funnel.scaffoldsKept === null) funnel.scaffoldsKept = Number(mEnd[1]);
      if (mGen || mKept || mClass) stageHighlights.boltzgen.push(cleanLine);

      const mScafReady = /\[BOLTZGEN\]\s+([A-Za-z0-9_.-]+\.pdb)\s+prêt\s*\(([^)]+)\)/i.exec(line);
      if (mScafReady) {
        const inner = mScafReady[2];
        const lengthAa = extractFloat(inner, /(\d+)\s*AA/i);
        const hetatmCount = extractFloat(inner, /(\d+)\s*atomes?\s*HETATM/i);
        const burialPct = extractFloat(inner, /burial\s*[=:]\s*(\d+(?:\.\d+)?)(?:\s*%|\s*\/\s*100)?/i);
        const rawName = mScafReady[1].replace(/\.pdb$/i, "");
        const cleanName = extractVariantName(rawName) ?? rawName;
        if (!stageArtifacts.boltzgen.some((a) => a.name === cleanName)) {
          stageArtifacts.boltzgen.push({
            name: cleanName,
            lengthAa,
            hetatmCount,
            burialPct,
            detail: inner,
            badge: "Qualifié → MPNN",
            tone: "pass",
          });
        }
      } else {
        const mRfdScaf = /Scaffold\s*\[\d+\]\s*:\s*([^\s]+)\s*\((\d+)\s*résidus([^)]*)\)/i.exec(line);
        if (mRfdScaf) {
          const rawName = mRfdScaf[1].replace(/\.pdb$/i, "");
          const cleanName = extractVariantName(rawName) ?? rawName;
          if (!stageArtifacts.boltzgen.some((a) => a.name === cleanName)) {
            stageArtifacts.boltzgen.push({
              name: cleanName,
              lengthAa: Number(mRfdScaf[2]),
              hetatmCount: null,
              burialPct: extractFloat(mRfdScaf[3], /burial\s*[=:]\s*(\d+(?:\.\d+)?)/i),
              detail: `${mRfdScaf[2]} AA`,
              badge: "Qualifié → MPNN",
              tone: "pass",
            });
          }
        }
      }
    } else if (currentParsedStage === "ligandmpnn") {
      const mT = /(?:\bT\s*[=:]|Température d'échantillonnage\s*:)\s*(\d+(?:\.\d+)?)/i.exec(line);
      if (mT) mpnnTemp = Number(mT[1]);
      const mBias = /biais\s+([^)]+)/i.exec(line);
      if (mBias) mpnnBias = mBias[1].trim();
      const mOmit = /Acides aminés omis[^:]*:\s*(.+)$/i.exec(line);
      if (mOmit && !mpnnBias) mpnnBias = `Omis: ${mOmit[1].trim()} (poche ligand + métal)`;

      const mMult = /(\d+)\s+squelettes?\s*[×x*]\s*(\d+)\s+séquences?\s*=\s*(\d+)/i.exec(line);
      if (mMult) {
        if (funnel.scaffoldsKept === null) funnel.scaffoldsKept = Number(mMult[1]);
        mpnnSeqPerScaffold = Number(mMult[2]);
        funnel.sequencesGenerated = Number(mMult[3]);
        stageHighlights.ligandmpnn.push(cleanLine);
      } else {
        const mSeq = /(\d+)\s+séquences?\s+(?:générées?|conçues?|optimisées?)/i.exec(line);
        if (mSeq) {
          funnel.sequencesGenerated = Number(mSeq[1]);
          stageHighlights.ligandmpnn.push(cleanLine);
        }
        const mPer = /Séquences par squelette\s*:\s*(\d+)/i.exec(line);
        if (mPer) mpnnSeqPerScaffold = Number(mPer[1]);
      }
    } else if (currentParsedStage === "prefilter") {
      const mPf = /(\d+)\s*\/\s*(\d+)\s+séquences?\s+(?:retenues?|qualifiées?)/i.exec(line);
      if (mPf) {
        funnel.sequencesKept = Number(mPf[1]);
        if (funnel.sequencesGenerated === null) funnel.sequencesGenerated = Number(mPf[2]);
        stageHighlights.prefilter.push(cleanLine);
      }
      // Real production format: "Smart Pre-Filter Universel (CPU) : 108 séquences → 21 qualifiées pour Chai-1 (87 éliminées)"
      const mPfReal = /Smart Pre-Filter[^:]*:\s*(\d+)\s+séquences?\s*→\s*(\d+)\s+qualifiées?/i.exec(line);
      if (mPfReal) {
        funnel.sequencesGenerated = Number(mPfReal[1]);
        funnel.sequencesKept = Number(mPfReal[2]);
        funnel.sentTo3D = Number(mPfReal[2]);
        stageHighlights.prefilter.push(cleanLine);
      }
      const mTop = /Top\s*(\d+)\s+(?:envoyées?|promues?|sélectionnées?)/i.exec(line);
      if (mTop) funnel.sentTo3D = Number(mTop[1]);

      const mSol = /(\d+)\s+(?:solubilit[ée]|précipitation)/i.exec(line);
      if (mSol && Number(mSol[1]) > 0) prefilterRejects.push({ label: "Solubilité", count: Number(mSol[1]), tone: "warn" });
      const mLiab = /(\d+)\s+liabilit(?:[ée]s?|ies)/i.exec(line);
      if (mLiab && Number(mLiab[1]) > 0) prefilterRejects.push({ label: "Liabilités", count: Number(mLiab[1]), tone: "fail" });
      const mCys = /(\d+)\s+Cys(?:\s+(?:impaires?|incompatibles?))?/i.exec(line);
      if (mCys && Number(mCys[1]) > 0) prefilterRejects.push({ label: "Cys incompatibles", count: Number(mCys[1]), tone: "fail" });
      const mNat = /(\d+)\s+Native/i.exec(line);
      if (mNat && Number(mNat[1]) > 0) prefilterRejects.push({ label: "Séquences natives", count: Number(mNat[1]), tone: "muted" });
      const mQuota = /(\d+)\s+Quota\s*Top[- ]?\d+/i.exec(line);
      if (mQuota && Number(mQuota[1]) > 0) prefilterRejects.push({ label: "Quota Top-K / squelette", count: Number(mQuota[1]), tone: "accent" });
      const mCharge = /(\d+)\s+(?:pI|charge)/i.exec(line);
      if (mCharge && Number(mCharge[1]) > 0) prefilterRejects.push({ label: "Charge / pI", count: Number(mCharge[1]), tone: "warn" });
    } else if (currentParsedStage === "chai_express") {
      const mExp = /(\d+)\s+(?:candidats?|séquences?|séq)\s+(?:criblés?|évalués?)/i.exec(line);
      if (mExp) funnel.expressScreened = Number(mExp[1]);
      const mFun = /Passe 1 Express\s*\((\d+)\s*séq/i.exec(line);
      if (mFun) funnel.expressScreened = Number(mFun[1]);
      const mSurv = /(\d+)\s*\/\s*(\d+)\s+survivant\(s\)\s+promu\(s\)/i.exec(line);
      if (mSurv) {
        funnel.expressPromoted = Number(mSurv[1]);
        funnel.expressScreened = Number(mSurv[2]);
        // Mark the explicitly promoted Express variants in stageArtifacts.chai_express
        const promotedNames = new Set<string>();
        const colonIdx = line.indexOf(":");
        if (colonIdx >= 0) {
          for (const tok of line.slice(colonIdx + 1).split(",")) {
            const vn = extractVariantName(tok.trim());
            if (vn) promotedNames.add(vn);
          }
        }
        if (promotedNames.size > 0) {
          for (const art of stageArtifacts.chai_express) {
            if (promotedNames.has(art.name)) {
              art.badge = "Promu → Chai-1 HQ";
              art.tone = "pass";
            } else {
              art.badge = "Écarté Express";
              art.tone = "muted";
            }
          }
        }
      } else {
        const mProm = /Top[- ]?(\d+)\s*(?:promus?|passent|\|)/i.exec(line);
        if (mProm && funnel.expressPromoted === null) funnel.expressPromoted = Number(mProm[1]);
      }
      if (mExp || mFun || mSurv) stageHighlights.chai_express.push(cleanLine);

      const mExpFold = /\[Chai-1\s+\d+\/\d+[^\]]*\]\s+(\S+)\s+replié.*?pLDDT\s*=\s*(\d+(?:\.\d+)?)/i.exec(line);
      const mExpItem = /\b(?:[A-Za-z0-9_]+_)?((?:scaffold|design|cand|var)_[A-Za-z0-9_]+)\b.*?(?:pLDDT\s*[=:]\s*(\d+(?:\.\d+)?)).*?(promu|écarté|retenu|PASS|FAIL)/i.exec(line);
      if (mExpFold) {
        const cleanName = extractVariantName(mExpFold[1]) ?? mExpFold[1];
        const plddtVal = Number(mExpFold[2]);
        const okExpress = plddtVal >= 75;
        if (!stageArtifacts.chai_express.some((a) => a.name === cleanName)) {
          stageArtifacts.chai_express.push({
            name: cleanName,
            plddt: plddtVal,
            detail: `pLDDT ${plddtVal.toFixed(1)}`,
            badge: okExpress ? "Éligible → Chai-1 HQ" : "Sous seuil (<75)",
            tone: okExpress ? "pass" : "muted",
          });
        }
      } else if (mExpItem) {
        const promoted = /promu|retenu|PASS/i.test(mExpItem[3]);
        if (!stageArtifacts.chai_express.some((a) => a.name === mExpItem[1])) {
          stageArtifacts.chai_express.push({
            name: mExpItem[1],
            plddt: Number(mExpItem[2]),
            detail: `pLDDT ${mExpItem[2]}`,
            badge: promoted ? "Promu → Chai-1 HQ" : "Écarté Express",
            tone: promoted ? "pass" : "muted",
          });
        }
      }
    } else if (currentParsedStage === "auto_refine" && (line.includes("[Refine]") || line.includes("AUTO-REFINE"))) {
      stageHighlights.auto_refine.push(cleanLine);
    } else if (currentParsedStage === "maturation" && line.includes("Cycle")) {
      stageHighlights.maturation.push(cleanLine);
    }

    if (line.includes("RESUME OptoBind-AI")) {
      inSummaryTable = true;
    } else if (inSummaryTable && (line.includes("Rapport CSV") || line.includes("Pipeline OptoBind-AI terminé"))) {
      inSummaryTable = false;
    }

    const vName = !inSummaryTable ? extractVariantName(line) : null;
    if (vName && !line.includes("[UNCONSTRAINED]") && !/\b(?:FAIL\s+X|PASS\s+V)\b/.test(line)) {
      const plddt = extractFloat(line, /pLDDT\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const iptm = extractFloat(line, /ipTM\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mrmsd = extractFloat(line, /mRMSD\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const metLigDist = extractFloat(line, /Met-Lig\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const photo = extractFloat(line, /\bPhoto(?:\([^)]*\))?\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const switchScore = extractFloat(line, /\bSwitch\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const deltaBurial = extractFloat(line, /ΔBurial\s*[=:]\s*([+-]?\d+(?:\.\d+)?)/i);
      const deltaIptm = extractFloat(line, /ΔipTM(?:\(ON\/OFF\))?\s*[=:]\s*([+-]?\d+(?:\.\d+)?)/i);
      const deltaPhoto = extractFloat(line, /ΔPhoto\s*[=:]\s*([+-]?\d+(?:\.\d+)?)/i);
      const pocketDeltaRmsd = extractFloat(line, /PocketΔRMSD\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const bindProb = extractFloat(line, /P\(bind\)\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const kdUm = extractFloat(line, /\bKd\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const deltaG = extractFloat(line, /(?<!Δ)ΔG\s*[=:]\s*([+-]?\d+(?:\.\d+)?)/i);
      const deltaDeltaG = extractFloat(line, /ΔΔG\s*[=:]\s*([+-]?\d+(?:\.\d+)?)/i);
      const kdRatioApoHolo = extractFloat(line, /Kd_Apo\/Holo\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const ligShift = extractFloat(line, /LigΔ\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const consensus = extractFloat(line, /Consensus\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mdHoloLig =
        extractFloat(line, /MD\s*Holo\s*Lig\s*[=:]\s*(\d+(?:\.\d+)?)/i) ??
        extractFloat(line, /Holo\([^)]*\bLig\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mdApoLig =
        extractFloat(line, /MD\s*Apo\s*Lig\s*[=:]\s*(\d+(?:\.\d+)?)/i) ??
        extractFloat(line, /Apo\([^)]*\bLig\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const mdScore = extractFloat(line, /MD[\s_]*Score\s*[=:]\s*(\d+(?:\.\d+)?)/i);
      const isDemoted = /rétrogradé\s+PASS\s*→\s*FAIL/i.test(line);

      const hasAnyMetric =
        plddt !== null ||
        iptm !== null ||
        mrmsd !== null ||
        photo !== null ||
        switchScore !== null ||
        bindProb !== null ||
        mdHoloLig !== null ||
        mdScore !== null ||
        isDemoted;

      if (hasAnyMetric && currentParsedStage) {
        let rec = candMap.get(vName);
        if (!rec) {
          rec = {
            variantName: vName,
            orderIndex: ++candOrder,
            latestStage: currentParsedStage,
            stagesVisited: [],
            stageVerdicts: {},
            plddt: null,
            iptm: null,
            mrmsd: null,
            metLigDist: null,
            photo: null,
            switchScore: null,
            deltaBurial: null,
            deltaIptm: null,
            deltaPhoto: null,
            pocketDeltaRmsd: null,
            bindProb: null,
            kdUm: null,
            deltaG: null,
            deltaDeltaG: null,
            kdRatioApoHolo: null,
            ligShift: null,
            consensus: null,
            mdHoloLig: null,
            mdApoLig: null,
            mdScore: null,
            status: "RUNNING",
            failReason: null,
            demotedPostMd: false,
          };
          candMap.set(vName, rec);
        }

        const attrStage: StageId =
          currentParsedStage === "md_reporting" || mdHoloLig !== null || mdScore !== null || isDemoted
            ? "md_reporting"
            : currentParsedStage === "maturation"
              ? "maturation"
              : bindProb !== null
                ? "boltz2"
                : currentParsedStage === "switch_design"
                  ? "switch_design"
                  : switchScore !== null && currentParsedStage === "allostery"
                    ? "allostery"
                    : currentParsedStage;

        if (!rec.stagesVisited.includes(attrStage)) {
          rec.stagesVisited.push(attrStage);
        }
        rec.latestStage = attrStage;

        if (plddt !== null && plddt <= 100) rec.plddt = plddt;
        if (iptm !== null && iptm <= 1.05) rec.iptm = iptm;
        if (mrmsd !== null && mrmsd < 90) rec.mrmsd = mrmsd;
        if (metLigDist !== null) rec.metLigDist = metLigDist;
        if (photo !== null) rec.photo = photo;
        if (switchScore !== null) rec.switchScore = switchScore;
        if (deltaBurial !== null) rec.deltaBurial = deltaBurial;
        if (deltaIptm !== null) rec.deltaIptm = deltaIptm;
        if (deltaPhoto !== null) rec.deltaPhoto = deltaPhoto;
        if (pocketDeltaRmsd !== null) rec.pocketDeltaRmsd = pocketDeltaRmsd;
        if (bindProb !== null) rec.bindProb = bindProb;
        if (kdUm !== null) rec.kdUm = kdUm;
        if (deltaG !== null) rec.deltaG = deltaG;
        if (deltaDeltaG !== null) rec.deltaDeltaG = deltaDeltaG;
        if (kdRatioApoHolo !== null) rec.kdRatioApoHolo = kdRatioApoHolo;
        if (ligShift !== null) rec.ligShift = ligShift;
        if (consensus !== null) rec.consensus = consensus;
        if (mdHoloLig !== null) rec.mdHoloLig = mdHoloLig;
        if (mdApoLig !== null) rec.mdApoLig = mdApoLig;
        if (mdScore !== null) rec.mdScore = mdScore;

        if (isDemoted) {
          rec.demotedPostMd = true;
          rec.status = "FAIL";
          rec.stageVerdicts[attrStage] = "FAIL";
          const mMsg = /FAIL\s*:\s*(.+)$/i.exec(line);
          if (mMsg) {
            const cleaned = mMsg[1].trim();
            if (!/^archive\s+report\.csv$/i.test(cleaned)) {
              rec.failReason = cleaned;
            }
          }
        } else if (/\bFAIL\b/.test(line)) {
          rec.status = "FAIL";
          rec.stageVerdicts[attrStage] = "FAIL";
          const reasonMatch = /FAIL\s*\[([^\]]+)\]/i.exec(line);
          if (reasonMatch) {
            rec.failReason = reasonMatch[1].trim();
          } else {
            const autoReasons: string[] = [];
            if (rec.plddt !== null && rec.plddt < 85) autoReasons.push(`pLDDT ${rec.plddt.toFixed(1)}<85`);
            if (rec.mrmsd !== null && rec.mrmsd > 1.5) autoReasons.push(`mRMSD ${rec.mrmsd.toFixed(1)}Å`);
            if (rec.metLigDist !== null && rec.metLigDist > 10.5) autoReasons.push(`Met-Lig ${rec.metLigDist.toFixed(1)}Å`);
            if (autoReasons.length > 0) rec.failReason = autoReasons.slice(0, 2).join(", ");
          }
        } else if (/\bPASS\b/.test(line) || (attrStage === "allostery" && line.includes("✓"))) {
          rec.status = "PASS";
          rec.stageVerdicts[attrStage] = "PASS";
          rec.failReason = null;
        } else if (attrStage === "md_reporting" && (mdScore !== null || mdHoloLig !== null)) {
          // Real OpenMM MD result line: "✓ [MD 1/4 | CUDA | 145s] ... | MD_Score=72.4/100 | Holo(... Lig=2.12 Å) | Apo(Lig=4.88 Å)"
          const mdStable = (mdHoloLig === null || mdHoloLig <= 2.5) && (mdScore === null || mdScore >= 50);
          rec.stageVerdicts[attrStage] = mdStable ? "PASS" : "FAIL";
        } else if (!rec.stageVerdicts[attrStage]) {
          rec.stageVerdicts[attrStage] = "RUNNING";
        }
      }
    }
  }

  // Synthesize structured LigandMPNN rows from retained scaffolds / batch stats when MPNN ran
  if (funnel.sequencesGenerated !== null) {
    const perScaf = mpnnSeqPerScaffold ?? (funnel.scaffoldsKept ? Math.round(funnel.sequencesGenerated / funnel.scaffoldsKept) : funnel.sequencesGenerated);
    if (stageArtifacts.boltzgen.length > 0) {
      stageArtifacts.ligandmpnn = stageArtifacts.boltzgen.map((bg) => ({
        name: bg.name,
        lengthAa: bg.lengthAa ?? null,
        seqCount: perScaf,
        temperature: mpnnTemp,
        biasLabel: mpnnBias ?? "Ligand + métal verrouillé",
        detail: `${perScaf} séquences`,
        badge: "Envoyées → suite",
        tone: "accent",
      }));
    } else {
      stageArtifacts.ligandmpnn = [
        {
          name: `Lot complet (${funnel.scaffoldsKept ?? "—"} squelettes)`,
          seqCount: funnel.sequencesGenerated,
          temperature: mpnnTemp,
          biasLabel: mpnnBias ?? "Ligand + métal verrouillé",
          detail: `${funnel.sequencesGenerated} séquences`,
          badge: "Envoyées → suite",
          tone: "accent",
        },
      ];
    }
  }

  const runKind: RunKind = detectedLeadOpt
    ? "lead_opt"
    : detectedSkipValidation
      ? "skip_validation"
      : "de_novo";

  if (!isCompleted && !isFailed && !isCancelled && stagesSeen.size > 0) {
    if (!activeStageId) {
      activeStageId = currentParsedStage;
    } else if (activeStageId === "chai_hq" && currentParsedStage === "chai_express") {
      // Backend maps both Chai-1 Express and HQ to stage="validation"; trust parsed Express log phase
      activeStageId = "chai_express";
    }
  }

  const candidates = Array.from(candMap.values());
  funnel.validated3D = candidates.filter((c) => c.plddt !== null).length;
  funnel.passCount = candidates.filter((c) => c.status === "PASS").length;
  funnel.allosteryCount = candidates.filter((c) => c.switchScore !== null).length;
  funnel.boltz2Count = candidates.filter((c) => c.bindProb !== null).length;
  funnel.mdCount = candidates.filter((c) => c.mdHoloLig !== null || c.mdScore !== null).length;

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

  const sortCandidates = (list: LiveCandidateRecord[]) =>
    [...list].sort((a, b) => {
      const passDiff = (b.status === "PASS" ? 1 : 0) - (a.status === "PASS" ? 1 : 0);
      if (passDiff !== 0) return passDiff;
      const scoreA = (a.plddt ?? 0) + (a.switchScore ?? 0) * 0.5 + (a.bindProb ?? 0) * 50 + (a.mdScore ?? 0) * 0.5;
      const scoreB = (b.plddt ?? 0) + (b.switchScore ?? 0) * 0.5 + (b.bindProb ?? 0) * 50 + (b.mdScore ?? 0) * 0.5;
      return scoreB - scoreA;
    });

  const sortedCandidates = sortCandidates(candidates);

  const LEAD_OPT_SKIPPED = new Set<StageId>([
    "boltzgen",
    "ligandmpnn",
    "prefilter",
    "chai_express",
    "chai_hq",
    "auto_refine",
  ]);
  const SKIP_VAL_KEPT = new Set<StageId>(["boltzgen", "ligandmpnn", "md_reporting"]);

  const activeIdx = activeStageId ? STAGE_ORDER.indexOf(activeStageId) : -1;
  let highestSeenIdx = -1;
  for (const id of stagesSeen) {
    const idx = STAGE_ORDER.indexOf(id);
    if (idx > highestSeenIdx) highestSeenIdx = idx;
  }
  if (activeIdx > highestSeenIdx) highestSeenIdx = activeIdx;

  const isMock = jobStatus?.mode === "mock";
  const mdConfigEnabled = cfgObj?.md ? Boolean(cfgObj.md.enabled ?? true) : true;
  const mdActiveForLabel = mdExecuted || (!isCompleted && runKind !== "skip_validation" && mdConfigEnabled);

  // Pass 1: Resolve stage candidates, real execution evidence, dynamic labels, and states
  const stagePass1 = PIPELINE_STAGES.map((st, idx) => {
    let stageCands: LiveCandidateRecord[] = [];
    if (st.id === "chai_hq") {
      stageCands = sortCandidates(
        candidates.filter((c) => c.stagesVisited.includes("chai_hq")),
      );
    } else if (st.id === "auto_refine") {
      stageCands = sortCandidates(
        candidates.filter((c) => c.stagesVisited.includes("auto_refine") || /_r\d+$/i.test(c.variantName)),
      );
    } else if (st.id === "allostery") {
      stageCands = sortCandidates(
        candidates.filter(
          (c) =>
            c.stagesVisited.includes("allostery") ||
            (stagesSeen.has("allostery") && (c.deltaBurial !== null || c.pocketDeltaRmsd !== null)),
        ),
      );
    } else if (st.id === "switch_design") {
      stageCands = sortCandidates(
        candidates.filter((c) => c.stagesVisited.includes("switch_design")),
      );
    } else if (st.id === "boltz2") {
      stageCands = sortCandidates(
        candidates.filter(
          (c) =>
            c.stagesVisited.includes("boltz2") ||
            (stagesSeen.has("boltz2") && c.bindProb !== null && !c.stagesVisited.includes("maturation")),
        ),
      );
    } else if (st.id === "maturation") {
      stageCands = sortCandidates(
        candidates.filter((c) => c.stagesVisited.includes("maturation") || /_m\d+$/i.test(c.variantName)),
      );
    } else if (st.id === "md_reporting") {
      stageCands = sortCandidates(
        candidates.filter((c) => c.mdHoloLig !== null || c.mdScore !== null),
      );
    }

    const executed =
      stagesSeen.has(st.id) ||
      stageCands.length > 0 ||
      stageArtifacts[st.id].length > 0 ||
      (st.id === "boltzgen" && (funnel.scaffoldsGenerated !== null || funnel.scaffoldsKept !== null)) ||
      (st.id === "ligandmpnn" && funnel.sequencesGenerated !== null) ||
      (st.id === "prefilter" && funnel.sequencesKept !== null) ||
      (st.id === "chai_express" && (funnel.expressScreened !== null || funnel.expressPromoted !== null));

    let state: LiveStageState = "pending";
    let skipLabel: string | null = null;

    const configDisabled = enabledMap ? enabledMap[st.id] === false : false;

    if (runKind === "lead_opt" && !executed && (LEAD_OPT_SKIPPED.has(st.id) || st.id === "allostery" || st.id === "switch_design")) {
      state = "skipped";
      skipLabel = st.id === "allostery" ? "Évaluée sur parent / maturation" : "Hors optimisation";
    } else if (runKind === "skip_validation" && !executed && !SKIP_VAL_KEPT.has(st.id)) {
      state = "skipped";
      skipLabel = "Validation 3D ignorée";
    } else if (configDisabled && !executed) {
      state = "skipped";
      skipLabel = "Désactivée";
    } else if (!isMock && logs.length > 0 && !executed && isCompleted && st.id !== "md_reporting") {
      state = "skipped";
      skipLabel = "Non exécutée";
    } else if (!isMock && logs.length > 0 && !executed && highestSeenIdx > idx) {
      state = "skipped";
      skipLabel = "Ignorée (bypass)";
    } else if (isCompleted) {
      state = "done";
    } else if (isFailed) {
      if (idx === activeIdx || (activeIdx < 0 && st.id === currentParsedStage)) {
        state = "failed";
      } else if ((activeIdx >= 0 && idx < activeIdx) || executed) {
        state = "done";
      }
    } else if (activeIdx >= 0) {
      if (idx < activeIdx) state = "done";
      else if (idx === activeIdx) state = isCancelled ? "pending" : "running";
    } else if (executed) {
      state = "done";
    }

    // Dynamic contextual labels & descriptions adapted to actual backend / run kind
    let label = st.label;
    let shortLabel = st.shortLabel;
    let moduleTag = STAGE_MODULE_TAG[st.id];
    let description = st.description;

    if (st.id === "boltzgen") {
      if (generatorBackend === "rfdiffusion") {
        label = "RFdiffusion All-Atom";
        shortLabel = "RFdiffusion";
      } else if (generatorBackend === "bindcraft") {
        label = "BindCraft";
        shortLabel = "BindCraft";
      } else {
        label = "BoltzGen";
        shortLabel = "BoltzGen";
      }
    } else if (st.id === "ligandmpnn" && mpnnModelLabel) {
      label = mpnnModelLabel;
      shortLabel = mpnnModelLabel === "LigandMPNN" ? "MPNN" : mpnnModelLabel;
    } else if (st.id === "boltz2" && runKind === "lead_opt") {
      description = leadOptParent
        ? `Évaluation baseline Boltz-2 (Holo/Apo ΔΔG) du parent ${leadOptParent}`
        : "Évaluation baseline Boltz-2 (Holo/Apo ΔΔG) du candidat parent";
    } else if (st.id === "maturation" && runKind === "lead_opt") {
      const cycTxt = maturationCycles ? `${maturationCycles} cycle${maturationCycles > 1 ? "s" : ""}` : "cycles dirigés";
      description = leadOptParent
        ? `Évolution locale de poche (${cycTxt}, Boltz-2 + Allostérie) depuis ${leadOptParent}`
        : `Évolution locale de poche (${cycTxt}, Boltz-2 + Allostérie)`;
    } else if (st.id === "md_reporting" && !mdActiveForLabel) {
      label = "Rapport final";
      shortLabel = "Rapport";
      moduleTag = "Module 5 · Rapport";
      description = "Consolidation des scores, solubilité Protein-Sol & export report.csv";
    }

    return {
      st,
      label,
      shortLabel,
      moduleTag,
      description,
      state,
      executed,
      skipLabel,
      stageCands,
    };
  });

  // Pass 2: Wire nextStage strictly along the active (non-skipped) stages of THIS run
  const activeStageList = stagePass1.filter((s) => s.state !== "skipped");
  const findNextActiveStage = (id: StageId): { id: StageId; shortLabel: string } | null => {
    const pos = activeStageList.findIndex((s) => s.st.id === id);
    if (pos < 0 || pos >= activeStageList.length - 1) return null;
    const nxt = activeStageList[pos + 1];
    return { id: nxt.st.id, shortLabel: nxt.shortLabel };
  };

  const stages: LiveStageSummary[] = stagePass1.map(
    ({ st, label, shortLabel, moduleTag, description, state, executed, skipLabel, stageCands }) => {
      const nextStage = state === "skipped" ? null : findNextActiveStage(st.id);

      let inputCount: number | null = null;
      let producedCount: number | null = null;
      let passedCount: number | null = null;
      let eliminatedCount: number | null = null;
      let breakdown: StageBreakdownSegment[] = [];
      const artifacts = stageArtifacts[st.id].map((a) =>
        st.id === "ligandmpnn" && nextStage
          ? { ...a, badge: `Qualifiées → ${nextStage.shortLabel}` }
          : a,
      );

      if (st.id === "boltzgen") {
        producedCount = funnel.scaffoldsGenerated;
        passedCount = funnel.scaffoldsKept ?? (artifacts.length > 0 ? artifacts.length : null);
        if (producedCount !== null && passedCount !== null) {
          eliminatedCount = Math.max(0, producedCount - passedCount);
          breakdown = normalizeBreakdown([
            { label: `Retenus → ${nextStage?.shortLabel ?? "MPNN"}`, count: passedCount, tone: "pass" },
            { label: "Écartés (géométrie / diversité)", count: eliminatedCount, tone: "muted" },
          ]);
        }
      } else if (st.id === "ligandmpnn") {
        inputCount = funnel.scaffoldsKept;
        producedCount = funnel.sequencesGenerated;
        passedCount = funnel.sequencesGenerated;
        if (producedCount !== null) {
          breakdown = normalizeBreakdown([
            {
              label: mpnnSeqPerScaffold
                ? `${producedCount} séquences (${mpnnSeqPerScaffold}/squelette) → ${nextStage?.shortLabel ?? "Suite"}`
                : `${producedCount} séquences conçues → ${nextStage?.shortLabel ?? "Suite"}`,
              count: producedCount,
              tone: "accent",
            },
          ]);
        }
      } else if (st.id === "prefilter") {
        inputCount = funnel.sequencesGenerated;
        producedCount = funnel.sequencesKept;
        passedCount = funnel.sentTo3D ?? funnel.sequencesKept;
        if (inputCount !== null && funnel.sequencesKept !== null) {
          eliminatedCount = Math.max(0, inputCount - funnel.sequencesKept);
          const items: Array<{ label: string; count: number; tone: StageBreakdownSegment["tone"] }> = [
            {
              label: funnel.sentTo3D
                ? `Promues Top-${funnel.sentTo3D} → ${nextStage?.shortLabel ?? "Chai-1"}`
                : `Qualifiées → ${nextStage?.shortLabel ?? "Chai-1"}`,
              count: funnel.sentTo3D ?? funnel.sequencesKept,
              tone: "pass",
            },
          ];
          if (funnel.sentTo3D && funnel.sequencesKept > funnel.sentTo3D) {
            items.push({
              label: "Réserve qualifiée",
              count: funnel.sequencesKept - funnel.sentTo3D,
              tone: "accent",
            });
          }
          if (prefilterRejects.length > 0) {
            items.push(...prefilterRejects);
          } else if (eliminatedCount > 0) {
            items.push({ label: "Écartées pré-filtre", count: eliminatedCount, tone: "fail" });
          }
          breakdown = normalizeBreakdown(items);
        }
      } else if (st.id === "chai_express") {
        inputCount = funnel.expressScreened ?? funnel.sentTo3D;
        producedCount = funnel.expressScreened;
        passedCount = funnel.expressPromoted;
        if (producedCount !== null && passedCount !== null) {
          eliminatedCount = Math.max(0, producedCount - passedCount);
          breakdown = normalizeBreakdown([
            { label: `Promus Top-${passedCount} → ${nextStage?.shortLabel ?? "Chai-1 HQ"}`, count: passedCount, tone: "pass" },
            { label: "Écartés Express", count: eliminatedCount, tone: "muted" },
          ]);
        }
      } else if (stageCands.length > 0) {
        producedCount = stageCands.length;
        const stagePass = stageCands.filter((c) => {
          const v = c.stageVerdicts[st.id];
          return v === "PASS" || (v === undefined && c.status === "PASS");
        }).length;
        const stageFail = stageCands.filter((c) => {
          const v = c.stageVerdicts[st.id];
          return v === "FAIL" || (v === undefined && c.status === "FAIL");
        }).length;
        const stageOther = Math.max(0, stageCands.length - stagePass - stageFail);
        passedCount = stagePass;
        eliminatedCount = stageFail;

        const items: Array<{ label: string; count: number; tone: StageBreakdownSegment["tone"] }> = [
          {
            label: nextStage
              ? `Qualifiés d'office → ${nextStage.shortLabel}`
              : "Finalistes PASS exportés",
            count: stagePass,
            tone: "pass",
          },
        ];
        if (stageOther > 0) {
          items.push({
            label: state === "done" ? "Parents / Évalués" : "En cours d'évaluation",
            count: stageOther,
            tone: "accent",
          });
        }
        if (stageFail > 0) {
          items.push({
            label: st.id === "chai_hq" ? "Écartés / À affiner" : "Écartés (FAIL)",
            count: stageFail,
            tone: "fail",
          });
        }
        breakdown = normalizeBreakdown(items);
      }

      const denom = st.id === "prefilter" ? inputCount : producedCount;
      const passRatePct =
        denom && denom > 0 && passedCount !== null
          ? Math.min(100, Math.round((passedCount / denom) * 100))
          : null;

      let badgeText: string | null = null;
      if (state !== "skipped") {
        if (st.id === "boltzgen" && (funnel.scaffoldsGenerated !== null || funnel.scaffoldsKept !== null)) {
          badgeText =
            funnel.scaffoldsKept !== null
              ? `${funnel.scaffoldsKept} sq.`
              : `${funnel.scaffoldsGenerated} diff.`;
        } else if (st.id === "ligandmpnn" && funnel.sequencesGenerated !== null) {
          badgeText = `${funnel.sequencesGenerated} séq.`;
        } else if (st.id === "prefilter" && funnel.sequencesKept !== null) {
          badgeText = funnel.sentTo3D ? `Top ${funnel.sentTo3D}` : `${funnel.sequencesKept} ret.`;
        } else if (st.id === "chai_express" && funnel.expressPromoted !== null) {
          badgeText = `Top ${funnel.expressPromoted}`;
        } else if (st.id === "chai_hq" && stageCands.length > 0) {
          badgeText = `${passedCount ?? 0}/${stageCands.length} PASS`;
        } else if (st.id === "auto_refine" && stageCands.length > 0) {
          badgeText = `+${stageCands.length} aff.`;
        } else if (st.id === "allostery" && stageCands.length > 0) {
          const stBestSw = stageCands.reduce<number | null>(
            (acc, c) => (c.switchScore !== null && (acc === null || c.switchScore > acc) ? c.switchScore : acc),
            null,
          );
          if (stBestSw !== null) badgeText = `Sw ${stBestSw.toFixed(1)}`;
        } else if (st.id === "switch_design" && stageCands.length > 0) {
          badgeText = `${stageCands.length} sw.`;
        } else if (st.id === "boltz2" && stageCands.length > 0) {
          const stBestPb = stageCands.reduce<number | null>(
            (acc, c) => (c.bindProb !== null && (acc === null || c.bindProb > acc) ? c.bindProb : acc),
            null,
          );
          if (stBestPb !== null) badgeText = `P(b) ${stBestPb.toFixed(2)}`;
        } else if (st.id === "maturation" && (executed || stageCands.length > 0)) {
          const stBestPb = stageCands.reduce<number | null>(
            (acc, c) => (c.bindProb !== null && (acc === null || c.bindProb > acc) ? c.bindProb : acc),
            null,
          );
          const stBestKd = stageCands.reduce<number | null>(
            (acc, c) => (c.kdUm !== null && (acc === null || c.kdUm < acc) ? c.kdUm : acc),
            null,
          );
          if (stBestPb !== null) badgeText = `P(b) ${stBestPb.toFixed(2)}`;
          else if (stBestKd !== null) badgeText = `Kd ${stBestKd.toFixed(2)} µM`;
          else badgeText = "OK";
        } else if (st.id === "md_reporting") {
          if (bestMdLig !== null) badgeText = `${bestMdLig.toFixed(2)} Å`;
          else if (isCompleted) badgeText = `${funnel.passCount} PASS`;
        }
      }

      return {
        id: st.id,
        label,
        shortLabel,
        moduleTag,
        description,
        state,
        executed,
        skipLabel,
        badgeText,
        nextStageId: nextStage?.id ?? null,
        nextStageLabel: nextStage?.shortLabel ?? null,
        inputCount,
        producedCount,
        passedCount,
        eliminatedCount,
        passRatePct,
        breakdown,
        artifacts,
        stageCandidates: stageCands,
        highlights: stageHighlights[st.id].slice(-4),
        skipReason: stageSkipReason[st.id],
        logIndices: stageLogIndices[st.id],
        warnCount: stageWarns[st.id],
        errorCount: stageErrors[st.id],
      };
    },
  );

  // Compute realistic time-weighted progress % (0..100) from completed + active stage sub-progress
  let computedProgressPct = Math.min(100, Math.max(0, Math.round(jobStatus?.progress_pct ?? 0)));
  if (isCompleted) {
    computedProgressPct = 100;
  } else if (logs.length > 0 && jobStatus?.mode !== "mock") {
    const enabledList = stages.filter((s) => s.state !== "skipped");
    const totalWeight = enabledList.reduce((acc, s) => acc + STAGE_TIME_WEIGHT[s.id], 0) || 100;
    let earned = 0;
    for (const s of enabledList) {
      const w = STAGE_TIME_WEIGHT[s.id];
      if (s.state === "done") {
        earned += w;
      } else if (s.state === "running") {
        // Use real intra-stage worker fraction (or gentle log-based floor of 10% once active)
        const frac = Math.max(
          stageSubProgress[s.id],
          s.logIndices.length > 0 ? Math.min(0.15, s.logIndices.length * 0.02) : 0.04,
        );
        earned += w * frac;
      }
    }
    computedProgressPct = Math.max(1, Math.min(99, Math.round((earned / totalWeight) * 100)));
  }

  let estimatedEtaSec: number | null = jobStatus?.eta_sec ?? null;
  if (
    estimatedEtaSec === null &&
    !isCompleted &&
    !isFailed &&
    !isCancelled &&
    jobStatus?.elapsed_sec &&
    computedProgressPct >= 8 &&
    computedProgressPct < 99
  ) {
    estimatedEtaSec = Math.round((jobStatus.elapsed_sec * (100 - computedProgressPct)) / computedProgressPct);
  }

  return {
    runKind,
    leadOptParent,
    mdExecuted: mdActiveForLabel,
    maturationCycles,
    activeStageId,
    computedProgressPct,
    estimatedEtaSec,
    parsedTargetName,
    parsedLigandName,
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
