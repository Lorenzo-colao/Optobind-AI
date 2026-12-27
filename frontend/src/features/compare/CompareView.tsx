import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQueries, useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Crown,
  Dna,
  Download,
  EyeOff,
  FileText,
  Filter,
  GitCompareArrows,
  Loader2,
  Plus,
  Radar,
  Search,
  Sparkles,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { api } from "@/api/client";
import type { ExportFormat, StructureKind, VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Button, Skeleton, StudioSelect, cn } from "@/ui/design-system";
import {
  COMPARE_TINTS,
  formatMetricValue,
  getMetricDef,
  isPassed,
  isValidated,
  parseNum,
} from "../analytics/metrics";
import { CompareRadarChart } from "./CompareRadarChart";
import { kabschAlignStructureText } from "../viewer-3d/kabschAlign";
import type { MolstarSuperposeStyle } from "../viewer-3d/MolstarViewport";

export interface SuperpositionStructure {
  id: string;
  label: string;
  pdbText: string;
  format: "pdb" | "cif";
  color?: number;
  visible: boolean;
}

export interface CompareViewProps {
  superpositionSlot: (props: {
    structures: SuperpositionStructure[];
    topOverlay?: React.ReactNode;
    bottomLeftOverlay?: React.ReactNode;
    superposeStyle?: MolstarSuperposeStyle;
    highlightedResidue?: number | null;
    hoveredResidue?: number | null;
    highlightedLabel?: string | null;
    onSelectResidue?: (residueNum: number | null) => void;
    onHoverResidue?: (residueNum: number | null) => void;
  }) => React.ReactNode;
}

type RightTab = "matrix" | "radar" | "alignment";

const STATE_OPTIONS: Array<{ kind: StructureKind; label: string; title: string; meta: string }> = [
  { kind: "predicted", label: "Chai-1 Holo", title: "Chai-1 Holo (état lié)", meta: "ON" },
  { kind: "apo", label: "Chai-1 Apo", title: "Chai-1 Apo (sans cible)", meta: "OFF" },
  { kind: "boltz2", label: "Boltz-2", title: "Boltz-2 Cross-validation", meta: "Cross" },
  { kind: "md_holo", label: "MD Holo", title: "OpenMM MD Holo 310 K", meta: "310 K" },
  { kind: "md_apo", label: "MD Apo", title: "OpenMM MD Apo 310 K", meta: "310 K" },
  { kind: "scaffold", label: "Scaffold", title: "Backbone BoltzGen initial", meta: "Init." },
];

const COMPARE_METRIC_GROUPS: Array<{ title: string; keys: string[] }> = [
  {
    title: "Score & Confiance 3D",
    keys: ["composite_score", "plddt_mean", "plddt_pocket", "ptm", "iptm", "pae_inter"],
  },
  {
    title: "Géométrie & Poche",
    keys: [
      "motif_rmsd_angstrom",
      "rmsd_angstrom",
      "n_steric_clashes",
      "ligand_burial_pct",
      "n_metal_coord",
      "target_reporter_dist_a",
    ],
  },
  {
    title: "Photophysique & Allostérie",
    keys: [
      "photophysics_score",
      "fluorophore_planarity_rmsd",
      "fluorophore_twist_deg",
      "allosteric_switch_score",
      "holo_apo_pocket_rmsd",
      "delta_burial_pct",
      "delta_iptm_on_off",
      "delta_photophysics_on_off",
      "selectivity_margin",
    ],
  },
  {
    title: "Boltz-2 & MD OpenMM",
    keys: [
      "boltz2_consensus_score",
      "boltz2_bind_prob",
      "boltz2_ligand_shift_a",
      "boltz2_kd_um",
      "boltz2_delta_g_kcal",
      "md_stability_score",
      "md_holo_lig_rmsd_a",
      "md_apo_lig_rmsd_a",
      "md_holo_prot_rmsd_a",
      "md_holo_photo_mean",
      "md_holo_twist_mean_deg",
      "md_holo_planar_pct",
      "md_delta_twist_deg",
    ],
  },
  {
    title: "Interface & Biophysique",
    keys: [
      "delta_sasa",
      "n_interface_hbonds",
      "n_interface_salt_bridges",
      "n_liabilities",
      "n_unpaired_cys",
      "solubility_percent",
      "pi",
      "charge_ph7",
    ],
  },
];

const AA_CLASS: Record<string, { label: string; tone: string; msaBg: string }> = {
  A: { label: "Hydroph.", tone: "text-[var(--text-secondary)]", msaBg: "text-[var(--text-secondary)]" },
  V: { label: "Hydroph.", tone: "text-[var(--text-secondary)]", msaBg: "text-[var(--text-secondary)]" },
  I: { label: "Hydroph.", tone: "text-[var(--text-secondary)]", msaBg: "text-[var(--text-secondary)]" },
  L: { label: "Hydroph.", tone: "text-[var(--text-secondary)]", msaBg: "text-[var(--text-secondary)]" },
  M: { label: "Hydroph.", tone: "text-[var(--text-secondary)]", msaBg: "text-[var(--text-secondary)]" },
  F: { label: "Arom.", tone: "text-[var(--status-warn)]", msaBg: "bg-[#f5b742]/12 text-[#f5b742]" },
  W: { label: "Arom.", tone: "text-[var(--status-warn)]", msaBg: "bg-[#f5b742]/12 text-[#f5b742]" },
  Y: { label: "Arom.", tone: "text-[var(--status-warn)]", msaBg: "bg-[#f5b742]/12 text-[#f5b742]" },
  S: { label: "Polaire", tone: "text-[var(--status-pass)]", msaBg: "bg-[#34d399]/12 text-[#34d399]" },
  T: { label: "Polaire", tone: "text-[var(--status-pass)]", msaBg: "bg-[#34d399]/12 text-[#34d399]" },
  N: { label: "Polaire", tone: "text-[var(--status-pass)]", msaBg: "bg-[#34d399]/12 text-[#34d399]" },
  Q: { label: "Polaire", tone: "text-[var(--status-pass)]", msaBg: "bg-[#34d399]/12 text-[#34d399]" },
  C: { label: "Thiol", tone: "text-[var(--status-warn)]", msaBg: "bg-[#eab308]/16 text-[#eab308]" },
  D: { label: "Acide −", tone: "text-[var(--status-fail)]", msaBg: "bg-[#fb7185]/12 text-[#fb7185]" },
  E: { label: "Acide −", tone: "text-[var(--status-fail)]", msaBg: "bg-[#fb7185]/12 text-[#fb7185]" },
  K: { label: "Basique +", tone: "text-[var(--accent)]", msaBg: "bg-[#60a5fa]/12 text-[#60a5fa]" },
  R: { label: "Basique +", tone: "text-[var(--accent)]", msaBg: "bg-[#60a5fa]/12 text-[#60a5fa]" },
  H: { label: "Basique +", tone: "text-[var(--accent)]", msaBg: "bg-[#60a5fa]/12 text-[#60a5fa]" },
  G: { label: "Flexible", tone: "text-[var(--text-muted)]", msaBg: "text-[var(--text-muted)]" },
  P: { label: "Rigide", tone: "text-[var(--text-muted)]", msaBg: "text-[var(--text-muted)]" },
};

function shortVariantLabel(name: string, runId?: string | null): string {
  if (runId && name.startsWith(`${runId}_`)) return name.slice(runId.length + 1);
  const m = /(scaffold_\d+_seq_\d+)/i.exec(name);
  if (m) return m[1];
  return name.length > 24 ? `…${name.slice(-22)}` : name;
}

function compactVariantLabel(name: string, runId?: string | null): string {
  const s = shortVariantLabel(name, runId);
  return s.replace(/^scaffold_/i, "");
}

function computeBestValue(values: Array<number | null>, direction?: "higher" | "lower"): number | null {
  if (!direction) return null;
  const valid = values.filter((v): v is number => v !== null);
  if (valid.length < 2) return null;
  return direction === "higher" ? Math.max(...valid) : Math.min(...valid);
}

function formatDelta(val: number | null, ref: number | null, decimals: number): string | null {
  if (val === null || ref === null) return null;
  const d = val - ref;
  if (Math.abs(d) < Math.pow(10, -decimals) * 0.5) return "0";
  return `${d > 0 ? "+" : ""}${d.toFixed(decimals)}`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildMarkdownReport(
  runId: string | null,
  candidates: VariantRow[],
  stateKind: StructureKind,
  rmsdByVariant: Record<string, number | null>,
): string {
  const lines: string[] = [];
  lines.push(`# Comparaison OptoBind Studio — ${runId ?? "run"}`);
  lines.push(`- État 3D superposé : \`${stateKind}\` (alignement Kabsch Cα sur \`${candidates[0]?.variant_name ?? ""}\`)`);
  lines.push("");

  const headers = ["Métrique", ...candidates.map((c, i) => `#${i + 1} ${shortVariantLabel(c.variant_name, runId)}`)];
  lines.push(`| ${headers.join(" | ")} |`);
  lines.push(`| ${headers.map(() => "---").join(" | ")} |`);
  lines.push(
    `| Statut | ${candidates.map((c) => (isPassed(c) ? "PASS" : isValidated(c) ? "FAIL" : "Pend.")).join(" | ")} |`,
  );
  lines.push(
    `| Cα RMSD vs #1 (Å) | ${candidates
      .map((c, i) => (i === 0 ? "Réf." : rmsdByVariant[c.variant_name] != null ? rmsdByVariant[c.variant_name]!.toFixed(2) : "—"))
      .join(" | ")} |`,
  );

  for (const grp of COMPARE_METRIC_GROUPS) {
    for (const key of grp.keys) {
      const def = getMetricDef(key);
      const vals = candidates.map((c) => formatMetricValue(def, c[key]));
      if (vals.every((v) => v === "—")) continue;
      lines.push(`| ${def.label}${def.unit ? ` (${def.unit})` : ""} | ${vals.join(" | ")} |`);
    }
  }

  // Add mutation summary vs #1
  const refSeq = candidates[0]?.sequence ?? "";
  if (refSeq && candidates.length > 1) {
    lines.push("");
    lines.push(`## Mutations par rapport à #1 (${shortVariantLabel(candidates[0].variant_name, runId)})`);
    for (let idx = 1; idx < candidates.length; idx++) {
      const seq = candidates[idx].sequence ?? "";
      const muts: string[] = [];
      const len = Math.max(refSeq.length, seq.length);
      for (let i = 0; i < len; i++) {
        const a = refSeq[i] ?? "-";
        const b = seq[i] ?? "-";
        if (a !== b) muts.push(`${a}${i + 1}${b}`);
      }
      const idPct = len > 0 ? (((len - muts.length) / len) * 100).toFixed(1) : "100.0";
      const preview = muts.length > 30 ? `${muts.slice(0, 30).join(", ")} … (+${muts.length - 30})` : muts.join(", ") || "Aucune";
      lines.push(`- **#${idx + 1} ${shortVariantLabel(candidates[idx].variant_name, runId)}** (${muts.length} mut., ${idPct}% id.) : ${preview}`);
    }
  }
  return lines.join("\n") + "\n";
}

function SequenceAlignmentDiff({
  candidates,
  runId,
  selectedResidue = null,
  hoveredResidue = null,
  onSelectResidue,
  onHoverResidue,
}: {
  candidates: VariantRow[];
  runId: string | null;
  selectedResidue?: number | null;
  hoveredResidue?: number | null;
  onSelectResidue?: (residueNum: number | null) => void;
  onHoverResidue?: (residueNum: number | null) => void;
}) {
  const [viewMode, setViewMode] = React.useState<"mutations" | "full">("mutations");
  const [copiedAction, setCopiedAction] = React.useState(false);
  const rowRefs = React.useRef<Map<number, HTMLTableRowElement>>(new Map());

  React.useEffect(() => {
    if (selectedResidue === null) return;
    const row = rowRefs.current.get(selectedResidue);
    if (row) row.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectedResidue]);

  const refSeq = candidates[0]?.sequence ?? "";
  const maxLen = React.useMemo(
    () => Math.max(...candidates.map((c) => (c.sequence ?? "").length), 0),
    [candidates],
  );

  const pairwiseStats = React.useMemo(() => {
    return candidates.slice(1).map((c, idx) => {
      const seq = c.sequence ?? "";
      let muts = 0;
      for (let i = 0; i < maxLen; i++) {
        if ((seq[i] ?? "-") !== (refSeq[i] ?? "-")) muts++;
      }
      const idPct = maxLen > 0 ? ((maxLen - muts) / maxLen) * 100 : 100;
      return {
        variant: c,
        num: idx + 2,
        muts,
        idPct,
        tint: COMPARE_TINTS[(idx + 1) % COMPARE_TINTS.length].css,
      };
    });
  }, [candidates, maxLen, refSeq]);

  const hasLowIdentity = pairwiseStats.some((s) => s.idPct < 50);

  const mutatedPositions = React.useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < maxLen; i++) {
      const refAa = refSeq[i] ?? "-";
      const differs = candidates.slice(1).some((c) => (c.sequence?.[i] ?? "-") !== refAa);
      if (differs) out.push(i);
    }
    return out;
  }, [candidates, maxLen, refSeq]);

  const handleCopy = async () => {
    const text =
      viewMode === "full"
        ? candidates
            .map((c) => `>${c.variant_name}\n${c.sequence ?? ""}`)
            .join("\n")
        : candidates
            .slice(1)
            .map((c, idx) => {
              const seq = c.sequence ?? "";
              const muts: string[] = [];
              for (let i = 0; i < maxLen; i++) {
                const a = refSeq[i] ?? "-";
                const b = seq[i] ?? "-";
                if (a !== b) muts.push(`${a}${i + 1}${b}`);
              }
              return `#${idx + 2} ${shortVariantLabel(c.variant_name, runId)} (${muts.length}): ${muts.join(", ") || "identique"}`;
            })
            .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAction(true);
      window.setTimeout(() => setCopiedAction(false), 1600);
    } catch {
      /* ignore */
    }
  };

  if (maxLen === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-[12px] text-[var(--text-muted)]">
        Séquences indisponibles pour ces candidats.
      </div>
    );
  }

  // Wrapped MSA blocks (30 AA per block) so full sequence fits 100% with zero horizontal scroll even at 1280px!
  const BLOCK_SIZE = 30;
  const blocks: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < maxLen; start += BLOCK_SIZE) {
    blocks.push({ start, end: Math.min(maxLen, start + BLOCK_SIZE) });
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-surface)]">
      {/* Crisp 1-row Sub-toolbar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
          <div className="seg-track shrink-0">
            <button
              type="button"
              data-active={viewMode === "mutations"}
              onClick={() => setViewMode("mutations")}
              className="seg-item h-[24px] px-2 text-[11px]"
            >
              Mutations ({mutatedPositions.length})
            </button>
            <button
              type="button"
              data-active={viewMode === "full"}
              onClick={() => setViewMode("full")}
              className="seg-item h-[24px] px-2 text-[11px]"
            >
              MSA ({maxLen} AA)
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {pairwiseStats.map((s) => (
              <span
                key={s.variant.variant_name}
                title={`#${s.num} ${shortVariantLabel(s.variant.variant_name, runId)} : ${s.muts} différences (${s.idPct.toFixed(1)}% identité vs #1)`}
                className="font-mono-num inline-flex items-center gap-1 whitespace-nowrap text-[11px]"
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.tint }} />
                <span className="text-[var(--text-muted)]">#{s.num}</span>
                <span className="font-medium text-[var(--text-primary)]">{s.idPct.toFixed(0)}%</span>
              </span>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {copiedAction ? (
            <>
              <Check className="h-3 w-3 text-[var(--status-pass)]" />
              <span>Copié</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>{viewMode === "full" ? "FASTA" : "Copier"}</span>
            </>
          )}
        </button>
      </div>

      {/* Lineage / Low-identity Scientific Notice */}
      {hasLowIdentity && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--status-warn)]/25 bg-[var(--status-warn-soft)]/60 px-3 py-1.5 text-[11px] text-[var(--status-warn)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            Lignées / squelettes différents (&lt; 50 % d&apos;identité) — comparaison position par position indicative.
          </span>
        </div>
      )}

      {/* Body: Compact Mutations Table OR Wrapped 40-AA Benchling-Style MSA Blocks */}
      {viewMode === "mutations" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          {mutatedPositions.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6 text-[12px] text-[var(--text-muted)]">
              Séquences 100 % identiques entre tous les candidats sélectionnés.
            </div>
          ) : (
            <table className="w-full table-fixed border-collapse text-[12px]">
              <thead className="sticky top-0 z-10 bg-[var(--bg-subtle)]">
                <tr className="border-b border-[var(--border)] text-[11px] text-[var(--text-muted)]">
                  <th className="w-[52px] px-2.5 py-1.5 text-left font-medium">Pos.</th>
                  {candidates.map((c, idx) => (
                    <th key={c.variant_name} className="px-2 py-1.5 text-left font-medium">
                      <span
                        className="inline-flex max-w-full items-center gap-1.5"
                        title={c.variant_name}
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: COMPARE_TINTS[idx % COMPARE_TINTS.length].css }}
                        />
                        <span className="font-mono-num truncate text-[var(--text-primary)]">
                          #{idx + 1} {compactVariantLabel(c.variant_name, runId)}
                        </span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {mutatedPositions.map((posIdx) => {
                  const pos = posIdx + 1;
                  const refAa = refSeq[posIdx] ?? "-";
                  const refMeta = AA_CLASS[refAa];
                  const isSelected = selectedResidue === pos;
                  const isHovered = hoveredResidue === pos;
                  return (
                    <tr
                      key={pos}
                      ref={(el) => {
                        if (el) rowRefs.current.set(pos, el);
                        else rowRefs.current.delete(pos);
                      }}
                      onClick={() => onSelectResidue?.(isSelected ? null : pos)}
                      onMouseEnter={() => onHoverResidue?.(pos)}
                      onMouseLeave={() => onHoverResidue?.(null)}
                      title={`Cliquer pour zoomer la position ${pos} en 3D sur les structures superposées`}
                      className={cn(
                        "cursor-pointer border-b border-[var(--border)]/60 transition-colors",
                        isSelected
                          ? "bg-[var(--accent-soft)]/85"
                          : isHovered
                            ? "bg-[var(--bg-hover)]/80"
                            : "hover:bg-[var(--bg-hover)]/50",
                      )}
                    >
                      <td
                        className={cn(
                          "font-mono-num px-2.5 py-1.5 text-[11px] font-semibold",
                          isSelected ? "text-[var(--accent)]" : "text-[var(--text-muted)]",
                        )}
                      >
                        {pos}
                      </td>
                      {candidates.map((c, idx) => {
                        const aa = c.sequence?.[posIdx] ?? "-";
                        const mutated = idx > 0 && aa !== refAa;
                        const meta = AA_CLASS[aa];
                        return (
                          <td key={c.variant_name} className="truncate px-2 py-1.5">
                            {idx === 0 ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span className="font-mono-num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-primary)]">
                                  {refAa}
                                </span>
                                {refMeta && (
                                  <span className={cn("truncate text-[10.5px]", refMeta.tone)}>
                                    {refMeta.label}
                                  </span>
                                )}
                              </span>
                            ) : mutated ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span className="font-mono-num shrink-0 rounded bg-[var(--status-warn-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--status-warn)] ring-1 ring-[var(--status-warn)]/35">
                                  {refAa}
                                  {pos}
                                  {aa}
                                </span>
                                {meta && (
                                  <span className={cn("truncate text-[10.5px]", meta.tone)}>
                                    {meta.label}
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span className="font-mono-num text-[11px] text-[var(--text-muted)]/60">
                                {aa}
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
          {/* Compact biochemical color legend */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5 text-[10.5px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-[2px] bg-[#f5b742]" />Arom. (FWY)</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-[2px] bg-[#34d399]" />Polaire (STNQ)</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-[2px] bg-[#fb7185]" />Acide (DE)</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-[2px] bg-[#60a5fa]" />Basique (KRH)</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-[2px] ring-1 ring-[var(--status-warn)] bg-[var(--status-warn-soft)]" />Mutation vs #1</span>
          </div>

          {blocks.map(({ start, end }) => {
            const cols = Array.from({ length: end - start }, (_, k) => start + k);
            return (
              <div
                key={start}
                className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/55 p-2.5"
              >
                {/* Block Header Range */}
                <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium text-[var(--text-muted)]">
                  <span className="font-mono-num">
                    Résidus {start + 1} – {end}
                  </span>
                  <span className="font-mono-num">
                    {cols.filter((i) => {
                      const r = refSeq[i] ?? "-";
                      return candidates.slice(1).some((c) => (c.sequence?.[i] ?? "-") !== r);
                    }).length}{" "}
                    diff.
                  </span>
                </div>

                {/* Candidate Aligned Rows inside Block */}
                <div className="space-y-1 overflow-x-auto">
                  {candidates.map((cand, idx) => {
                    const seq = cand.sequence ?? "";
                    const isRef = idx === 0;
                    const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
                    return (
                      <div key={cand.variant_name} className="flex items-center gap-2">
                        <div
                          className="flex w-[104px] shrink-0 items-center gap-1.5"
                          title={cand.variant_name}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: tint }}
                          />
                          <span className="font-mono-num truncate text-[10.5px] font-medium text-[var(--text-primary)]">
                            #{idx + 1} {compactVariantLabel(cand.variant_name, runId)}
                          </span>
                        </div>
                        <div className="font-code flex items-center gap-[1.5px] text-[11px] leading-[18px]">
                          {cols.map((i) => {
                            const aa = seq[i] ?? "-";
                            const refAa = refSeq[i] ?? "-";
                            const mutated = !isRef && aa !== refAa;
                            const cls = AA_CLASS[aa];
                            const spaceAfter = (i - start + 1) % 10 === 0 && i + 1 < end;
                            const posNum = i + 1;
                            const isSelected = selectedResidue === posNum;
                            const isHovered = hoveredResidue === posNum;
                            return (
                              <button
                                key={i}
                                type="button"
                                onClick={() => onSelectResidue?.(isSelected ? null : posNum)}
                                onMouseEnter={() => onHoverResidue?.(posNum)}
                                onMouseLeave={() => onHoverResidue?.(null)}
                                title={
                                  mutated
                                    ? `Pos ${posNum}: ${refAa}${posNum}${aa}${cls ? ` (${cls.label})` : ""} — cliquer pour zoomer en 3D`
                                    : `Pos ${posNum}: ${aa}${cls ? ` (${cls.label})` : ""} — cliquer pour zoomer en 3D`
                                }
                                className={cn(
                                  "inline-flex w-[12px] shrink-0 cursor-pointer items-center justify-center rounded-[2px] transition-shadow",
                                  spaceAfter && "mr-1.5",
                                  isSelected && "ring-2 ring-[var(--accent)]",
                                  !isSelected && isHovered && "ring-1 ring-[var(--text-primary)]/50",
                                  mutated
                                    ? "bg-[var(--status-warn-soft)] font-bold text-[var(--status-warn)] ring-1 ring-[var(--status-warn)]/45"
                                    : cls?.msaBg ?? (isRef ? "text-[var(--text-primary)]/90" : "text-[var(--text-secondary)]/70"),
                                )}
                              >
                                {aa}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ComparativeMetricsMatrix({
  candidates,
  runId,
  rmsdByVariant,
  loadingStructures,
  onPromoteRef,
  metricFilter,
  onlyDiffs,
}: {
  candidates: VariantRow[];
  runId: string | null;
  rmsdByVariant: Record<string, number | null>;
  loadingStructures: boolean;
  onPromoteRef: (variantName: string) => void;
  metricFilter: string;
  onlyDiffs: boolean;
}) {

  const filteredGroups = React.useMemo(() => {
    const q = metricFilter.trim().toLowerCase();
    return COMPARE_METRIC_GROUPS.map((grp) => {
      const keys = grp.keys.filter((key) => {
        const def = getMetricDef(key);
        if (q && !def.label.toLowerCase().includes(q) && !key.toLowerCase().includes(q)) {
          return false;
        }
        const displays = candidates.map((c) => formatMetricValue(def, c[key]));
        if (displays.every((d) => d === "—")) return false;
        if (onlyDiffs && new Set(displays).size <= 1) return false;
        return true;
      });
      return { title: grp.title, keys };
    }).filter((g) => g.keys.length > 0);
  }, [candidates, onlyDiffs, metricFilter]);

  // Count per-candidate directional metric wins + total comparable metrics
  const { winCounts, comparableTotal } = React.useMemo(() => {
    const counts = candidates.map(() => 0);
    let totalComparable = 0;
    for (const grp of filteredGroups) {
      for (const key of grp.keys) {
        const def = getMetricDef(key);
        if (!def.direction) continue;
        const rawNums = candidates.map((c) => {
          const n = parseNum(c[key]);
          if (n === null) return null;
          if (key.includes("rmsd") && n >= 90) return null;
          if (key === "plddt_mean" && n === 0) return null;
          return n;
        });
        const best = computeBestValue(rawNums, def.direction);
        if (best === null) continue;
        totalComparable++;
        rawNums.forEach((v, idx) => {
          if (v !== null && Math.abs(v - best) < 1e-6) counts[idx]++;
        });
      }
    }
    return { winCounts: counts, comparableTotal: totalComparable };
  }, [candidates, filteredGroups]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
      {/* Fixed-layout table so ALL 3–4 candidate columns fit cleanly with ZERO sliced numbers */}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full table-fixed border-collapse text-[12.5px]">
          <thead className="sticky top-0 z-10 bg-[var(--bg-subtle)]">
            <tr className="border-b border-[var(--border)]">
              <th className="w-[26%] px-3 py-2.5 text-left text-[12px] font-medium text-[var(--text-muted)]">
                Métrique
              </th>
              {candidates.map((c, idx) => {
                const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
                const caRmsd = rmsdByVariant[c.variant_name];
                return (
                  <th
                    key={c.variant_name}
                    className="px-2 py-2.5 text-right"
                    style={{ width: `${74 / Math.max(1, candidates.length)}%` }}
                  >
                    <div className="flex items-center justify-end gap-1">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tint }}
                      />
                      <span
                        className="font-mono-num truncate text-[11.5px] font-semibold text-[var(--text-primary)]"
                        title={c.variant_name}
                      >
                        #{idx + 1} {compactVariantLabel(c.variant_name, runId)}
                      </span>
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={() => onPromoteRef(c.variant_name)}
                          title="Définir comme référence #1 (alignement & deltas)"
                          aria-label={`Définir ${c.variant_name} comme référence`}
                          className="shrink-0 cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                        >
                          <Crown className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] font-normal text-[var(--text-secondary)]">
                      {idx === 0 ? (
                        <span className="font-medium text-[var(--accent)]">Réf.</span>
                      ) : (
                        <span className="font-mono-num whitespace-nowrap text-[var(--text-muted)]">
                          {caRmsd != null
                            ? `${caRmsd.toFixed(2)} Å`
                            : loadingStructures
                              ? "…"
                              : "—"}
                        </span>
                      )}
                      <span
                        title={`Meilleur score sur ${winCounts[idx]} / ${comparableTotal} métriques comparées`}
                        className="font-mono-num whitespace-nowrap font-semibold text-[var(--status-pass)]"
                      >
                        {winCounts[idx]}/{comparableTotal}✓
                      </span>
                      {isPassed(c) ? (
                        <span className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--status-pass)]/30 bg-[var(--status-pass-soft)]/50 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-[var(--status-pass)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]" />
                          PASS
                        </span>
                      ) : isValidated(c) ? (
                        <span className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)]/45 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-[var(--status-fail)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-fail)]" />
                          FAIL
                        </span>
                      ) : null}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {filteredGroups.map((grp) => (
              <React.Fragment key={grp.title}>
                <tr className="border-b border-[var(--border)] bg-[var(--bg-canvas)]/70">
                  <td
                    colSpan={candidates.length + 1}
                    className="px-3 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)]"
                  >
                    {grp.title}
                  </td>
                </tr>
                {grp.keys.map((key) => {
                  const def = getMetricDef(key);
                  const rawNums = candidates.map((c) => {
                    const n = parseNum(c[key]);
                    if (n === null) return null;
                    if (key.includes("rmsd") && n >= 90) return null;
                    if (key === "plddt_mean" && n === 0) return null;
                    return n;
                  });
                  const best = computeBestValue(rawNums, def.direction);
                  const refNum = rawNums[0];
                  const decimals = def.decimals ?? 2;

                  return (
                    <tr
                      key={key}
                      className="border-b border-[var(--border)]/60 hover:bg-[var(--bg-hover)]/50"
                      style={{ height: "var(--row-height)" }}
                    >
                      <td
                        className="truncate px-3 text-[12px] text-[var(--text-primary)]/90"
                        title={`${def.label}${def.unit ? ` (${def.unit})` : ""}`}
                      >
                        <span>{def.shortLabel ?? def.label}</span>
                        {def.unit && (
                          <span className="font-mono-num ml-1.5 text-[11px] text-[var(--text-secondary)]/85">
                            ({def.unit})
                          </span>
                        )}
                      </td>
                      {candidates.map((c, idx) => {
                        const val = rawNums[idx];
                        const display = formatMetricValue(def, c[key]);
                        const isBest = best !== null && val !== null && Math.abs(val - best) < 1e-6;
                        const delta = idx > 0 ? formatDelta(val, refNum, decimals) : null;
                        const deltaNum =
                          idx > 0 && val !== null && refNum !== null ? val - refNum : null;
                        const deltaGood =
                          deltaNum !== null &&
                          def.direction &&
                          deltaNum !== 0 &&
                          (def.direction === "higher" ? deltaNum > 0 : deltaNum < 0);
                        const deltaBad =
                          deltaNum !== null &&
                          def.direction &&
                          deltaNum !== 0 &&
                          (def.direction === "higher" ? deltaNum < 0 : deltaNum > 0);

                        return (
                          <td
                            key={c.variant_name}
                            className={cn(
                              "px-2.5 text-right",
                              isBest && "bg-[var(--status-pass-soft)]/50",
                            )}
                          >
                            <div className="font-mono-num flex items-baseline justify-end gap-1.5">
                              <span
                                className={cn(
                                  "text-[12.5px]",
                                  display === "—"
                                    ? "text-[var(--text-muted)]"
                                    : isBest
                                      ? "font-semibold text-[var(--status-pass)]"
                                      : "text-[var(--text-primary)]",
                                )}
                              >
                                {display}
                              </span>
                              {delta !== null && delta !== "0" && (
                                <span
                                  className={cn(
                                    "text-[10.5px]",
                                    deltaGood
                                      ? "text-[var(--status-pass)]"
                                      : deltaBad
                                        ? "text-[var(--status-fail)]"
                                        : "text-[var(--text-muted)]",
                                  )}
                                >
                                  {delta}
                                </span>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </React.Fragment>
            ))}
            {filteredGroups.length === 0 && (
              <tr>
                <td
                  colSpan={candidates.length + 1}
                  className="py-10 text-center text-[12px] text-[var(--text-muted)]"
                >
                  Aucune métrique ne correspond à ce filtre.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CompareView({ superpositionSlot }: CompareViewProps) {
  const currentRunId = useStudioStore((s) => s.currentRunId);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const compareSelection = useStudioStore((s) => s.compareSelection);
  const toggleCompareVariant = useStudioStore((s) => s.toggleCompareVariant);
  const setCompareSelection = useStudioStore((s) => s.setCompareSelection);
  const clearCompareSelection = useStudioStore((s) => s.clearCompareSelection);
  const mockMode = useStudioStore((s) => s.mockMode);

  const [stateKind, setStateKind] = React.useState<StructureKind>("predicted");
  const [superposeStyle, setSuperposeStyle] = React.useState<MolstarSuperposeStyle>("ghost");
  const [hiddenMap, setHiddenMap] = React.useState<Record<string, boolean>>({});
  const [pickerSearch, setPickerSearch] = React.useState("");
  const [rightTab, setRightTab] = React.useState<RightTab>("matrix");
  const [metricFilter, setMetricFilter] = React.useState("");
  const [onlyDiffs, setOnlyDiffs] = React.useState(false);
  const [selectedResidue, setSelectedResidue] = React.useState<number | null>(null);
  const [hoveredResidue, setHoveredResidue] = React.useState<number | null>(null);
  const [exporting, setExporting] = React.useState<string | null>(null);
  const autoPopulatedRunRef = React.useRef<string | null>(null);
  const userClearedRunRef = React.useRef<string | null>(null);

  const runsQuery = useQuery({
    queryKey: ["runs", mockMode],
    queryFn: () => api.listRuns(),
    staleTime: 15_000,
  });

  React.useEffect(() => {
    const runs = runsQuery.data;
    if (!runs || runs.length === 0) return;
    const exists = currentRunId ? runs.some((r) => r.run_id === currentRunId) : false;
    if (!currentRunId || !exists) {
      const sorted = [...runs].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
      setCurrentRunId(sorted[0].run_id);
    }
  }, [runsQuery.data, currentRunId, setCurrentRunId]);

  const detailQuery = useQuery({
    queryKey: ["run-detail", currentRunId, mockMode],
    queryFn: () => api.getRunDetail(currentRunId!),
    enabled: Boolean(currentRunId),
    staleTime: 30_000,
  });

  const allRows = detailQuery.data?.variants ?? [];

  const rowMap = React.useMemo(
    () => new Map(allRows.map((r) => [r.variant_name, r])),
    [allRows],
  );

  const candidates = React.useMemo(
    () =>
      compareSelection
        .map((name) => rowMap.get(name))
        .filter((r): r is VariantRow => r !== undefined),
    [compareSelection, rowMap],
  );

  // Auto-populate Top-3 validated candidates on landing so Comparateur is immediately useful (no blank screen!)
  React.useEffect(() => {
    if (!currentRunId || allRows.length < 2) return;
    if (candidates.length >= 2) {
      autoPopulatedRunRef.current = currentRunId;
      return;
    }
    if (userClearedRunRef.current === currentRunId) return;
    if (autoPopulatedRunRef.current === currentRunId) return;

    const validated = allRows.filter((r) => isValidated(r));
    const pool = [...(validated.length >= 2 ? validated : allRows)].sort((a, b) => {
      const pa = Number(isPassed(a));
      const pb = Number(isPassed(b));
      if (pa !== pb) return pb - pa;
      return (parseNum(b.composite_score) ?? -1) - (parseNum(a.composite_score) ?? -1);
    });
    const pick = pool.slice(0, 3).map((r) => r.variant_name);
    if (pick.length >= 2) {
      autoPopulatedRunRef.current = currentRunId;
      setCompareSelection(pick);
      setHiddenMap({});
    }
  }, [currentRunId, allRows, candidates.length, setCompareSelection]);

  const refCandidateName = candidates[0]?.variant_name ?? null;

  // Load PDBs in parallel: candidate #1 is the reference frame; #2..#4 are Kabsch Cα aligned onto #1!
  const structureQueries = useQueries({
    queries: candidates.map((c, idx) => ({
      queryKey: [
        "structure",
        currentRunId,
        c.variant_name,
        stateKind,
        idx > 0 ? refCandidateName : null,
        mockMode,
      ],
      queryFn: () =>
        idx === 0 || !refCandidateName
          ? api.getStructure(currentRunId!, c.variant_name, stateKind)
          : api.getStructure(currentRunId!, c.variant_name, stateKind, undefined, {
              variantName: refCandidateName,
              kind: stateKind,
            }),
      enabled: Boolean(currentRunId),
      staleTime: 60_000,
      retry: false,
    })),
  });

  // Guarantee exact Kabsch Cα alignment onto #1 (server-aligned when present, or automatic client-side fallback!)
  const alignedEntries = React.useMemo(() => {
    const refData = structureQueries[0]?.data;
    const rmsdMap: Record<string, number | null> = {};
    const list: SuperpositionStructure[] = [];

    candidates.forEach((c, idx) => {
      const q = structureQueries[idx];
      if (!q?.data?.pdb_text) {
        rmsdMap[c.variant_name] = idx === 0 ? 0 : null;
        return;
      }
      let pdbText = q.data.pdb_text;
      let rmsd: number | null = idx === 0 ? 0 : (q.data.ca_rmsd_a ?? null);

      if (idx > 0 && refData?.pdb_text && !q.data.aligned_to) {
        const res = kabschAlignStructureText(
          q.data.pdb_text,
          q.data.format,
          refData.pdb_text,
          refData.format,
        );
        pdbText = res.alignedText;
        rmsd = res.caRmsd;
      }
      rmsdMap[c.variant_name] = rmsd;

      const compact = compactVariantLabel(c.variant_name, currentRunId);
      list.push({
        id: `${c.variant_name}:${stateKind}:${idx === 0 ? "ref" : refCandidateName ?? ""}`,
        label: idx > 0 && rmsd != null ? `#${idx + 1} ${compact} (${rmsd.toFixed(2)} Å)` : `#${idx + 1} ${compact}`,
        pdbText,
        format: q.data.format,
        color: COMPARE_TINTS[idx % COMPARE_TINTS.length].hexNum,
        visible: !hiddenMap[c.variant_name],
      });
    });

    return { rmsdMap, list };
  }, [candidates, structureQueries, hiddenMap, currentRunId, stateKind, refCandidateName]);

  const rmsdByVariant = alignedEntries.rmsdMap;
  const structures = alignedEntries.list;

  const loadingStructures = structureQueries.some((q) => q.isFetching);
  const missingStateCount = structureQueries.filter((q) => q.isError).length;

  // Smart quick-selection helpers
  const pickTopByMetric = (mode: "score" | "switch" | "boltz2" | "md") => {
    if (allRows.length === 0) return;
    let pool = [...allRows];
    if (mode === "score") {
      pool = pool.filter((r) => isValidated(r));
      pool.sort((a, b) => {
        const pa = Number(isPassed(a));
        const pb = Number(isPassed(b));
        if (pa !== pb) return pb - pa;
        return (parseNum(b.composite_score) ?? -1) - (parseNum(a.composite_score) ?? -1);
      });
    } else if (mode === "switch") {
      pool = pool.filter((r) => parseNum(r.allosteric_switch_score) !== null);
      pool.sort(
        (a, b) =>
          (parseNum(b.allosteric_switch_score) ?? -1) -
          (parseNum(a.allosteric_switch_score) ?? -1),
      );
    } else if (mode === "boltz2") {
      pool = pool.filter((r) => parseNum(r.boltz2_bind_prob) !== null);
      pool.sort(
        (a, b) => (parseNum(b.boltz2_bind_prob) ?? -1) - (parseNum(a.boltz2_bind_prob) ?? -1),
      );
    } else if (mode === "md") {
      pool = pool.filter((r) => parseNum(r.md_stability_score) !== null);
      pool.sort(
        (a, b) =>
          (parseNum(b.md_stability_score) ?? -1) - (parseNum(a.md_stability_score) ?? -1),
      );
    }
    const pick = (pool.length >= 2 ? pool : allRows).slice(0, 3).map((r) => r.variant_name);
    setCompareSelection(pick);
    setHiddenMap({});
  };

  const handlePromoteRef = (variantName: string) => {
    const rest = compareSelection.filter((n) => n !== variantName);
    setCompareSelection([variantName, ...rest]);
  };

  const handleExportCompare = async (kind: "markdown" | ExportFormat) => {
    if (!currentRunId || candidates.length === 0) return;
    setExporting(kind);
    try {
      if (kind === "markdown") {
        const md = buildMarkdownReport(currentRunId, candidates, stateKind, rmsdByVariant);
        downloadBlob(
          new Blob([md], { type: "text/markdown;charset=utf-8" }),
          `${currentRunId}_compare_${candidates.length}variants.md`,
        );
      } else {
        const blob = await api.exportVariants(
          currentRunId,
          candidates.map((c) => c.variant_name),
          kind,
        );
        const ext = kind === "pdb_zip" ? "pdb.zip" : kind;
        downloadBlob(blob, `${currentRunId}_compare_${candidates.length}variants.${ext}`);
      }
    } finally {
      setExporting(null);
    }
  };

  const pickerList = React.useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    const base = [...allRows].sort(
      (a, b) => (parseNum(b.composite_score) ?? -1) - (parseNum(a.composite_score) ?? -1),
    );
    if (!q) return base.slice(0, 60);
    return base.filter((r) => r.variant_name.toLowerCase().includes(q)).slice(0, 60);
  }, [allRows, pickerSearch]);

  const toggleVisibility = (name: string) => {
    setHiddenMap((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const hasSwitchData = React.useMemo(
    () => allRows.some((r) => parseNum(r.allosteric_switch_score) !== null),
    [allRows],
  );
  const hasBoltz2Data = React.useMemo(
    () => allRows.some((r) => parseNum(r.boltz2_bind_prob) !== null),
    [allRows],
  );
  const hasMdData = React.useMemo(
    () => allRows.some((r) => parseNum(r.md_stability_score) !== null),
    [allRows],
  );

  const runs = runsQuery.data ?? [];

  const focusedMutationLabel = React.useMemo(() => {
    if (selectedResidue === null || candidates.length === 0) return null;
    const idx = selectedResidue - 1;
    const refAa = candidates[0]?.sequence?.[idx];
    if (!refAa) return `Pos ${selectedResidue}`;
    const altAas = Array.from(
      new Set(
        candidates
          .slice(1)
          .map((c) => c.sequence?.[idx])
          .filter((aa): aa is string => Boolean(aa) && aa !== refAa),
      ),
    );
    if (altAas.length > 0) {
      return `${refAa}${selectedResidue}${altAas.join("/")}`;
    }
    return `${refAa}${selectedResidue} (conservé)`;
  }, [selectedResidue, candidates]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Linear-style 52px Single-Line Command Header */}
      <header className="ide-header">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="font-[var(--font-display)] shrink-0 text-[15.5px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Comparateur
          </h1>
          <span aria-hidden="true" className="hidden h-3.5 w-px bg-[var(--border-strong)] lg:block" />
          <p className="hidden truncate text-[12px] text-[var(--text-muted)] lg:block">
            Superposition 3D alignée, radar &amp; mutations (2–4 candidats)
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <StudioSelect
            value={currentRunId ?? ""}
            onValueChange={(val) => {
              userClearedRunRef.current = null;
              autoPopulatedRunRef.current = null;
              setCurrentRunId(val || null);
            }}
            ariaLabel="Run pour comparaison"
            placeholder="Aucun run"
            searchPlaceholder="Rechercher un run…"
            align="end"
            className="font-mono-num w-[195px]"
            popoverClassName="w-[280px]"
            options={runs.map((r) => ({
              value: r.run_id,
              label: r.run_id,
              meta: `${r.n_validated} val. · ${r.n_passed} PASS`,
              dotColor: r.n_passed > 0 ? "var(--status-pass)" : undefined,
            }))}
          />

          <Popover.Root>
            <Popover.Trigger asChild>
              <Button size="sm" variant="primary" className="h-8 px-3 text-[12px]" disabled={allRows.length === 0}>
                <Plus className="h-3.5 w-3.5" />
                <span>Candidats ({compareSelection.length}/4)</span>
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 flex max-h-[420px] w-[310px] flex-col rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="space-y-2 border-b border-[var(--border)] p-2.5">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={pickerSearch}
                      onChange={(e) => setPickerSearch(e.target.value)}
                      placeholder="Filtrer un variant…"
                      className="h-8 w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)] pr-2 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        userClearedRunRef.current = null;
                        pickTopByMetric("score");
                      }}
                      className="cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--bg-control)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                      Top-3 Score
                    </button>
                    {hasSwitchData && (
                      <button
                        type="button"
                        onClick={() => {
                          userClearedRunRef.current = null;
                          pickTopByMetric("switch");
                        }}
                        className="cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--bg-control)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        Top-3 Switch
                      </button>
                    )}
                    {hasBoltz2Data && (
                      <button
                        type="button"
                        onClick={() => {
                          userClearedRunRef.current = null;
                          pickTopByMetric("boltz2");
                        }}
                        className="cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--bg-control)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        Top-3 Boltz-2
                      </button>
                    )}
                    {hasMdData && (
                      <button
                        type="button"
                        onClick={() => {
                          userClearedRunRef.current = null;
                          pickTopByMetric("md");
                        }}
                        className="cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--bg-control)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        Top-3 MD
                      </button>
                    )}
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                  {pickerList.map((r) => {
                    const selected = compareSelection.includes(r.variant_name);
                    const disabled = !selected && compareSelection.length >= 4;
                    const score = parseNum(r.composite_score);
                    return (
                      <button
                        key={r.variant_name}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          userClearedRunRef.current = null;
                          toggleCompareVariant(r.variant_name);
                        }}
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                          selected
                            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                        )}
                      >
                        <span
                          className="font-mono-num truncate font-medium"
                          title={r.variant_name}
                        >
                          {shortVariantLabel(r.variant_name, currentRunId)}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {score !== null && (
                            <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                              {score.toFixed(1)}
                            </span>
                          )}
                          {isPassed(r) && (
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          {candidates.length >= 2 && (
            <Popover.Root>
              <Popover.Trigger asChild>
                <Button size="sm" variant="secondary" className="h-8 px-2.5 text-[12px]" disabled={exporting !== null}>
                  {exporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>Exporter</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 w-[215px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 text-[12px] text-[var(--text-primary)]"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  <button
                    type="button"
                    onClick={() => handleExportCompare("markdown")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Rapport Markdown (.md)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportCompare("csv")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Tableau CSV comparatif</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportCompare("fasta")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Dna className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Séquences FASTA</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportCompare("pdb_zip")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>Structures PDB (.zip)</span>
                  </button>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}

          {compareSelection.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              className="h-8 px-2.5 text-[12px]"
              onClick={() => {
                userClearedRunRef.current = currentRunId;
                clearCompareSelection();
                setHiddenMap({});
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Vider</span>
            </Button>
          )}
        </div>
      </header>

      {/* Main Content — Edge-to-Edge Scientific IDE */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Clean Single-Row Candidate Chips Strip (click chip to toggle 3D visibility; hover for Ref/Remove) */}
        {candidates.length > 0 && (
          <div className="flex shrink-0 items-center justify-between gap-3 overflow-x-auto border-b border-[var(--border)] bg-[var(--bg-subtle)]/40 px-5 py-1.5">
            <div className="flex shrink-0 items-center gap-2">
              {candidates.map((c, idx) => {
                const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
                const visible = !hiddenMap[c.variant_name];
                const rmsd = rmsdByVariant[c.variant_name];
                return (
                  <div
                    key={c.variant_name}
                    className={cn(
                      "group flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border)]/80 bg-[var(--bg-surface)]/90 pr-1 pl-2 text-[11.5px] transition-all hover:border-[var(--border-strong)]",
                      !visible && "opacity-45",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleVisibility(c.variant_name)}
                      title={visible ? "Cliquer pour masquer en 3D" : "Cliquer pour afficher en 3D"}
                      className="flex cursor-pointer items-center gap-1.5 pr-1 text-left"
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tint }}
                      />
                      <span className="font-mono-num text-[10.5px] text-[var(--text-muted)]">
                        #{idx + 1}
                      </span>
                      <span
                        className={cn(
                          "font-mono-num font-medium text-[var(--text-primary)]",
                          !visible && "line-through",
                        )}
                        title={c.variant_name}
                      >
                        {compactVariantLabel(c.variant_name, currentRunId)}
                      </span>
                      {idx === 0 ? (
                        <span className="rounded-[4px] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/60 px-1 py-0.5 text-[9.5px] leading-none font-semibold text-[var(--accent)]">
                          Réf.
                        </span>
                      ) : rmsd != null ? (
                        <span
                          title="Cα RMSD par rapport au candidat #1"
                          className="font-mono-num whitespace-nowrap text-[10.5px] text-[var(--text-muted)]"
                        >
                          {rmsd.toFixed(2)} Å
                        </span>
                      ) : null}
                      {!visible && <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />}
                    </button>

                    <div className="flex items-center gap-0.5 border-l border-[var(--border)]/70 pl-1 opacity-45 transition-opacity group-hover:opacity-100">
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={() => handlePromoteRef(c.variant_name)}
                          className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                          title="Définir comme référence #1"
                          aria-label={`Définir ${c.variant_name} comme référence`}
                        >
                          <Crown className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (compareSelection.length <= 1) {
                            userClearedRunRef.current = currentRunId;
                          }
                          toggleCompareVariant(c.variant_name);
                        }}
                        className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-fail)]"
                        title="Retirer"
                        aria-label={`Retirer ${c.variant_name}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
              {loadingStructures && (
                <span className="flex shrink-0 items-center gap-1.5 pl-1 whitespace-nowrap text-[11px] text-[var(--text-muted)]">
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                  Alignement…
                </span>
              )}
            </div>
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-hidden">
        {detailQuery.isLoading ? (
          <div className="grid h-full grid-cols-1 divide-y divide-[var(--border)] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            <div className="p-4">
              <Skeleton className="h-full w-full rounded-[8px]" />
            </div>
            <div className="p-4">
              <Skeleton className="h-full w-full rounded-[8px]" />
            </div>
          </div>
        ) : candidates.length < 2 ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--bg-surface)] p-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-soft)] text-[var(--accent)]">
              <GitCompareArrows className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
                Sélectionnez au moins 2 candidats à comparer
              </h2>
              <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                Superposez 2 à 4 designs par alignement Kabsch Cα (Holo, Apo, Boltz-2 ou MD 310 K),
                visualisez leur empreinte Radar multi-objectifs et inspectez leurs mutations exactes.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                variant="primary"
                onClick={() => pickTopByMetric("score")}
                disabled={allRows.length < 2}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Top-3 Score
              </Button>
              {hasSwitchData && (
                <Button variant="secondary" onClick={() => pickTopByMetric("switch")}>
                  Top-3 Switch ON/OFF
                </Button>
              )}
              {hasBoltz2Data && (
                <Button variant="secondary" onClick={() => pickTopByMetric("boltz2")}>
                  Top-3 Boltz-2
                </Button>
              )}
              {hasMdData && (
                <Button variant="secondary" onClick={() => pickTopByMetric("md")}>
                  Top-3 MD 310 K
                </Button>
              )}
            </div>
          </div>
        ) : (
          <PanelGroup direction="horizontal" autoSaveId="optobind-compare-h-v4">
            {/* Left: Full-Bleed Immersive Cinema Superposition 3D + Floating State Switcher HUD (+44px!) */}
            <Panel defaultSize={42} minSize={28}>
              <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-surface)]">
                {missingStateCount > 0 && !loadingStructures && (
                  <div className="shrink-0 border-b border-[var(--status-warn)]/30 bg-[var(--status-warn-soft)] px-4 py-1.5 text-[11px] text-[var(--status-warn)]">
                    {missingStateCount} candidat(s) sans fichier «{" "}
                    {STATE_OPTIONS.find((o) => o.kind === stateKind)?.title ?? stateKind} ».
                  </div>
                )}
                <div className="min-h-0 flex-1">
                  {superpositionSlot({
                    structures,
                    superposeStyle,
                    highlightedResidue: selectedResidue,
                    hoveredResidue,
                    highlightedLabel: focusedMutationLabel,
                    onSelectResidue: setSelectedResidue,
                    onHoverResidue: setHoveredResidue,
                    topOverlay: (
                      <StudioSelect
                        variant="glass"
                        size="xs"
                        align="end"
                        searchable={false}
                        value={stateKind}
                        onValueChange={(v) => setStateKind(v as StructureKind)}
                        options={STATE_OPTIONS.map((opt) => ({
                          value: opt.kind,
                          label: opt.label,
                          meta: opt.meta,
                        }))}
                        popoverClassName="w-[215px]"
                        className="max-w-[144px]"
                        ariaLabel="État 3D superposé"
                      />
                    ),
                    bottomLeftOverlay: (
                      <div className="seg-track cinema-glass" title="Mode de superposition 3D (anti-chevauchement)">
                        {(
                          [
                            { id: "ghost" as const, label: "Fantôme", title: "Réf. #1 solide + autres translucides (recommandé)" },
                            { id: "tube" as const, label: "Tubes", title: "Tubes Cα fins pour lire les écarts de boucles" },
                            { id: "solid" as const, label: "Solide", title: "Tous les rubans 100 % opaques" },
                          ]
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            title={m.title}
                            data-active={superposeStyle === m.id}
                            onClick={() => setSuperposeStyle(m.id)}
                            className="seg-item h-[22px] px-2 text-[10.5px]"
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    ),
                  })}
                </div>
              </div>
            </Panel>

            <PanelResizeHandle />

            {/* Right: Matrix, Multi-Objective Radar & Wrapped MSA Alignment */}
            <Panel defaultSize={58} minSize={36}>
              <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-surface)]">
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5">
                  <div className="seg-track">
                    {(
                      [
                        { id: "matrix", label: "Matrice", icon: Table2 },
                        { id: "radar", label: "Radar", icon: Radar },
                        { id: "alignment", label: "Mutations", icon: Dna },
                      ] as const
                    ).map((t) => {
                      const Icon = t.icon;
                      const active = rightTab === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setRightTab(t.id)}
                          className={cn(
                            "relative inline-flex h-[26px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 text-[11.5px] font-medium transition-colors",
                            active
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                          )}
                        >
                          {active && (
                            <motion.span
                              layoutId="compare-right-tab"
                              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                              className="absolute inset-0 rounded-[6px] bg-[var(--bg-pill-active)] shadow-[var(--shadow-pill-active)]"
                            />
                          )}
                          <Icon
                            className={cn(
                              "relative z-10 h-3.5 w-3.5",
                              active && "text-[var(--accent)]",
                            )}
                          />
                          <span className="relative z-10">{t.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {rightTab === "matrix" && (
                    <div className="flex items-center gap-1.5">
                      <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                          type="text"
                          value={metricFilter}
                          onChange={(e) => setMetricFilter(e.target.value)}
                          placeholder="Filtrer…"
                          className="h-7 w-[124px] rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] pr-5 pl-6 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)] xl:w-[155px]"
                        />
                        {metricFilter && (
                          <button
                            type="button"
                            onClick={() => setMetricFilter("")}
                            className="absolute top-1/2 right-1.5 -translate-y-1/2 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            aria-label="Effacer le filtre"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        data-active={onlyDiffs}
                        onClick={() => setOnlyDiffs((v) => !v)}
                        title="Afficher uniquement les métriques qui diffèrent"
                        className="pill-toggle h-7 shrink-0 px-2 text-[11px]"
                      >
                        <Filter className="h-3 w-3" />
                        <span className="hidden xl:inline">Écarts</span>
                      </button>
                    </div>
                  )}
                </div>

                {rightTab === "matrix" ? (
                  <ComparativeMetricsMatrix
                    candidates={candidates}
                    runId={currentRunId}
                    rmsdByVariant={rmsdByVariant}
                    loadingStructures={loadingStructures}
                    onPromoteRef={handlePromoteRef}
                    metricFilter={metricFilter}
                    onlyDiffs={onlyDiffs}
                  />
                ) : rightTab === "radar" ? (
                  <CompareRadarChart candidates={candidates} runId={currentRunId} />
                ) : (
                  <SequenceAlignmentDiff
                    candidates={candidates}
                    runId={currentRunId}
                    selectedResidue={selectedResidue}
                    hoveredResidue={hoveredResidue}
                    onSelectResidue={setSelectedResidue}
                    onHoverResidue={setHoveredResidue}
                  />
                )}
              </div>
            </Panel>
          </PanelGroup>
        )}
        </div>
      </div>
    </div>
  );
}
