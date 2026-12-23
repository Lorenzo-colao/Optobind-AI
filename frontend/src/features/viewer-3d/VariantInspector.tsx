import * as React from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Activity,
  AlertCircle,
  Box,
  Check,
  Copy,
  Dna,
  Download,
  GitCompareArrows,
  Loader2,
  SlidersHorizontal,
} from "lucide-react";
import { api } from "@/api/client";
import type { DnaOptimizeResult, StructureKind, VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Badge, Button, Switch, cn } from "@/ui/design-system";
import { MolstarViewport } from "./MolstarViewport";
import { SequenceRibbon } from "./SequenceRibbon";
import { PlddtChart } from "./PlddtChart";
import { PaeHeatmap } from "./PaeHeatmap";
import { fmtMetric, parseMetricNum } from "./molstarLoader";

export interface VariantInspectorProps {
  runId: string;
  variant: VariantRow | null;
  className?: string;
}

type InspectorTab = "structure" | "pae" | "biophysics" | "dna";

const STRUCTURE_LABELS: Array<{ kind: StructureKind; label: string }> = [
  { kind: "predicted", label: "Chai-1 Holo" },
  { kind: "boltz2", label: "Boltz-2" },
  { kind: "apo", label: "Apo" },
  { kind: "md_holo", label: "MD Holo" },
  { kind: "md_apo", label: "MD Apo" },
  { kind: "scaffold", label: "Scaffold" },
];

const INSPECTOR_TABS: Array<{ id: InspectorTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "structure", label: "3D & Séq", icon: Box },
  { id: "pae", label: "PAE & pLDDT", icon: Activity },
  { id: "biophysics", label: "Biophysique", icon: SlidersHorizontal },
  { id: "dna", label: "ADN", icon: Dna },
];

interface ThresholdGaugeProps {
  label: string;
  value: number | null;
  unit?: string;
  min: number;
  max: number;
  threshold: number;
  mode: "gte" | "lte";
  digits?: number;
}

function ThresholdGauge({
  label,
  value,
  unit = "",
  min,
  max,
  threshold,
  mode,
  digits = 1,
}: ThresholdGaugeProps) {
  const pct =
    value !== null
      ? Math.max(0, Math.min(100, ((value - min) / Math.max(0.0001, max - min)) * 100))
      : 0;
  const threshPct = Math.max(
    0,
    Math.min(100, ((threshold - min) / Math.max(0.0001, max - min)) * 100),
  );
  const ok =
    value !== null ? (mode === "gte" ? value >= threshold : value <= threshold) : null;

  return (
    <div className="space-y-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-medium text-[var(--text-secondary)] truncate">
          {label}
        </span>
        <span
          className={cn(
            "text-[12px] font-semibold font-mono-num",
            ok === true
              ? "text-[var(--status-pass)]"
              : ok === false
                ? "text-[var(--status-fail)]"
                : "text-[var(--text-muted)]",
          )}
        >
          {value !== null ? `${value.toFixed(digits)}${unit}` : "—"}
        </span>
      </div>

      <div className="relative h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-visible">
        {value !== null && (
          <div
            className="h-full rounded-full transition-all duration-200"
            style={{
              width: `${pct}%`,
              backgroundColor: ok ? "var(--status-pass)" : "var(--status-fail)",
            }}
          />
        )}
        <div
          className="absolute -top-[2px] h-[10px] w-[1.5px] bg-[var(--text-primary)]/75"
          style={{ left: `${threshPct}%` }}
          title={`Seuil : ${mode === "gte" ? "≥" : "≤"} ${threshold}${unit}`}
        />
      </div>

      <div className="flex items-center justify-between text-[10px] font-mono-num text-[var(--text-muted)]">
        <span>
          {min}
          {unit}
        </span>
        <span>
          Seuil {mode === "gte" ? "≥" : "≤"} {threshold}
          {unit}
        </span>
        <span>
          {max}
          {unit}
        </span>
      </div>
    </div>
  );
}

export function VariantInspector({ runId, variant, className }: VariantInspectorProps) {
  const highlightedResidue = useStudioStore((s) => s.highlightedResidue);
  const setHighlightedResidue = useStudioStore((s) => s.setHighlightedResidue);
  const selectedStructureKind = useStudioStore((s) => s.selectedStructureKind);
  const setSelectedStructureKind = useStudioStore((s) => s.setSelectedStructureKind);
  const compareSelection = useStudioStore((s) => s.compareSelection);
  const toggleCompareVariant = useStudioStore((s) => s.toggleCompareVariant);

  const [tab, setTab] = React.useState<InspectorTab>("structure");
  const [colorMode, setColorMode] = React.useState<"plddt" | "chain" | "spectrum" | "illustrative">("plddt");
  const [reprMode, setReprMode] = React.useState<"cartoon" | "sticks">("cartoon");
  const [copiedSeq, setCopiedSeq] = React.useState(false);

  // DNA Synthesis state
  const [dnaHost, setDnaHost] = React.useState<"ecoli" | "hek293">("ecoli");
  const [addHisTev, setAddHisTev] = React.useState(true);
  const [dnaResult, setDnaResult] = React.useState<DnaOptimizeResult | null>(null);
  const [copiedDna, setCopiedDna] = React.useState(false);

  const variantName = variant?.variant_name ?? "";

  // Reset DNA result when switching variant
  React.useEffect(() => {
    setDnaResult(null);
  }, [variantName, runId]);

  const diagnosticsQuery = useQuery({
    queryKey: ["diagnostics", runId, variantName],
    queryFn: () => api.getDiagnostics(runId, variantName),
    enabled: Boolean(runId && variantName),
    staleTime: 60_000,
  });

  const availableKinds: StructureKind[] = React.useMemo(() => {
    const fromDiag = diagnosticsQuery.data?.available_structures;
    if (fromDiag && fromDiag.length > 0) return fromDiag;
    if (variant?.has_predicted_pdb) return ["predicted", "scaffold"];
    return ["scaffold"];
  }, [diagnosticsQuery.data?.available_structures, variant?.has_predicted_pdb]);

  const activeKind: StructureKind = availableKinds.includes(selectedStructureKind)
    ? selectedStructureKind
    : availableKinds.includes("predicted")
      ? "predicted"
      : availableKinds[0];

  const structureQuery = useQuery({
    queryKey: ["structure", runId, variantName, activeKind],
    queryFn: () => api.getStructure(runId, variantName, activeKind),
    enabled: Boolean(runId && variantName && tab === "structure"),
    staleTime: 120_000,
  });

  const dnaMutation = useMutation({
    mutationFn: () =>
      api.optimizeDna(
        diagnosticsQuery.data?.sequence || variant?.sequence || "",
        dnaHost,
        addHisTev,
        variantName,
      ),
    onSuccess: (res) => setDnaResult(res),
  });

  const handleCopySequence = async () => {
    const seq = diagnosticsQuery.data?.sequence || variant?.sequence || "";
    if (!seq) return;
    try {
      await navigator.clipboard.writeText(seq);
      setCopiedSeq(true);
      window.setTimeout(() => setCopiedSeq(false), 1600);
    } catch {
      /* ignore */
    }
  };

  const handleCopyDna = async () => {
    if (!dnaResult?.fasta) return;
    try {
      await navigator.clipboard.writeText(dnaResult.fasta);
      setCopiedDna(true);
      window.setTimeout(() => setCopiedDna(false), 1600);
    } catch {
      /* ignore */
    }
  };

  const handleDownloadFasta = () => {
    if (!dnaResult?.fasta) return;
    const blob = new Blob([dnaResult.fasta], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${variantName}_${dnaResult.host}.fasta`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (!variant) {
    return (
      <div
        className={cn(
          "flex h-full min-h-[280px] flex-col items-center justify-center gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] px-6 text-center",
          className,
        )}
      >
        <Box className="h-7 w-7 text-[var(--text-muted)]" />
        <p className="text-[13px] font-medium text-[var(--text-primary)]">
          Aucune variante sélectionnée
        </p>
        <p className="text-[12px] text-[var(--text-muted)] max-w-xs">
          Cliquez sur un point du graphique ou une ligne du tableau pour inspecter la structure 3D, les scores PAE/pLDDT et la synthèse ADN.
        </p>
      </div>
    );
  }

  const passedStr = String(variant.passed ?? "").toLowerCase();
  const isPass = passedStr === "true" || passedStr === "1" || passedStr === "pass" || passedStr === "yes";
  const inCompare = compareSelection.includes(variant.variant_name);
  const compareFull = !inCompare && compareSelection.length >= 4;
  const sequence = diagnosticsQuery.data?.sequence || variant.sequence || "";

  const helixPct = parseMetricNum(variant.helix_pct) ?? 0;
  const betaPct = parseMetricNum(variant.beta_pct) ?? 0;
  const coilPct = parseMetricNum(variant.coil_pct) ?? Math.max(0, 100 - helixPct - betaPct);
  const ssTotal = Math.max(1, helixPct + betaPct + coilPct);

  const mdScore =
    diagnosticsQuery.data?.md_metrics?.stability_score ??
    parseMetricNum(variant.md_stability_score);

  const specItems: Array<{ label: string; value: string }> = [
    { label: "Longueur", value: `${variant.sequence_length || sequence.length} AA` },
    { label: "Masse mol.", value: fmtMetric(variant.mw_kda, 1, " kDa") },
    { label: "pI", value: fmtMetric(variant.pi, 2) },
    { label: "Charge pH 7", value: fmtMetric(variant.charge_ph7, 1) },
    { label: "GRAVY", value: fmtMetric(variant.gravy, 2) },
    { label: "Solubilité", value: fmtMetric(variant.solubility_percent, 0, "%") },
    { label: "pTM", value: fmtMetric(variant.ptm, 3) },
    { label: "ipTM", value: fmtMetric(variant.iptm, 3) },
    { label: "PAE inter", value: fmtMetric(variant.pae_inter, 2, " Å") },
    { label: "SASA", value: fmtMetric(variant.sasa, 0, " Å²") },
    { label: "ΔSASA", value: fmtMetric(variant.delta_sasa, 0, " Å²") },
    { label: "SASA hydroph.", value: fmtMetric(variant.hydrophobic_sasa_pct, 1, "%") },
    { label: "H-bonds int.", value: fmtMetric(variant.n_interface_hbonds, 0) },
    { label: "Ponts salins", value: fmtMetric(variant.n_interface_salt_bridges, 0) },
    { label: "Clashes", value: fmtMetric(variant.n_steric_clashes, 0) },
    { label: "Coord. métal", value: fmtMetric(variant.n_metal_coord, 0) },
    { label: "Dist. cible–rep.", value: fmtMetric(variant.target_reporter_dist_a, 1, " Å") },
    { label: "Rama outliers", value: fmtMetric(variant.ramachandran_outliers_pct, 1, "%") },
    { label: "Cys non app.", value: fmtMetric(variant.n_unpaired_cys, 0) },
    { label: "Liabilités", value: fmtMetric(variant.n_liabilities, 0) },
    { label: "BUNS", value: fmtMetric(variant.n_buns, 0) },
    { label: "Boltz-2 ΔG", value: fmtMetric(variant.boltz2_delta_g_kcal, 2, " kcal") },
    { label: "Boltz-2 Kd", value: fmtMetric(variant.boltz2_kd_um, 2, " µM") },
    { label: "Shift ligand", value: fmtMetric(variant.boltz2_ligand_shift_a, 2, " Å") },
  ];

  return (
    <div
      className={cn(
        "flex h-full flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]",
        className,
      )}
    >
      {/* Inspector Header */}
      <div className="shrink-0 border-b border-[var(--border)] px-3.5 py-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] font-mono-num">
              {variant.variant_name}
            </h3>
            <Badge tone={isPass ? "pass" : "fail"} mono>
              {isPass ? "PASS" : "FAIL"}
            </Badge>
            <span className="text-[11px] font-mono-num text-[var(--text-muted)]">
              Score {fmtMetric(variant.composite_score, 1)}
            </span>
          </div>

          <Button
            size="sm"
            variant={inCompare ? "primary" : "secondary"}
            disabled={compareFull}
            onClick={() => toggleCompareVariant(variant.variant_name)}
            title={
              compareFull
                ? "Maximum 4 variantes en comparaison"
                : inCompare
                  ? "Retirer de la comparaison"
                  : "Ajouter à la comparaison"
            }
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            <span>{inCompare ? "Comparée" : "Comparer"}</span>
          </Button>
        </div>

        {/* Fail reasons alert banner */}
        {!isPass && variant.fail_reasons && (
          <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--status-fail)]">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span className="leading-snug">{variant.fail_reasons}</span>
          </div>
        )}

        {/* 4 sub-tabs with Framer Motion layoutId */}
        <div className="flex items-center gap-1 border-t border-[var(--border)] pt-2 -mx-1 px-1 overflow-x-auto">
          {INSPECTOR_TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "relative inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[12px] font-medium transition-colors cursor-pointer",
                  active
                    ? "text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="inspector-subtab-indicator"
                    transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                    className="absolute inset-0 rounded-[var(--radius-sm)] bg-[var(--accent-soft)] border border-[var(--accent)]/30"
                  />
                )}
                <Icon className={cn("relative z-10 h-3.5 w-3.5", active && "text-[var(--accent)]")} />
                <span className="relative z-10">{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Inspector Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
        {tab === "structure" && (
          <div className="flex flex-col gap-3 h-full">
            {/* Structure kind & display controls */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {STRUCTURE_LABELS.filter((item) => availableKinds.includes(item.kind)).map(
                  (item) => (
                    <button
                      key={item.kind}
                      type="button"
                      onClick={() => setSelectedStructureKind(item.kind)}
                      className={cn(
                        "rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                        activeKind === item.kind
                          ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      {item.label}
                    </button>
                  ),
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Coloration 3D"
                  value={colorMode}
                  onChange={(e) =>
                    setColorMode(e.target.value as "plddt" | "chain" | "spectrum" | "illustrative")
                  }
                  className="h-7 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  <option value="plddt">pLDDT</option>
                  <option value="chain">Chaîne</option>
                  <option value="spectrum">Spectre N→C</option>
                  <option value="illustrative">Illustratif</option>
                </select>
                <select
                  aria-label="Représentation 3D"
                  value={reprMode}
                  onChange={(e) => setReprMode(e.target.value as "cartoon" | "sticks")}
                  className="h-7 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  <option value="cartoon">Cartoon</option>
                  <option value="sticks">Sticks</option>
                </select>
              </div>
            </div>

            {/* Mol* 3D Viewport */}
            <div className="h-[340px] min-h-[260px] shrink-0">
              <MolstarViewport
                pdbText={structureQuery.data?.pdb_text ?? null}
                format={structureQuery.data?.format ?? "pdb"}
                filename={structureQuery.data?.filename ?? variant.variant_name}
                colorMode={colorMode}
                reprMode={reprMode}
                highlightedResidue={highlightedResidue}
                emptyMessage={
                  structureQuery.isFetching
                    ? "Chargement de la structure 3D…"
                    : structureQuery.isError
                      ? "Impossible de charger ce fichier structurel."
                      : "Aucune structure 3D disponible pour ce mode."
                }
              />
            </div>

            {/* Synchronized Sequence Ribbon */}
            <SequenceRibbon
              sequence={sequence}
              perResiduePlddt={diagnosticsQuery.data?.per_residue_plddt ?? []}
              motifPositions={diagnosticsQuery.data?.motif_positions ?? []}
              pocketPositions={diagnosticsQuery.data?.pocket_positions ?? []}
              liabilityPositions={diagnosticsQuery.data?.liability_positions ?? []}
              highlightedResidue={highlightedResidue}
              onSelectResidue={(res) => setHighlightedResidue(res)}
            />
          </div>
        )}

        {tab === "pae" && (
          <div className="space-y-3">
            {diagnosticsQuery.isFetching && !diagnosticsQuery.data ? (
              <div className="flex h-[220px] items-center justify-center gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                <span>Chargement des diagnostics PAE &amp; pLDDT…</span>
              </div>
            ) : (
              <>
                <PlddtChart
                  values={diagnosticsQuery.data?.per_residue_plddt ?? []}
                  highlightedResidue={highlightedResidue}
                  onSelectResidue={(res) => setHighlightedResidue(res)}
                />
                <PaeHeatmap
                  matrix={diagnosticsQuery.data?.pae_matrix ?? null}
                  stride={diagnosticsQuery.data?.pae_stride ?? 1}
                  onSelectResidue={(res) => setHighlightedResidue(res)}
                />
              </>
            )}
          </div>
        )}

        {tab === "biophysics" && (
          <div className="space-y-3">
            {/* Threshold gauge bars */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <ThresholdGauge
                label="pLDDT moyen"
                value={parseMetricNum(variant.plddt_mean)}
                min={0}
                max={100}
                threshold={85}
                mode="gte"
              />
              <ThresholdGauge
                label="mRMSD motif"
                value={parseMetricNum(variant.motif_rmsd_angstrom)}
                unit=" Å"
                min={0}
                max={4}
                threshold={1.5}
                mode="lte"
                digits={2}
              />
              <ThresholdGauge
                label="RMSD global"
                value={parseMetricNum(variant.rmsd_angstrom)}
                unit=" Å"
                min={0}
                max={6}
                threshold={2.0}
                mode="lte"
                digits={2}
              />
              <ThresholdGauge
                label="Burial ligand"
                value={parseMetricNum(variant.ligand_burial_pct)}
                unit="%"
                min={0}
                max={100}
                threshold={45}
                mode="gte"
              />
              <ThresholdGauge
                label="Photophysique"
                value={parseMetricNum(variant.photophysics_score)}
                min={0}
                max={100}
                threshold={35}
                mode="gte"
              />
              <ThresholdGauge
                label="Switch allostérique"
                value={parseMetricNum(variant.allosteric_switch_score)}
                min={0}
                max={100}
                threshold={20}
                mode="gte"
              />
              <ThresholdGauge
                label="Boltz-2 P(bind)"
                value={parseMetricNum(variant.boltz2_bind_prob)}
                min={0}
                max={1}
                threshold={0.5}
                mode="gte"
                digits={2}
              />
              <ThresholdGauge
                label="MD Score (310 K)"
                value={mdScore}
                min={0}
                max={100}
                threshold={55}
                mode="gte"
              />
            </div>

            {/* Secondary structure H / E / C bar */}
            <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 space-y-2">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-[var(--text-primary)]">
                  Structure secondaire
                </span>
                <div className="flex items-center gap-3 font-mono-num text-[11px] text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-[2px] bg-[#2f8f9d]" />H {helixPct.toFixed(1)}%
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-[2px] bg-[#d49a3a]" />E {betaPct.toFixed(1)}%
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-[2px] bg-[#7b8799]" />C {coilPct.toFixed(1)}%
                  </span>
                </div>
              </div>
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  className="h-full bg-[#2f8f9d]"
                  style={{ width: `${(helixPct / ssTotal) * 100}%` }}
                />
                <div
                  className="h-full bg-[#d49a3a]"
                  style={{ width: `${(betaPct / ssTotal) * 100}%` }}
                />
                <div
                  className="h-full bg-[#7b8799]"
                  style={{ width: `${(coilPct / ssTotal) * 100}%` }}
                />
              </div>
            </div>

            {/* Full physico-chemical spec grid */}
            <div className="grid grid-cols-2 gap-1.5">
              {specItems.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)]/55 px-2.5 py-1.5 text-[11.5px]"
                >
                  <span className="text-[var(--text-muted)] truncate">{item.label}</span>
                  <span className="font-mono-num font-medium text-[var(--text-primary)] whitespace-nowrap">
                    {item.value}
                  </span>
                </div>
              ))}
            </div>

            {/* Raw AA sequence box */}
            <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                  Séquence brute ({sequence.length} AA)
                </span>
                <button
                  type="button"
                  onClick={handleCopySequence}
                  className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {copiedSeq ? (
                    <>
                      <Check className="h-3 w-3 text-[var(--status-pass)]" />
                      <span>Copié</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>Copier</span>
                    </>
                  )}
                </button>
              </div>
              <p className="break-all font-mono-num text-[11px] leading-relaxed text-[var(--text-primary)] select-all">
                {sequence || "—"}
              </p>
            </div>
          </div>
        )}

        {tab === "dna" && (
          <div className="space-y-3">
            <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-subtle)]/40 p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    Organisme hôte
                  </label>
                  <div className="flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setDnaHost("ecoli")}
                      className={cn(
                        "rounded-[4px] px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                        dnaHost === "ecoli"
                          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      E. coli BL21(DE3)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDnaHost("hek293")}
                      className={cn(
                        "rounded-[4px] px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                        dnaHost === "hek293"
                          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      HEK293
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 pt-4">
                  <Switch
                    id="his-tev-switch"
                    checked={addHisTev}
                    onCheckedChange={setAddHisTev}
                  />
                  <label
                    htmlFor="his-tev-switch"
                    className="text-[12px] text-[var(--text-primary)] cursor-pointer select-none"
                  >
                    Ajouter tag His6-TEV (N-ter)
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border)]">
                <span className="text-[11px] text-[var(--text-muted)] font-mono-num">
                  Entrée : {sequence.length} AA{addHisTev ? " (+14 AA His6-TEV)" : ""}
                </span>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!sequence || dnaMutation.isPending}
                  onClick={() => dnaMutation.mutate()}
                >
                  {dnaMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Dna className="h-3.5 w-3.5" />
                  )}
                  <span>Optimiser l’ADN</span>
                </Button>
              </div>
            </div>

            {dnaMutation.isError && (
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-3 py-2 text-[12px] text-[var(--status-fail)]">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>
                  {dnaMutation.error instanceof Error
                    ? dnaMutation.error.message
                    : "Erreur lors de l’optimisation de codons."}
                </span>
              </div>
            )}

            {dnaResult && (
              <div className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">Longueur</div>
                    <div className="text-[13px] font-semibold font-mono-num text-[var(--text-primary)]">
                      {dnaResult.dna_length_bp} bp
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">Taux GC</div>
                    <div className="text-[13px] font-semibold font-mono-num text-[var(--text-primary)]">
                      {dnaResult.gc_percent.toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">CAI</div>
                    <div className="text-[13px] font-semibold font-mono-num text-[var(--text-primary)]">
                      {dnaResult.cai !== undefined ? dnaResult.cai.toFixed(2) : "—"}
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">Sites retirés</div>
                    <div className="text-[12px] font-medium font-mono-num text-[var(--text-primary)] truncate">
                      {dnaResult.removed_sites && dnaResult.removed_sites.length > 0
                        ? dnaResult.removed_sites.join(", ")
                        : "Aucun"}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      Séquence codante (FASTA)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" variant="secondary" onClick={handleCopyDna}>
                        {copiedDna ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[var(--status-pass)]" />
                            <span>Copié</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copier FASTA</span>
                          </>
                        )}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={handleDownloadFasta}>
                        <Download className="h-3.5 w-3.5" />
                        <span>Télécharger</span>
                      </Button>
                    </div>
                  </div>

                  <pre className="max-h-[200px] overflow-auto rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 font-mono-num text-[11px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-all select-all">
                    {dnaResult.fasta}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
