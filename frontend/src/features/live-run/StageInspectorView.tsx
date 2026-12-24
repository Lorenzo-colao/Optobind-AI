import { motion } from "framer-motion";
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, Loader2, Sparkles, Terminal, XCircle } from "lucide-react";
import type { StageId } from "@/schemas/pipelineConfig";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { cn } from "@/ui/design-system";
import type {
  LiveCandidateRecord,
  LiveStageSummary,
  StageBreakdownSegment,
} from "./parseLiveRunTelemetry";

interface StageInspectorViewProps {
  stage: LiveStageSummary;
  allCandidates: LiveCandidateRecord[];
  showAllCandidates: boolean;
  isRunning: boolean;
  onSelectStage: (stageId: StageId) => void;
  onOpenLogs: () => void;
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
  pass: "bg-[var(--status-pass-soft)] text-[var(--status-pass)]",
  accent: "bg-[var(--accent-soft)] text-[var(--accent)]",
  warn: "bg-[var(--status-warn-soft)] text-[var(--status-warn)]",
  fail: "bg-[var(--status-fail-soft)] text-[var(--status-fail)]",
  muted: "bg-[var(--bg-track)] text-[var(--text-muted)]",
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
      return { label: "Rétrogradé FAIL", tone: "fail" };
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
      label: cand.failReason ? `Écarté · ${cand.failReason}` : "Écarté (FAIL)",
      tone: "fail",
    };
  }

  if (verdict === "PASS") {
    if (stage.nextStageLabel) {
      const prefix = stage.id === "chai_hq" || stage.id === "boltz2" ? "Qualifié d'office" : "Qualifié";
      return { label: `${prefix} → ${stage.nextStageLabel}`, tone: "pass" };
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
    <span className="inline-block h-1.5 w-14 overflow-hidden rounded-full bg-[var(--bg-hover)] align-middle">
      <span className={cn("block h-full rounded-full", TONE_BAR_BG[tone])} style={{ width: `${pct}%` }} />
    </span>
  );
}

export function StageInspectorView({
  stage,
  allCandidates,
  showAllCandidates,
  isRunning,
  onSelectStage,
  onOpenLogs,
}: StageInspectorViewProps) {
  // Global cross-stage merged table
  if (showAllCandidates) {
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
            <tr>
              <th className="py-2.5 pr-3 pl-5">Candidat ({allCandidates.length})</th>
              <th className="px-3 py-2.5">pLDDT</th>
              <th className="px-3 py-2.5">mRMSD</th>
              <th className="px-3 py-2.5">Photo</th>
              <th className="px-3 py-2.5">Switch</th>
              <th className="px-3 py-2.5">Boltz-2</th>
              <th className="px-3 py-2.5">MD Lig</th>
              <th className="py-2.5 pr-5 pl-3 text-right">Statut</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]/50">
            {allCandidates.map((cand) => (
              <tr key={cand.variantName} className="transition-colors hover:bg-[var(--bg-hover)]/50">
                <td className="py-2.5 pr-3 pl-5">
                  <div className="font-mono-num font-medium text-[var(--text-primary)]">{cand.variantName}</div>
                  {cand.failReason && (
                    <div className="mt-0.5 truncate text-[10.5px] text-[var(--status-fail)]">{cand.failReason}</div>
                  )}
                </td>
                <td className="font-mono-num px-3 py-2.5">
                  {cand.plddt !== null ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: plddtColor(cand.plddt) }} />
                      {cand.plddt.toFixed(1)}
                    </span>
                  ) : (
                    <span className="text-[var(--text-muted)]">—</span>
                  )}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {cand.mrmsd !== null ? `${cand.mrmsd.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                  {cand.photo !== null ? cand.photo.toFixed(1) : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {cand.switchScore !== null ? cand.switchScore.toFixed(1) : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {cand.bindProb !== null ? (
                    <span>
                      {cand.bindProb.toFixed(2)}
                      {cand.kdUm !== null && (
                        <span className="ml-1 text-[11px] text-[var(--text-muted)]">({cand.kdUm.toFixed(2)} µM)</span>
                      )}
                    </span>
                  ) : (
                    <span className="text-[var(--text-muted)]">—</span>
                  )}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {cand.mdHoloLig !== null ? `${cand.mdHoloLig.toFixed(2)} Å` : "—"}
                </td>
                <td className="py-2.5 pr-5 pl-3 text-right">
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold",
                      cand.status === "PASS"
                        ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                        : cand.status === "FAIL"
                          ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)]"
                          : "bg-[var(--accent-soft)] text-[var(--accent)]",
                    )}
                  >
                    {cand.status === "PASS" ? "PASS" : cand.status === "FAIL" ? "FAIL" : "En cours"}
                  </span>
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

  const gateInfo = STAGE_GATE_INFO[stage.id];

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
        <div className="shrink-0 space-y-2.5 border-b border-[var(--border)]/70 px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              {stage.inputCount !== null && (
                <>
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-display-num text-[19px] font-bold text-[var(--text-secondary)]">
                      {stage.inputCount}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">en entrée</span>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]/60" />
                </>
              )}

              {stage.producedCount !== null && (
                <>
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-display-num text-[19px] font-bold text-[var(--text-primary)]">
                      {stage.producedCount}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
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
                  <span className="font-display-num text-[19px] font-bold text-[var(--status-pass)]">
                    {stage.passedCount}
                  </span>
                  <span className="text-[11px] font-medium text-[var(--status-pass)]">
                    {stage.id === "prefilter" || stage.id === "chai_express"
                      ? "promus"
                      : stage.id === "boltzgen"
                        ? "retenus"
                        : stage.id === "md_reporting"
                          ? "finalistes PASS"
                          : "qualifiés"}
                  </span>
                  {stage.passRatePct !== null && (
                    <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                      ({stage.passRatePct}%)
                    </span>
                  )}
                </div>
              )}

              {stage.eliminatedCount !== null && stage.eliminatedCount > 0 && (
                <span className="font-mono-num ml-1 rounded-full bg-[var(--bg-track)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                  {stage.eliminatedCount} écarté{stage.eliminatedCount > 1 ? "s" : ""}
                </span>
              )}
            </div>

            {stage.nextStageId && stage.nextStageLabel && (
              <button
                type="button"
                onClick={() => onSelectStage(stage.nextStageId!)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-control)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-btn-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
              >
                <span className="text-[var(--text-muted)]">Suite :</span>
                <span className="text-[var(--text-primary)]">{stage.nextStageLabel}</span>
                <ArrowRight className="h-3 w-3 text-[var(--accent)]" />
              </button>
            )}
          </div>

          {stage.breakdown.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex h-[7px] w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                {stage.breakdown.map((seg) => (
                  <div
                    key={seg.label}
                    style={{ width: `${seg.pct}%` }}
                    title={`${seg.label} : ${seg.count} (${seg.pct}%)`}
                    className={cn("h-full transition-[width] duration-300", TONE_BAR_BG[seg.tone])}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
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

      {/* Stage Body: Always a REAL Structured Scientific Table — ZERO raw log dump! */}
      {hasStructuredTable ? (
        <div key={`table-${stage.id}`} className="min-h-0 flex-1 overflow-auto">
          <StageStructuredTable stage={stage} />
        </div>
      ) : (
        <div key={`empty-${stage.id}`} className="flex min-h-0 flex-1 flex-col justify-center px-6 py-6">
          <div className="mx-auto w-full max-w-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--text-primary)]">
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
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>Console ({stage.logIndices.length})</span>
                </button>
              )}
            </div>

            {stage.skipReason && (
              <div className="rounded-[10px] border border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)] px-4 py-3 text-[12px] leading-relaxed text-[var(--status-warn)]">
                {stage.skipReason}
              </div>
            )}

            <div className="divide-y divide-[var(--border)]/60 rounded-[12px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/35">
              <div className="flex items-start justify-between gap-4 px-4 py-3 text-[12px]">
                <span className="shrink-0 font-medium text-[var(--text-muted)]">Entrée</span>
                <span className="text-right text-[var(--text-primary)]">{gateInfo.input}</span>
              </div>
              <div className="flex items-start justify-between gap-4 px-4 py-3 text-[12px]">
                <span className="shrink-0 font-medium text-[var(--text-muted)]">Critères de sélection</span>
                <span className="text-right text-[var(--text-secondary)]">{gateInfo.criteria}</span>
              </div>
              <div className="flex items-start justify-between gap-4 px-4 py-3 text-[12px]">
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

/** Clean, multi-column scientific table tailored to EVERY single pipeline stage */
function StageStructuredTable({ stage }: { stage: LiveStageSummary }) {
  // 1. BoltzGen / RFdiffusion — Real multi-column scaffold table
  if (stage.id === "boltzgen") {
    return (
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Squelette ({stage.artifacts.length})</th>
            <th className="px-3 py-2.5">Longueur</th>
            <th className="px-3 py-2.5">Atomes HETATM</th>
            <th className="px-3 py-2.5">Enfouissement (Burial)</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Qualification</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.artifacts.map((art, i) => (
            <tr key={`${art.name}-${i}`} className="transition-colors hover:bg-[var(--bg-hover)]/50">
              <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">
                {art.name}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                {art.lengthAa != null ? `${art.lengthAa} AA` : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                {art.hetatmCount != null ? `${art.hetatmCount} at.` : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5">
                {art.burialPct != null ? (
                  <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                    <span className="w-9">{art.burialPct.toFixed(0)}%</span>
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
              <td className="py-2.5 pr-5 pl-3 text-right">
                <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[art.tone])}>
                  {stage.nextStageLabel ? `Qualifié → ${stage.nextStageLabel}` : art.badge}
                </span>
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
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Squelette source ({stage.artifacts.length})</th>
            <th className="px-3 py-2.5">Longueur</th>
            <th className="px-3 py-2.5">Séquences</th>
            <th className="px-3 py-2.5">Température</th>
            <th className="px-3 py-2.5">Biais de poche</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Suite</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.artifacts.map((art, i) => (
            <tr key={`${art.name}-${i}`} className="transition-colors hover:bg-[var(--bg-hover)]/50">
              <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">
                {art.name}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                {art.lengthAa != null ? `${art.lengthAa} AA` : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 font-semibold text-[var(--text-primary)]">
                {art.seqCount != null ? `${art.seqCount} séq.` : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                {art.temperature != null ? `T = ${art.temperature.toFixed(2)}` : "—"}
              </td>
              <td className="px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">
                {art.biasLabel ?? "Ligand + métal verrouillé"}
              </td>
              <td className="py-2.5 pr-5 pl-3 text-right">
                <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[art.tone])}>
                  {art.badge}
                </span>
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
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Critère de criblage CPU</th>
            <th className="px-3 py-2.5">Séquences</th>
            <th className="px-3 py-2.5">Part du lot</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Décision</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.breakdown.map((seg) => (
            <tr key={seg.label} className="transition-colors hover:bg-[var(--bg-hover)]/50">
              <td className="py-2.5 pr-3 pl-5">
                <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                  <span className={cn("h-2 w-2 rounded-full", TONE_DOT_BG[seg.tone])} />
                  {seg.label}
                </span>
              </td>
              <td className="font-mono-num px-3 py-2.5 font-semibold text-[var(--text-primary)]">
                {seg.count} séq.
              </td>
              <td className="font-mono-num px-3 py-2.5">
                <span className="inline-flex items-center gap-2.5 text-[var(--text-secondary)]">
                  <span className="w-9">{seg.pct}%</span>
                  <MetricBar value={seg.pct} max={100} tone={seg.tone} />
                </span>
              </td>
              <td className="py-2.5 pr-5 pl-3 text-right">
                <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[seg.tone])}>
                  {seg.tone === "pass"
                    ? `Qualifiées → ${stage.nextStageLabel ?? "3D"}`
                    : seg.tone === "accent"
                      ? "En réserve"
                      : "Écartées CPU"}
                </span>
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
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Candidat Express ({stage.artifacts.length})</th>
            <th className="px-3 py-2.5">pLDDT Express</th>
            <th className="px-3 py-2.5">Seuil Express</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Décision</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {stage.artifacts.map((art, i) => (
            <tr key={`${art.name}-${i}`} className="transition-colors hover:bg-[var(--bg-hover)]/50">
              <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">
                {art.name}
              </td>
              <td className="font-mono-num px-3 py-2.5">
                {art.plddt != null ? (
                  <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: plddtColor(art.plddt) }} />
                    <span className="w-9">{art.plddt.toFixed(1)}</span>
                    <MetricBar value={art.plddt} max={100} tone={art.plddt >= 75 ? "pass" : "muted"} />
                  </span>
                ) : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-muted)]">≥ 75.0</td>
              <td className="py-2.5 pr-5 pl-3 text-right">
                <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[art.tone])}>
                  {art.badge}
                </span>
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
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Candidat ({candidates.length})</th>
            <th className="px-3 py-2.5">Switch / 100</th>
            <th className="px-3 py-2.5">ΔBurial</th>
            <th className="px-3 py-2.5">ΔipTM (ON/OFF)</th>
            <th className="px-3 py-2.5">ΔPhoto</th>
            <th className="px-3 py-2.5">Pocket ΔRMSD</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Qualification</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            return (
              <tr key={c.variantName} className="hover:bg-[var(--bg-hover)]/50">
                <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">{c.variantName}</td>
                <td className="font-mono-num px-3 py-2.5">
                  {c.switchScore !== null ? (
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <span>{c.switchScore.toFixed(1)}</span>
                      <MetricBar value={c.switchScore} max={60} tone={c.switchScore >= 25 ? "pass" : "accent"} />
                    </span>
                  ) : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--status-pass)]">
                  {c.deltaBurial !== null ? `${c.deltaBurial >= 0 ? "+" : ""}${c.deltaBurial.toFixed(1)}%` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {c.deltaIptm !== null ? `${c.deltaIptm >= 0 ? "+" : ""}${c.deltaIptm.toFixed(2)}` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {c.deltaPhoto !== null ? `${c.deltaPhoto >= 0 ? "+" : ""}${c.deltaPhoto.toFixed(1)}` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                  {c.pocketDeltaRmsd !== null ? `${c.pocketDeltaRmsd.toFixed(2)} Å` : "—"}
                </td>
                <td className="py-2.5 pr-5 pl-3 text-right">
                  <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[dest.tone])}>
                    {dest.label}
                  </span>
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
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Variant Switch ({candidates.length})</th>
            <th className="px-3 py-2.5">Switch / 100</th>
            <th className="px-3 py-2.5">ΔPhoto</th>
            <th className="px-3 py-2.5">pLDDT</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Qualification</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            return (
              <tr key={c.variantName} className="hover:bg-[var(--bg-hover)]/50">
                <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">{c.variantName}</td>
                <td className="font-mono-num px-3 py-2.5">
                  {c.switchScore !== null ? (
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <span>{c.switchScore.toFixed(1)}</span>
                      <MetricBar value={c.switchScore} max={60} tone="pass" />
                    </span>
                  ) : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--status-pass)]">
                  {c.deltaPhoto !== null ? `${c.deltaPhoto >= 0 ? "+" : ""}${c.deltaPhoto.toFixed(1)}` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {c.plddt !== null ? c.plddt.toFixed(1) : "—"}
                </td>
                <td className="py-2.5 pr-5 pl-3 text-right">
                  <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[dest.tone])}>
                    {dest.label}
                  </span>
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
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Candidat ({candidates.length})</th>
            <th className="px-3 py-2.5">P(bind)</th>
            <th className="px-3 py-2.5">
              Kd (<span className="normal-case">µM</span>)
            </th>
            <th className="px-3 py-2.5">{stage.id === "maturation" ? "Switch" : "ΔG (kcal/mol)"}</th>
            <th className="px-3 py-2.5">LigΔ</th>
            <th className="px-3 py-2.5">{stage.id === "maturation" ? "Photo" : "Consensus"}</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Qualification</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            return (
              <tr key={c.variantName} className="hover:bg-[var(--bg-hover)]/50">
                <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">{c.variantName}</td>
                <td className="font-mono-num px-3 py-2.5">
                  {c.bindProb !== null ? (
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <span>{c.bindProb.toFixed(2)}</span>
                      <MetricBar value={c.bindProb} max={1} tone={c.bindProb >= 0.45 ? "pass" : "accent"} />
                    </span>
                  ) : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {c.kdUm !== null ? `${c.kdUm.toFixed(2)} µM` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                  {stage.id === "maturation" ? (
                    c.switchScore !== null ? c.switchScore.toFixed(1) : "—"
                  ) : (
                    <span className="inline-flex flex-col">
                      <span>{c.deltaG !== null ? c.deltaG.toFixed(2) : "—"}</span>
                      {c.deltaDeltaG !== null && (
                        <span
                          className={cn(
                            "text-[10px]",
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
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                  {c.ligShift !== null ? `${c.ligShift.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                  {stage.id === "maturation"
                    ? c.photo !== null ? c.photo.toFixed(1) : "—"
                    : c.consensus !== null ? c.consensus.toFixed(1) : "—"}
                </td>
                <td className="py-2.5 pr-5 pl-3 text-right">
                  <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[dest.tone])}>
                    {dest.label}
                  </span>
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
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
          <tr>
            <th className="py-2.5 pr-3 pl-5">Finaliste MD ({candidates.length})</th>
            <th className="px-3 py-2.5">MD Holo Lig</th>
            <th className="px-3 py-2.5">MD Apo Lig</th>
            <th className="px-3 py-2.5">ΔRétention (Apo − Holo)</th>
            <th className="px-3 py-2.5">MD Score</th>
            <th className="py-2.5 pr-5 pl-3 text-right">Verdict final</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]/50">
          {candidates.map((c) => {
            const dest = candidateStageDestination(c, stage);
            const deltaRet =
              c.mdHoloLig !== null && c.mdApoLig !== null ? c.mdApoLig - c.mdHoloLig : null;
            return (
              <tr key={c.variantName} className="hover:bg-[var(--bg-hover)]/50">
                <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">
                  {c.variantName}
                  {c.failReason && (
                    <div className="mt-0.5 truncate text-[10.5px] text-[var(--status-fail)]">{c.failReason}</div>
                  )}
                </td>
                <td className="font-mono-num px-3 py-2.5 font-medium text-[var(--text-primary)]">
                  {c.mdHoloLig !== null ? `${c.mdHoloLig.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                  {c.mdApoLig !== null ? `${c.mdApoLig.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5 font-medium text-[var(--status-pass)]">
                  {deltaRet !== null ? `${deltaRet >= 0 ? "+" : ""}${deltaRet.toFixed(2)} Å` : "—"}
                </td>
                <td className="font-mono-num px-3 py-2.5">
                  {c.mdScore !== null ? (
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                      <span>{c.mdScore.toFixed(1)}</span>
                      <MetricBar value={c.mdScore} max={100} tone="pass" />
                    </span>
                  ) : "—"}
                </td>
                <td className="py-2.5 pr-5 pl-3 text-right">
                  <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[dest.tone])}>
                    {dest.tone === "pass" ? (
                      <Sparkles className="h-3 w-3" />
                    ) : dest.tone === "fail" ? (
                      <XCircle className="h-3 w-3" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    {dest.label}
                  </span>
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
    <table className="w-full border-collapse text-left text-[12.5px]">
      <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-surface)] text-[10.5px] font-semibold tracking-[0.03em] text-[var(--text-muted)] uppercase">
        <tr>
          <th className="py-2.5 pr-3 pl-5">Candidat ({candidates.length})</th>
          <th className="px-3 py-2.5">pLDDT</th>
          <th className="px-3 py-2.5">ipTM</th>
          <th className="px-3 py-2.5">mRMSD</th>
          <th className="px-3 py-2.5">Photo</th>
          <th className="px-3 py-2.5">Met-Lig</th>
          <th className="py-2.5 pr-5 pl-3 text-right">Qualification</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--border)]/50">
        {candidates.map((c) => {
          const dest = candidateStageDestination(c, stage);
          return (
            <tr key={c.variantName} className="hover:bg-[var(--bg-hover)]/50">
              <td className="font-mono-num py-2.5 pr-3 pl-5 font-medium text-[var(--text-primary)]">{c.variantName}</td>
              <td className="font-mono-num px-3 py-2.5">
                {c.plddt !== null ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: plddtColor(c.plddt) }} />
                    {c.plddt.toFixed(1)}
                  </span>
                ) : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                {c.iptm !== null ? c.iptm.toFixed(3) : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-primary)]">
                {c.mrmsd !== null ? `${c.mrmsd.toFixed(2)} Å` : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                {c.photo !== null ? c.photo.toFixed(1) : "—"}
              </td>
              <td className="font-mono-num px-3 py-2.5 text-[var(--text-secondary)]">
                {c.metLigDist !== null ? `${c.metLigDist.toFixed(1)} Å` : "—"}
              </td>
              <td className="py-2.5 pr-5 pl-3 text-right">
                <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", TONE_PILL_CLS[dest.tone])}>
                  {dest.label}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
