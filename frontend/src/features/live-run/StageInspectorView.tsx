import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowRight, ArrowUpRight, CheckCircle2, Clock, Loader2, Sparkles, Terminal, XCircle } from "lucide-react";
import type { StageId } from "@/schemas/pipelineConfig";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { cn } from "@/ui/design-system";
import type {
  LiveCandidateRecord,
  LiveStageSummary,
  RunKind,
  StageBreakdownSegment,
} from "./parseLiveRunTelemetry";

interface StageInspectorViewProps {
  stage: LiveStageSummary;
  allCandidates: LiveCandidateRecord[];
  showAllCandidates: boolean;
  isRunning: boolean;
  runKind?: RunKind;
  leadOptParent?: string | null;
  mdExecuted?: boolean;
  onSelectStage: (stageId: StageId) => void;
  onOpenLogs: () => void;
  onOpenCandidate?: (variantName: string) => void;
}

const TONE_BAR_BG: Record<StageBreakdownSegment["tone"], string> = {
  pass: "bg-[var(--status-pass)]",
  accent: "bg-[var(--accent)]",
  warn: "bg-[var(--status-warn)]",
  fail: "bg-[var(--status-fail)]",
  muted: "bg-[var(--text-muted)]/35",
};

const TONE_DOT_BG: Record<StageBreakdownSegment["tone"], string> = {
  pass: "bg-[var(--status-pass)]",
  accent: "bg-[var(--accent)]",
  warn: "bg-[var(--status-warn)]",
  fail: "bg-[var(--status-fail)]",
  muted: "bg-[var(--text-muted)]/60",
};

const TONE_PILL_CLS: Record<StageBreakdownSegment["tone"], string> = {
  pass: "border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)]/50 text-[var(--status-pass)]",
  accent: "border-[var(--accent)]/30 bg-[var(--accent-soft)]/55 text-[var(--accent)]",
  warn: "border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)]/50 text-[var(--status-warn)]",
  fail: "border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)]/45 text-[var(--status-fail)]",
  muted: "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-muted)]",
};

const STAGE_GATE_INFO: Record<StageId, { input: string; criteria: string; output: string }> = {
  boltzgen: {
    input: "Cible PDB + motifs verrouillés + fluorophore",
    criteria: "Géométrie de poche enfouie (burial ≥ 60%), absence de clashs & diversité structurale",
    output: "Squelettes 3D retenus envoyés au design de séquences",
  },
  ligandmpnn: {
    input: "Squelettes 3D retenus par BoltzGen / RFdiffusion",
    criteria: "Inverse folding sensible au métal et au fluorophore (biais poche π-stack)",
    output: "Banque de séquences candidates",
  },
  prefilter: {
    input: "Toutes les séquences générées par LigandMPNN",
    criteria: "Solubilité Protein-Sol, absence de liabilités chimiques, Cys paires, charge/pI",
    output: "Top-K séquences qualifiées envoyées au repliement 3D GPU",
  },
  chai_express: {
    input: "Top séquences issues du pré-filtrage",
    criteria: "Passe rapide 1 sample / 60 steps (pLDDT ≥ 75, diversité par squelette)",
    output: "Top-K promus en validation Haute Précision",
  },
  chai_hq: {
    input: "Candidats promus d'Express ou du pré-filtre",
    criteria: "pLDDT ≥ 85, mRMSD ≤ 1.5 Å, enfouissement ligand, coordination métal & photophysique",
    output: "Candidats PASS qualifiés d'office pour l'allostérie / Boltz-2",
  },
  auto_refine: {
    input: "Meilleurs candidats proches des seuils ou à surface hydrophobe",
    criteria: "Refixation locale de poche & polissage SolubleMPNN, re-validation Chai-1",
    output: "Variants affinés promus PASS",
  },
  allostery: {
    input: "Candidats qualifiés en état Holo (ON)",
    criteria: "Comparaison structurale Holo (ON) vs Apo (OFF) : Switch ≥ 20, ΔBurial, ΔPhoto",
    output: "Biosenseurs à vrai comportement ON/OFF",
  },
  switch_design: {
    input: "Parents avec potentiel allostérique",
    criteria: "Optimisation différentielle Holo − α·Apo pour maximiser le contraste ON/OFF",
    output: "Variants Switch renforcés",
  },
  boltz2: {
    input: "Meilleurs candidats Chai-1 / Allostérie",
    criteria: "Consensus structural orthogonal (LigΔ) + probabilité P(bind) & Kd estimé",
    output: "Candidats haute affinité qualifiés pour maturation / MD",
  },
  maturation: {
    input: "Parents sélectionnés (affinité + Switch ON/OFF)",
    criteria: "Évolution dirigée locale couplée au contre-biais Apo (cycles 1–2)",
    output: "Finalistes maturés haute affinité & fort Switch",
  },
  md_reporting: {
    input: "Top finalistes Holo + Apo",
    criteria: "Dynamique moléculaire OpenMM 310 K : rétention Holo < 2.5 Å, libération Apo & gates finaux",
    output: "Finalistes PASS exportés (report.csv, FASTA, PDB)",
  },
};

function candidateStageDestination(
  cand: LiveCandidateRecord,
  stage: LiveStageSummary,
): { label: string; tone: StageBreakdownSegment["tone"] } {
  const verdict = cand.stageVerdicts[stage.id] ?? cand.status;

  if (stage.id === "md_reporting") {
    if (cand.demotedPostMd) {
      return { label: "Rétrogradé", tone: "fail" };
    }
    if (verdict === "PASS") {
      return { label: cand.status === "PASS" ? "Élite PASS" : "Stable MD", tone: "pass" };
    }
    if (verdict === "FAIL") {
      return { label: "Instable MD", tone: "fail" };
    }
    return { label: stage.state === "done" ? "Évalué" : "Simulation…", tone: stage.state === "done" ? "muted" : "accent" };
  }

  if (verdict === "FAIL") {
    return {
      label: "Écarté",
      tone: "fail",
    };
  }

  if (verdict === "PASS") {
    if (stage.nextStageLabel) {
      const compactNext = stage.nextStageLabel === "MD & Rapport" ? "MD" : stage.nextStageLabel;
      return { label: `Qualifié → ${compactNext}`, tone: "pass" };
    }
    return { label: "PASS", tone: "pass" };
  }

  if (stage.state === "done") {
    return { label: "Évalué", tone: "muted" };
  }
  return { label: "En cours", tone: "accent" };
}

function MetricBar({
  value,
  max,
  tone,
}: {
  value: number;
  max: number;
  tone: StageBreakdownSegment["tone"];
}) {
  const pct = Math.max(4, Math.min(100, Math.round((value / max) * 100)));
  return (
    <span className="inline-block h-[2.5px] w-12 overflow-hidden rounded-full bg-[var(--border-strong)]/45 align-middle">
      <span
        className={cn("block h-full rounded-full transition-[width] duration-300", TONE_BAR_BG[tone])}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

export function StageInspectorView({
  stage,
  allCandidates,
  showAllCandidates,
  isRunning,
  runKind = "de_novo",
  leadOptParent = null,
  mdExecuted = true,
  onSelectStage,
  onOpenLogs,
  onOpenCandidate,
}: StageInspectorViewProps) {
  const showReportFallback =
    !showAllCandidates &&
    stage.id === "md_reporting" &&
    !mdExecuted &&
    allCandidates.length > 0;

  // Global cross-stage merged table (also used for Report-only final stage when MD was not executed)
  if (showAllCandidates || showReportFallback) {
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-[13px]">
          <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-muted)]">
            <tr>
              <th className="py-3 pr-3 pl-6 font-medium">Candidat ({allCandidates.length})</th>
              <th className="px-3 py-3 font-medium">pLDDT</th>
              <th className="px-3 py-3 font-medium">mRMSD</th>
              <th className="px-3 py-3 font-medium">Photo</th>
              <th className="px-3 py-3 font-medium">Switch</th>
              <th className="px-3 py-3 font-medium">Boltz-2</th>
              {mdExecuted && <th className="px-3 py-3 font-medium">MD Lig</th>}
              <th className="py-3 pr-6 pl-3 text-right font-medium">Statut</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]/50">
            {allCandidates.map((cand) => (
              <tr
                key={cand.variantName}
                onClick={onOpenCandidate ? () => onOpenCandidate(cand.variantName) : undefined}
                title={onOpenCandidate ? "Ouvrir en 3D dans l’Explorateur" : undefined}
                className={cn(
                  "group transition-colors hover:bg-[var(--bg-hover)]/45",
                  onOpenCandidate && "cursor-pointer",
                )}
              >
                <td className="py-3 pr-3 pl-6">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-num font-medium text-[var(--text-primary)]">{cand.variantName}</span>
                    {onOpenCandidate && (
                      <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--accent)] opacity-0 transition-opacity group-hover:opacity-100" />
                    )}
                  </div>
                  {cand.failReason && (
                    <div className="mt-0.5 max-w-[320px] truncate text-[11.5px] text-[var(--status-fail)]/85" title={cand.failReason}>
                      {cand.failReason}
                    </div>
                  )}
                </td>
                <td className="font-mono-num px-3 py-3">
                  {cand.plddt !== null ? (
                    <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: plddtColor(cand.plddt) }} />
                      {cand.plddt.toFixed(1)}
                    </span>
                  ) : (
                    <span className="text-[var(--text-muted)]">—</span>
                  )}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                  {cand.mrmsd !== null ? `${cand.mrmsd.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                  {cand.photo !== null ? cand.photo.toFixed(1) : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                  {cand.switchScore !== null ? cand.switchScore.toFixed(1) : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                  {cand.bindProb !== null ? (
                    <span>
                      <span className="font-medium">{cand.bindProb.toFixed(2)}</span>
                      {cand.kdUm !== null && (
                        <span className="ml-1.5 text-[11.5px] text-[var(--text-muted)]">{cand.kdUm.toFixed(2)} µM</span>
                      )}
                    </span>
                  ) : (
                    <span className="text-[var(--text-muted)]">—</span>
                  )}
                </td>
                {mdExecuted && (
                  <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                    {cand.mdHoloLig !== null ? `${cand.mdHoloLig.toFixed(2)} Å` : "—"}
                  </td>
                )}
                <td className="py-3 pr-6 pl-3 text-right">
                  <StatusPill
                    label={cand.status === "PASS" ? "PASS" : cand.status === "FAIL" ? "FAIL" : "En cours"}
                    tone={cand.status === "PASS" ? "pass" : cand.status === "FAIL" ? "fail" : "accent"}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const hasFlowNumbers =
    stage.inputCount !== null ||
    stage.producedCount !== null ||
    stage.passedCount !== null ||
    stage.breakdown.length > 0;

  const hasStructuredTable =
    stage.stageCandidates.length > 0 ||
    stage.artifacts.length > 0 ||
    (stage.id === "prefilter" && stage.breakdown.length > 0);

  const baseGate = STAGE_GATE_INFO[stage.id];
  const gateInfo =
    stage.id === "boltz2" && runKind === "lead_opt"
      ? {
          input: leadOptParent ? `Candidat parent ${leadOptParent}` : "Candidat parent de l'optimisation",
          criteria: "Baseline Boltz-2 Holo/Apo (P(bind), Kd, ΔΔG, LigΔ) avant maturation de poche",
          output: "Baseline établie → Maturation de poche",
        }
      : stage.id === "maturation" && runKind === "lead_opt"
        ? {
            input: leadOptParent ? `Poche du parent ${leadOptParent}` : "Poche du candidat parent",
            criteria: "Évolution dirigée locale (photoLock + negApo), criblage Boltz-2 & validation Chai-1 + Allostérie",
            output: "Meilleurs mutants maturés promus",
          }
        : stage.id === "md_reporting" && !mdExecuted
          ? {
              input: "Candidats validés du run",
              criteria: "Consolidation des métriques, solubilité Protein-Sol & génération de report.csv",
              output: "Rapport final exporté (report.csv, FASTA, PDB)",
            }
          : baseGate;

  return (
    <motion.div
      key={stage.id}
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Clean Per-Stage Visual Flow & Proportional Selection Bar */}
      {hasFlowNumbers && (
        <div className="shrink-0 space-y-3 border-b border-[var(--border)]/70 px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
              {stage.inputCount !== null && (
                <>
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-display-num text-[20px] font-bold text-[var(--text-secondary)]">
                      {stage.inputCount}
                    </span>
                    <span className="text-[12px] text-[var(--text-muted)]">en entrée</span>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]/60" />
                </>
              )}

              {stage.producedCount !== null && (
                <>
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-display-num text-[20px] font-bold text-[var(--text-primary)]">
                      {stage.producedCount}
                    </span>
                    <span className="text-[12px] text-[var(--text-muted)]">
                      {stage.id === "boltzgen"
                        ? "générés"
                        : stage.id === "ligandmpnn"
                          ? "séquences conçues"
                          : stage.id === "prefilter"
                            ? "qualifiées"
                            : "évalués"}
                    </span>
                  </div>
                  {stage.passedCount !== null && stage.id !== "ligandmpnn" && (
                    <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]/60" />
                  )}
                </>
              )}

              {stage.passedCount !== null && stage.id !== "ligandmpnn" && (
                <div className="flex items-baseline gap-1.5">
                  <span className="font-display-num text-[20px] font-bold text-[var(--status-pass)]">
                    {stage.passedCount}
                  </span>
                  <span className="text-[12px] font-medium text-[var(--status-pass)]">
                    {stage.id === "prefilter" || stage.id === "chai_express"
                      ? "promus"
                      : stage.id === "boltzgen"
                        ? "retenus"
                        : stage.id === "md_reporting"
                          ? "finalistes PASS"
                          : "qualifiés"}
                  </span>
                  {stage.passRatePct !== null && (
                    <span className="font-mono-num text-[12px] text-[var(--text-muted)]">
                      ({stage.passRatePct}%)
                    </span>
                  )}
                </div>
              )}

              {stage.eliminatedCount !== null && stage.eliminatedCount > 0 && (
                <span className="font-mono-num ml-1 rounded-[5px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                  {stage.eliminatedCount} écarté{stage.eliminatedCount > 1 ? "s" : ""}
                </span>
              )}
            </div>

            {stage.nextStageId && stage.nextStageLabel && (
              <button
                type="button"
                onClick={() => onSelectStage(stage.nextStageId!)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-control)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-btn-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
              >
                <span className="text-[var(--text-muted)]">Étape suivante :</span>
                <span className="text-[var(--text-primary)]">{stage.nextStageLabel}</span>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--accent)]" />
              </button>
            )}
          </div>

          {stage.breakdown.length > 0 && (
            <div className="space-y-2">
              <div className="flex h-[4px] w-full gap-0.5 overflow-hidden rounded-full bg-[var(--bg-track)]">
                {stage.breakdown.map((seg) => (
                  <div
                    key={seg.label}
                    style={{ width: `${seg.pct}%` }}
                    title={`${seg.label} : ${seg.count} (${seg.pct}%)`}
                    className={cn("h-full rounded-full transition-[width] duration-300", TONE_BAR_BG[seg.tone])}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px]">
                {stage.breakdown.map((seg) => (
                  <span key={seg.label} className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                    <span className={cn("h-2 w-2 rounded-full", TONE_DOT_BG[seg.tone])} />
                    <span>{seg.label}</span>
                    <strong className="font-mono-num font-semibold text-[var(--text-primary)]">
                      {seg.count}
                    </strong>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stage Body: Structured Scientific Table */}
      {hasStructuredTable ? (
        <div key={`table-${stage.id}`} className="min-h-0 flex-1 overflow-auto">
          <StageStructuredTable stage={stage} onOpenCandidate={onOpenCandidate} />
        </div>
      ) : (
        <div key={`empty-${stage.id}`} className="flex min-h-0 flex-1 flex-col justify-center px-6 py-8">
          <div className="mx-auto w-full max-w-2xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 text-[13.5px] font-medium text-[var(--text-primary)]">
                {stage.state === "running" && isRunning ? (
                  <span key="st-running" className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                    <span>Calcul {stage.shortLabel} en cours…</span>
                  </span>
                ) : stage.skipReason ? (
                  <span key="st-skipped" className="inline-flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-[var(--status-warn)]" />
                    <span className="text-[var(--status-warn)]">Étape ignorée par garde-fou</span>
                  </span>
                ) : stage.state === "done" ? (
                  <span key="st-done" className="inline-flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-[var(--status-pass)]" />
                    <span className="text-[var(--text-primary)]">Étape terminée (aucun nouveau candidat)</span>
                  </span>
                ) : (
                  <span key="st-pending" className="inline-flex items-center gap-2">
                    <Clock className="h-4 w-4 text-[var(--text-muted)]" />
                    <span className="text-[var(--text-secondary)]">Étape en attente d’exécution</span>
                  </span>
                )}
              </div>

              {stage.logIndices.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenLogs}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-[var(--accent)] hover:underline"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>Console ({stage.logIndices.length})</span>
                </button>
              )}
            </div>

            {stage.skipReason && (
              <div className="rounded-[10px] border border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)] px-4 py-3 text-[13px] leading-relaxed text-[var(--status-warn)]">
                {stage.skipReason}
              </div>
            )}

            <div className="divide-y divide-[var(--border)]/60 rounded-[12px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/35">
              <div className="flex items-start justify-between gap-6 px-5 py-3.5 text-[13px] leading-relaxed">
                <span className="shrink-0 font-medium text-[var(--text-muted)]">Entrée</span>
                <span className="text-right text-[var(--text-primary)]">{gateInfo.input}</span>
              </div>
              <div className="flex items-start justify-between gap-6 px-5 py-3.5 text-[13px] leading-relaxed">
                <span className="shrink-0 font-medium text-[var(--text-muted)]">Critères de sélection</span>
                <span className="text-right text-[var(--text-secondary)]">{gateInfo.criteria}</span>
              </div>
              <div className="flex items-start justify-between gap-6 px-5 py-3.5 text-[13px] leading-relaxed">
                <span className="shrink-0 font-medium text-[var(--text-muted)]">Suite</span>
                <span className="text-right font-medium text-[var(--status-pass)]">
                  {stage.nextStageLabel ? `${gateInfo.output} → ${stage.nextStageLabel}` : gateInfo.output}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
}

const TABLE_CLS = "w-full border-collapse text-left text-[13px]";
const THEAD_CLS =
  "sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-muted)] whitespace-nowrap";

function StatusPill({
  label,
  tone,
  icon,
}: {
  label: string;
  tone: StageBreakdownSegment["tone"];
  icon?: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-[5px] border px-2 py-0.5 text-[11px] font-medium",
        TONE_PILL_CLS[tone],
      )}
    >
      {icon ?? (
        <span
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            TONE_DOT_BG[tone],
            tone === "pass" && "shadow-[0_0_5px_var(--status-pass)]",
          )}
        />
      )}
      {label}
    </span>
  );
}

/** Clean, multi-column scientific table tailored to EVERY single pipeline stage */
function StageStructuredTable({
  stage,
  onOpenCandidate,
}: {
  stage: LiveStageSummary;
  onOpenCandidate?: (variantName: string) => void;
}) {
  // 1. BoltzGen / RFdiffusion — Real multi-column scaffold table
  if (stage.id === "boltzgen") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-3 pl-6 font-medium">Squelette ({stage.artifacts.length})</th>
            <th className="px-3 py-3 font-medium">Longueur</th>
            <th className="px-3 py-3 font-medium">Atomes HETATM</th>
            <th className="px-3 py-3 font-medium">Enfouissement</th>
            <th className="py-3 pr-6 pl-3 text-right font-medium">Qualification</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.artifacts.map((art, i) => (
            <tr key={`${art.name}-${i}`} className="transition-colors hover:bg-[var(--bg-hover)]/45">
              <td className="font-mono-num py-3 pr-3 pl-6 font-medium text-[var(--text-primary)]">
                {art.name}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                {art.lengthAa != null ? `${art.lengthAa} AA` : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                {art.hetatmCount != null ? `${art.hetatmCount} at.` : "—"}
              </td>
              <td className="font-mono-num px-3 py-3">
                {art.burialPct != null ? (
                  <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                    <span className="w-10">{art.burialPct.toFixed(0)}%</span>
                    <MetricBar
                      value={art.burialPct}
                      max={100}
                      tone={art.burialPct >= 65 ? "pass" : "accent"}
                    />
                  </span>
                ) : (
                  <span className="text-[var(--text-muted)]">—</span>
                )}
              </td>
              <td className="py-3 pr-6 pl-3 text-right">
                <StatusPill
                  label={stage.nextStageLabel ? `Qualifié → ${stage.nextStageLabel}` : art.badge}
                  tone={art.tone}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  // 2. LigandMPNN — Per-scaffold sequence generation matrix
  if (stage.id === "ligandmpnn") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-3 pl-6 font-medium">Squelette source ({stage.artifacts.length})</th>
            <th className="px-3 py-3 font-medium">Longueur</th>
            <th className="px-3 py-3 font-medium">Séquences</th>
            <th className="px-3 py-3 font-medium">Température</th>
            <th className="px-3 py-3 font-medium">Biais de poche</th>
            <th className="py-3 pr-6 pl-3 text-right font-medium">Suite</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.artifacts.map((art, i) => (
            <tr key={`${art.name}-${i}`} className="transition-colors hover:bg-[var(--bg-hover)]/45">
              <td className="font-mono-num py-3 pr-3 pl-6 font-medium text-[var(--text-primary)]">
                {art.name}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                {art.lengthAa != null ? `${art.lengthAa} AA` : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 font-semibold text-[var(--text-primary)]">
                {art.seqCount != null ? `${art.seqCount} séq.` : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                {art.temperature != null ? `T = ${art.temperature.toFixed(2)}` : "—"}
              </td>
              <td className="px-3 py-3 text-[12.5px] text-[var(--text-secondary)]">
                {art.biasLabel ?? "Ligand + métal verrouillé"}
              </td>
              <td className="py-3 pr-6 pl-3 text-right">
                <StatusPill label={art.badge} tone={art.tone} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  // 3. Smart Pre-Filter — Real Filter Matrix Table (Promoted, Reserve, Rejection reasons)
  if (stage.id === "prefilter") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-3 pl-6 font-medium">Critère de criblage CPU</th>
            <th className="px-3 py-3 font-medium">Séquences</th>
            <th className="px-3 py-3 font-medium">Part du lot</th>
            <th className="py-3 pr-6 pl-3 text-right font-medium">Décision</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.breakdown.map((seg) => (
            <tr key={seg.label} className="transition-colors hover:bg-[var(--bg-hover)]/45">
              <td className="py-3 pr-3 pl-6">
                <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                  <span className={cn("h-2 w-2 rounded-full", TONE_DOT_BG[seg.tone])} />
                  {seg.label}
                </span>
              </td>
              <td className="font-mono-num px-3 py-3 font-semibold text-[var(--text-primary)]">
                {seg.count} séq.
              </td>
              <td className="font-mono-num px-3 py-3">
                <span className="inline-flex items-center gap-2.5 text-[var(--text-secondary)]">
                  <span className="w-10">{seg.pct}%</span>
                  <MetricBar value={seg.pct} max={100} tone={seg.tone} />
                </span>
              </td>
              <td className="py-3 pr-6 pl-3 text-right">
                <StatusPill
                  label={
                    seg.tone === "pass"
                      ? `Qualifiées → ${stage.nextStageLabel ?? "3D"}`
                      : seg.tone === "accent"
                        ? "En réserve"
                        : "Écartées CPU"
                  }
                  tone={seg.tone}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  // 4. Chai-1 Express — Structured screening table with pLDDT bar & threshold
  if (stage.id === "chai_express") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-3 pl-6 font-medium">Candidat Express ({stage.artifacts.length})</th>
            <th className="px-3 py-3 font-medium">pLDDT Express</th>
            <th className="px-3 py-3 font-medium">Seuil</th>
            <th className="py-3 pr-6 pl-3 text-right font-medium">Décision</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.artifacts.map((art, i) => (
            <tr
              key={`${art.name}-${i}`}
              onClick={onOpenCandidate ? () => onOpenCandidate(art.name) : undefined}
              title={onOpenCandidate ? "Ouvrir en 3D dans l’Explorateur" : undefined}
              className={cn(
                "transition-colors hover:bg-[var(--bg-hover)]/45",
                onOpenCandidate && "cursor-pointer",
              )}
            >
              <td className="font-mono-num py-3 pr-3 pl-6 font-medium text-[var(--text-primary)]">
                {art.name}
              </td>
              <td className="font-mono-num px-3 py-3">
                {art.plddt != null ? (
                  <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: plddtColor(art.plddt) }} />
                    <span className="w-10">{art.plddt.toFixed(1)}</span>
                    <MetricBar value={art.plddt} max={100} tone={art.plddt >= 75 ? "pass" : "muted"} />
                  </span>
                ) : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-muted)]">≥ 75.0</td>
              <td className="py-3 pr-6 pl-3 text-right">
                <StatusPill label={art.badge} tone={art.tone} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  // 5–11. Scoring stages (Chai-1 HQ, Refine, Allostery, Switch, Boltz-2, Maturation, MD)
  const candidates = stage.stageCandidates;

  if (stage.id === "allostery") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-3 pl-6 font-medium">Candidat ({candidates.length})</th>
            <th className="px-3 py-3 font-medium">Switch / 100</th>
            <th className="px-3 py-3 font-medium">ΔBurial</th>
            <th className="px-3 py-3 font-medium">ΔipTM (ON/OFF)</th>
            <th className="px-3 py-3 font-medium">ΔPhoto</th>
            <th className="px-3 py-3 font-medium">Pocket ΔRMSD</th>
            <th className="py-3 pr-6 pl-3 text-right font-medium">Qualification</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            return (
              <tr
                key={c.variantName}
                onClick={onOpenCandidate ? () => onOpenCandidate(c.variantName) : undefined}
                title={onOpenCandidate ? "Ouvrir en 3D dans l’Explorateur" : undefined}
                className={cn(
                  "transition-colors hover:bg-[var(--bg-hover)]/45",
                  onOpenCandidate && "cursor-pointer",
                )}
              >
                <td className="font-mono-num py-3 pr-3 pl-6 font-medium text-[var(--text-primary)]">{c.variantName}</td>
                <td className="font-mono-num px-3 py-3">
                  {c.switchScore !== null ? (
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <span>{c.switchScore.toFixed(1)}</span>
                      <MetricBar value={c.switchScore} max={60} tone={c.switchScore >= 25 ? "pass" : "accent"} />
                    </span>
                  ) : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--status-pass)]">
                  {c.deltaBurial !== null ? `${c.deltaBurial >= 0 ? "+" : ""}${c.deltaBurial.toFixed(1)}%` : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                  {c.deltaIptm !== null ? `${c.deltaIptm >= 0 ? "+" : ""}${c.deltaIptm.toFixed(2)}` : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                  {c.deltaPhoto !== null ? `${c.deltaPhoto >= 0 ? "+" : ""}${c.deltaPhoto.toFixed(1)}` : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                  {c.pocketDeltaRmsd !== null ? `${c.pocketDeltaRmsd.toFixed(2)} Å` : "—"}
                </td>
                <td className="py-3 pr-6 pl-3 text-right">
                  <StatusPill label={dest.label} tone={dest.tone} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  if (stage.id === "switch_design") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-3 pl-6 font-medium">Variant Switch ({candidates.length})</th>
            <th className="px-3 py-3 font-medium">Switch / 100</th>
            <th className="px-3 py-3 font-medium">ΔPhoto</th>
            <th className="px-3 py-3 font-medium">pLDDT</th>
            <th className="py-3 pr-6 pl-3 text-right font-medium">Qualification</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            return (
              <tr
                key={c.variantName}
                onClick={onOpenCandidate ? () => onOpenCandidate(c.variantName) : undefined}
                title={onOpenCandidate ? "Ouvrir en 3D dans l’Explorateur" : undefined}
                className={cn(
                  "transition-colors hover:bg-[var(--bg-hover)]/45",
                  onOpenCandidate && "cursor-pointer",
                )}
              >
                <td className="font-mono-num py-3 pr-3 pl-6 font-medium text-[var(--text-primary)]">{c.variantName}</td>
                <td className="font-mono-num px-3 py-3">
                  {c.switchScore !== null ? (
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <span>{c.switchScore.toFixed(1)}</span>
                      <MetricBar value={c.switchScore} max={60} tone="pass" />
                    </span>
                  ) : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--status-pass)]">
                  {c.deltaPhoto !== null ? `${c.deltaPhoto >= 0 ? "+" : ""}${c.deltaPhoto.toFixed(1)}` : "—"}
                </td>
                <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                  {c.plddt !== null ? c.plddt.toFixed(1) : "—"}
                </td>
                <td className="py-3 pr-6 pl-3 text-right">
                  <StatusPill label={dest.label} tone={dest.tone} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  if (stage.id === "boltz2" || stage.id === "maturation") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-2.5 pl-5 font-medium xl:pl-6">Candidat ({candidates.length})</th>
            <th className="px-2.5 py-3 font-medium">P(bind)</th>
            <th className="px-2.5 py-3 font-medium">Kd (µM)</th>
            <th className="px-2.5 py-3 font-medium">{stage.id === "maturation" ? "Switch" : "ΔG (kcal/mol)"}</th>
            <th className="px-2.5 py-3 font-medium">LigΔ</th>
            <th className="px-2.5 py-3 font-medium">{stage.id === "maturation" ? "Photo" : "Consensus"}</th>
            <th className="py-3 pr-5 pl-2.5 text-right font-medium xl:pr-6">Statut</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            return (
              <tr
                key={c.variantName}
                onClick={onOpenCandidate ? () => onOpenCandidate(c.variantName) : undefined}
                title={onOpenCandidate ? "Ouvrir en 3D dans l’Explorateur" : undefined}
                className={cn(
                  "group transition-colors hover:bg-[var(--bg-hover)]/45",
                  onOpenCandidate && "cursor-pointer",
                )}
              >
                <td className="py-3 pr-2.5 pl-5 xl:pl-6">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-num whitespace-nowrap font-medium text-[var(--text-primary)]">{c.variantName}</span>
                    {onOpenCandidate && (
                      <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--accent)] opacity-0 transition-opacity group-hover:opacity-100" />
                    )}
                  </div>
                  {c.failReason && dest.tone === "fail" && (
                    <div className="mt-0.5 max-w-[270px] line-clamp-2 whitespace-normal text-[11px] leading-snug text-[var(--status-fail)]/85" title={c.failReason}>
                      {c.failReason}
                    </div>
                  )}
                </td>
                <td className="font-mono-num whitespace-nowrap px-2.5 py-3">
                  {c.bindProb !== null ? (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                      <span>{c.bindProb.toFixed(2)}</span>
                      <span className="hidden xl:inline-flex">
                        <MetricBar value={c.bindProb} max={1} tone={c.bindProb >= 0.45 ? "pass" : "accent"} />
                      </span>
                    </span>
                  ) : "—"}
                </td>
                <td className="font-mono-num whitespace-nowrap px-2.5 py-3 text-[var(--text-primary)]">
                  {c.kdUm !== null ? c.kdUm.toFixed(2) : "—"}
                </td>
                <td className="font-mono-num whitespace-nowrap px-2.5 py-3 text-[var(--text-secondary)]">
                  {stage.id === "maturation" ? (
                    <span className="inline-flex flex-col leading-snug">
                      <span className="font-medium text-[var(--text-primary)]">
                        {c.switchScore !== null ? c.switchScore.toFixed(1) : "—"}
                      </span>
                      {(c.deltaPhoto !== null || c.deltaBurial !== null) && (
                        <span className="whitespace-nowrap text-[11px] text-[var(--text-muted)]">
                          {c.deltaPhoto !== null ? `ΔPh ${c.deltaPhoto >= 0 ? "+" : ""}${c.deltaPhoto.toFixed(1)}` : ""}
                          {c.deltaPhoto !== null && c.deltaBurial !== null ? " · " : ""}
                          {c.deltaBurial !== null ? `ΔBur ${c.deltaBurial >= 0 ? "+" : ""}${c.deltaBurial.toFixed(1)}%` : ""}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="inline-flex flex-col leading-snug">
                      <span className="font-medium text-[var(--text-primary)]">{c.deltaG !== null ? c.deltaG.toFixed(2) : "—"}</span>
                      {c.deltaDeltaG !== null && (
                        <span
                          className={cn(
                            "whitespace-nowrap text-[11px]",
                            c.deltaDeltaG < -0.3
                              ? "text-[var(--status-pass)]"
                              : c.deltaDeltaG > 0.3
                                ? "text-[var(--status-fail)]"
                                : "text-[var(--text-muted)]",
                          )}
                        >
                          ΔΔG {c.deltaDeltaG > 0 ? "+" : ""}
                          {c.deltaDeltaG.toFixed(2)}
                          {c.kdRatioApoHolo !== null ? ` (${c.kdRatioApoHolo.toFixed(1)}×)` : ""}
                        </span>
                      )}
                    </span>
                  )}
                </td>
                <td className="font-mono-num whitespace-nowrap px-2.5 py-3 text-[var(--text-primary)]">
                  {c.ligShift !== null ? `${c.ligShift.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num whitespace-nowrap px-2.5 py-3 text-[var(--text-secondary)]">
                  {stage.id === "maturation"
                    ? c.photo !== null ? c.photo.toFixed(1) : "—"
                    : c.consensus !== null ? c.consensus.toFixed(1) : "—"}
                </td>
                <td className="py-3 pr-5 pl-2.5 text-right xl:pr-6">
                  <StatusPill label={dest.label} tone={dest.tone} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  if (stage.id === "md_reporting") {
    return (
      <table className={TABLE_CLS}>
        <thead className={THEAD_CLS}>
          <tr>
            <th className="py-3 pr-3 pl-6 font-medium">Finaliste MD ({candidates.length})</th>
            <th className="px-3 py-3 font-medium">MD Holo</th>
            <th className="px-3 py-3 font-medium">MD Apo</th>
            <th className="px-3 py-3 font-medium">ΔRétention</th>
            <th className="px-3 py-3 font-medium">MD Score</th>
            <th className="py-3 pr-6 pl-3 text-right font-medium">Verdict</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            const deltaRet =
              c.mdHoloLig !== null && c.mdApoLig !== null ? c.mdApoLig - c.mdHoloLig : null;
            return (
              <tr
                key={c.variantName}
                onClick={onOpenCandidate ? () => onOpenCandidate(c.variantName) : undefined}
                title={onOpenCandidate ? "Ouvrir en 3D dans l’Explorateur" : undefined}
                className={cn(
                  "group transition-colors hover:bg-[var(--bg-hover)]/45",
                  onOpenCandidate && "cursor-pointer",
                )}
              >
                <td className="py-3 pr-3 pl-6">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-num font-medium text-[var(--text-primary)]">{c.variantName}</span>
                    {onOpenCandidate && (
                      <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--accent)] opacity-0 transition-opacity group-hover:opacity-100" />
                    )}
                  </div>
                  {c.failReason && (
                    <div className="mt-0.5 max-w-[280px] line-clamp-2 whitespace-normal text-[11px] leading-snug text-[var(--status-fail)]/85" title={c.failReason}>
                      {c.failReason}
                    </div>
                  )}
                </td>
                <td className="font-mono-num whitespace-nowrap px-3 py-3 font-medium text-[var(--text-primary)]">
                  {c.mdHoloLig !== null ? `${c.mdHoloLig.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num whitespace-nowrap px-3 py-3 text-[var(--text-secondary)]">
                  {c.mdApoLig !== null ? `${c.mdApoLig.toFixed(2)} Å` : "—"}
                </td>
                <td
                  className={cn(
                    "font-mono-num whitespace-nowrap px-3 py-3 font-medium",
                    deltaRet !== null && deltaRet > 0 ? "text-[var(--status-pass)]" : "text-[var(--text-secondary)]",
                  )}
                >
                  {deltaRet !== null ? `${deltaRet >= 0 ? "+" : ""}${deltaRet.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num whitespace-nowrap px-3 py-3">
                  {c.mdScore !== null ? (
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <span>{c.mdScore.toFixed(1)}</span>
                      <MetricBar value={c.mdScore} max={100} tone={c.mdScore >= 50 ? "pass" : "warn"} />
                    </span>
                  ) : "—"}
                </td>
                <td className="py-3 pr-6 pl-3 text-right">
                  <StatusPill
                    label={dest.label}
                    tone={dest.tone}
                    icon={
                      dest.tone === "pass" ? (
                        <Sparkles className="h-3 w-3 shrink-0" />
                      ) : dest.tone === "fail" ? (
                        <XCircle className="h-3 w-3 shrink-0" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                      )
                    }
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  // Chai-1 HQ & Auto-Refine
  return (
    <table className={TABLE_CLS}>
      <thead className={THEAD_CLS}>
        <tr>
          <th className="py-3 pr-3 pl-6 font-medium">Candidat ({candidates.length})</th>
          <th className="px-3 py-3 font-medium">pLDDT</th>
          <th className="px-3 py-3 font-medium">ipTM</th>
          <th className="px-3 py-3 font-medium">mRMSD</th>
          <th className="px-3 py-3 font-medium">Photo</th>
          <th className="px-3 py-3 font-medium">Met-Lig</th>
          <th className="py-3 pr-6 pl-3 text-right font-medium">Qualification</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--border)]/50">
        {candidates.map((c) => {
          const dest = candidateStageDestination(c, stage);
          return (
            <tr
                key={c.variantName}
                onClick={onOpenCandidate ? () => onOpenCandidate(c.variantName) : undefined}
                title={onOpenCandidate ? "Ouvrir en 3D dans l’Explorateur" : undefined}
                className={cn(
                  "transition-colors hover:bg-[var(--bg-hover)]/45",
                  onOpenCandidate && "cursor-pointer",
                )}
              >
              <td className="py-3 pr-3 pl-6">
                <div className="font-mono-num font-medium text-[var(--text-primary)]">{c.variantName}</div>
                {c.failReason && dest.tone === "fail" && (
                  <div className="mt-0.5 max-w-[260px] truncate text-[11.5px] text-[var(--status-fail)]/85" title={c.failReason}>
                    {c.failReason}
                  </div>
                )}
              </td>
              <td className="font-mono-num px-3 py-3">
                {c.plddt !== null ? (
                  <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: plddtColor(c.plddt) }} />
                    {c.plddt.toFixed(1)}
                  </span>
                ) : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-primary)]">
                {c.iptm !== null ? c.iptm.toFixed(3) : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                {c.mrmsd !== null ? `${c.mrmsd.toFixed(2)} Å` : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                {c.photo !== null ? c.photo.toFixed(1) : "—"}
              </td>
              <td className="font-mono-num px-3 py-3 text-[var(--text-secondary)]">
                {c.metLigDist !== null ? `${c.metLigDist.toFixed(1)} Å` : "—"}
              </td>
              <td className="py-3 pr-6 pl-3 text-right">
                <StatusPill label={dest.label} tone={dest.tone} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
