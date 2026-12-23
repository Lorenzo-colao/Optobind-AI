import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQueries, useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Check,
  ChevronDown,
  Copy,
  Crown,
  Dna,
  Download,
  Eye,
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
import { Badge, Button, PanelHeader, Skeleton, cn } from "@/ui/design-system";
import {
  COMPARE_TINTS,
  formatMetricValue,
  getMetricDef,
  isPassed,
  isValidated,
  parseNum,
} from "../analytics/metrics";
import { CompareRadarChart } from "./CompareRadarChart";

export interface SuperpositionStructure {
  id: string;
  label: string;
  pdbText: string;
  format: "pdb" | "cif";
  color?: number;
  visible: boolean;
}

export interface CompareViewProps {
  superpositionSlot: (props: { structures: SuperpositionStructure[] }) => React.ReactNode;
}

type RightTab = "matrix" | "radar" | "alignment";

const STATE_OPTIONS: Array<{ kind: StructureKind; label: string; title: string }> = [
  { kind: "predicted", label: "Holo", title: "Chai-1 Holo" },
  { kind: "apo", label: "Apo", title: "Chai-1 Apo (sans cible)" },
  { kind: "boltz2", label: "Boltz-2", title: "Boltz-2" },
  { kind: "md_holo", label: "MD Holo", title: "OpenMM MD Holo 310 K" },
  { kind: "md_apo", label: "MD Apo", title: "OpenMM MD Apo 310 K" },
  { kind: "scaffold", label: "Scaf", title: "Backbone BoltzGen initial" },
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

const AA_CLASS: Record<string, { label: string; tone: string }> = {
  A: { label: "Hydroph.", tone: "text-[var(--text-secondary)]" },
  V: { label: "Hydroph.", tone: "text-[var(--text-secondary)]" },
  I: { label: "Hydroph.", tone: "text-[var(--text-secondary)]" },
  L: { label: "Hydroph.", tone: "text-[var(--text-secondary)]" },
  M: { label: "Hydroph.", tone: "text-[var(--text-secondary)]" },
  F: { label: "Arom.", tone: "text-[var(--accent)]" },
  W: { label: "Arom.", tone: "text-[var(--accent)]" },
  Y: { label: "Arom.", tone: "text-[var(--accent)]" },
  S: { label: "Polaire", tone: "text-[var(--status-pass)]" },
  T: { label: "Polaire", tone: "text-[var(--status-pass)]" },
  N: { label: "Polaire", tone: "text-[var(--status-pass)]" },
  Q: { label: "Polaire", tone: "text-[var(--status-pass)]" },
  C: { label: "Thiol", tone: "text-[var(--status-warn)]" },
  D: { label: "Acide −", tone: "text-[var(--status-fail)]" },
  E: { label: "Acide −", tone: "text-[var(--status-fail)]" },
  K: { label: "Basique +", tone: "text-[#4b8bf5]" },
  R: { label: "Basique +", tone: "text-[#4b8bf5]" },
  H: { label: "Basique +", tone: "text-[#4b8bf5]" },
  G: { label: "Flexible", tone: "text-[var(--text-muted)]" },
  P: { label: "Rigide", tone: "text-[var(--text-muted)]" },
};

function shortVariantLabel(name: string, runId?: string | null): string {
  if (runId && name.startsWith(`${runId}_`)) return name.slice(runId.length + 1);
  const m = /(scaffold_\d+_seq_\d+)/i.exec(name);
  if (m) return m[1];
  return name.length > 24 ? `…${name.slice(-22)}` : name;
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
}: {
  candidates: VariantRow[];
  runId: string | null;
}) {
  const [viewMode, setViewMode] = React.useState<"mutations" | "full">("mutations");
  const [copiedMuts, setCopiedMuts] = React.useState(false);

  const refSeq = candidates[0]?.sequence ?? "";
  const maxLen = React.useMemo(
    () => Math.max(...candidates.map((c) => (c.sequence ?? "").length), 0),
    [candidates],
  );

  const mutatedPositions = React.useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < maxLen; i++) {
      const refAa = refSeq[i] ?? "-";
      const differs = candidates.slice(1).some((c) => (c.sequence?.[i] ?? "-") !== refAa);
      if (differs) out.push(i);
    }
    return out;
  }, [candidates, maxLen, refSeq]);

  const handleCopyMutations = async () => {
    const lines = candidates.slice(1).map((c, idx) => {
      const seq = c.sequence ?? "";
      const muts: string[] = [];
      for (let i = 0; i < maxLen; i++) {
        const a = refSeq[i] ?? "-";
        const b = seq[i] ?? "-";
        if (a !== b) muts.push(`${a}${i + 1}${b}`);
      }
      return `#${idx + 2} ${shortVariantLabel(c.variant_name, runId)} (${muts.length}): ${muts.join(", ") || "identique"}`;
    });
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedMuts(true);
      window.setTimeout(() => setCopiedMuts(false), 1600);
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

  const positions = Array.from({ length: maxLen }, (_, i) => i);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)]">
      {/* Sub-toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("mutations")}
              className={cn(
                "h-5 cursor-pointer rounded-[3px] px-2 text-[10.5px] font-medium transition-colors",
                viewMode === "mutations"
                  ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--accent)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
            >
              Mutations ({mutatedPositions.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode("full")}
              className={cn(
                "h-5 cursor-pointer rounded-[3px] px-2 text-[10.5px] font-medium transition-colors",
                viewMode === "full"
                  ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--accent)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
            >
              Séquence complète ({maxLen} AA)
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {candidates.slice(1).map((c, idx) => {
              const seq = c.sequence ?? "";
              let muts = 0;
              for (let i = 0; i < maxLen; i++) {
                if ((seq[i] ?? "-") !== (refSeq[i] ?? "-")) muts++;
              }
              const idPct = maxLen > 0 ? ((maxLen - muts) / maxLen) * 100 : 100;
              const tint = COMPARE_TINTS[(idx + 1) % COMPARE_TINTS.length].css;
              return (
                <span
                  key={c.variant_name}
                  className="font-mono-num flex items-center gap-1 text-[11px]"
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: tint }} />
                  <span className="text-[var(--text-muted)]">#{idx + 2}</span>
                  <span className="text-[var(--status-warn)]">{muts} mut.</span>
                  <span className="text-[var(--text-muted)]">({idPct.toFixed(1)}%)</span>
                </span>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopyMutations}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {copiedMuts ? (
            <>
              <Check className="h-3 w-3 text-[var(--status-pass)]" />
              <span>Copié</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copier mutations</span>
            </>
          )}
        </button>
      </div>

      {/* Body: Compact Mutations Table OR Full Alignment Ribbon */}
      {viewMode === "mutations" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          {mutatedPositions.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6 text-[12px] text-[var(--text-muted)]">
              Séquences 100 % identiques entre tous les candidats sélectionnés.
            </div>
          ) : (
            <table className="w-full border-collapse text-[12px]">
              <thead className="sticky top-0 z-10 bg-[var(--bg-subtle)]">
                <tr className="border-b border-[var(--border)] text-[11px] text-[var(--text-muted)]">
                  <th className="w-[68px] px-3 py-1.5 text-left font-medium">Pos.</th>
                  {candidates.map((c, idx) => (
                    <th key={c.variant_name} className="px-2.5 py-1.5 text-left font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: COMPARE_TINTS[idx % COMPARE_TINTS.length].css }}
                        />
                        <span className="font-mono-num text-[var(--text-primary)]">
                          #{idx + 1} {shortVariantLabel(c.variant_name, runId)}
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
                  return (
                    <tr
                      key={pos}
                      className="border-b border-[var(--border)]/60 hover:bg-[var(--bg-hover)]/45"
                    >
                      <td className="font-mono-num px-3 py-1.5 text-[11.5px] font-semibold text-[var(--text-muted)]">
                        {pos}
                      </td>
                      {candidates.map((c, idx) => {
                        const aa = c.sequence?.[posIdx] ?? "-";
                        const mutated = idx > 0 && aa !== refAa;
                        const meta = AA_CLASS[aa];
                        return (
                          <td key={c.variant_name} className="px-2.5 py-1.5">
                            {idx === 0 ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span className="font-mono-num inline-flex h-5 w-5 items-center justify-center rounded bg-[var(--bg-subtle)] text-[11.5px] font-semibold text-[var(--text-primary)]">
                                  {refAa}
                                </span>
                                {refMeta && (
                                  <span className={cn("text-[10.5px]", refMeta.tone)}>
                                    {refMeta.label}
                                  </span>
                                )}
                              </span>
                            ) : mutated ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span className="font-mono-num rounded bg-[var(--status-warn-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--status-warn)] ring-1 ring-[var(--status-warn)]/35">
                                  {refAa}
                                  {pos}
                                  {aa}
                                </span>
                                {meta && (
                                  <span className={cn("text-[10.5px]", meta.tone)}>
                                    {meta.label}
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span className="font-mono-num text-[11px] text-[var(--text-muted)]/60">
                                · ({aa})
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
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <div className="inline-block min-w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5">
            {/* Ruler row */}
            <div className="mb-1 flex items-center">
              <div className="sticky left-0 z-10 w-[148px] shrink-0 bg-[var(--bg-subtle)] pr-2 text-[10px] font-medium text-[var(--text-muted)]">
                Position
              </div>
              <div className="font-mono-num flex text-[10px] leading-none text-[var(--text-muted)]">
                {positions.map((i) => {
                  const pos = i + 1;
                  const showTick = pos === 1 || pos % 10 === 0;
                  return (
                    <span
                      key={pos}
                      className="inline-flex w-[11px] shrink-0 flex-col items-center select-none"
                    >
                      <span className="relative h-3 w-0">
                        {showTick && (
                          <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">
                            {pos}
                          </span>
                        )}
                      </span>
                      <span
                        className={cn(
                          "h-1.5 w-px",
                          pos % 10 === 0
                            ? "bg-[var(--border-strong)]"
                            : pos % 5 === 0
                              ? "bg-[var(--border)]"
                              : "bg-transparent",
                        )}
                      />
                    </span>
                  );
                })}
              </div>
            </div>

            {/* Candidate sequence rows */}
            <div className="space-y-1">
              {candidates.map((cand, idx) => {
                const seq = cand.sequence ?? "";
                const isRef = idx === 0;
                const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
                return (
                  <div key={cand.variant_name} className="flex items-center">
                    <div className="sticky left-0 z-10 flex w-[148px] shrink-0 items-center gap-1.5 bg-[var(--bg-subtle)] pr-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tint }}
                      />
                      <span
                        className="font-mono-num truncate text-[11px] font-medium text-[var(--text-primary)]"
                        title={cand.variant_name}
                      >
                        {shortVariantLabel(cand.variant_name, runId)}
                      </span>
                    </div>
                    <div className="font-mono-num flex text-[11px] leading-[18px]">
                      {positions.map((i) => {
                        const aa = seq[i] ?? "-";
                        const refAa = refSeq[i] ?? "-";
                        const mutated = !isRef && aa !== refAa;
                        return (
                          <span
                            key={i}
                            title={
                              mutated
                                ? `Pos ${i + 1}: ${refAa}${i + 1}${aa}`
                                : `Pos ${i + 1}: ${aa}`
                            }
                            className={cn(
                              "inline-flex w-[11px] shrink-0 items-center justify-center rounded-[2px]",
                              mutated
                                ? "bg-[var(--status-warn-soft)] font-semibold text-[var(--status-warn)] ring-1 ring-[var(--status-warn)]/40"
                                : isRef
                                  ? "text-[var(--text-secondary)]"
                                  : "text-[var(--text-muted)]/60",
                            )}
                          >
                            {mutated || isRef ? aa : "·"}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ComparativeMetricsMatrix({
  candidates,
  runId,
  rmsdByVariant,
  onPromoteRef,
}: {
  candidates: VariantRow[];
  runId: string | null;
  rmsdByVariant: Record<string, number | null>;
  onPromoteRef: (variantName: string) => void;
}) {
  const [onlyDiffs, setOnlyDiffs] = React.useState(false);
  const [metricFilter, setMetricFilter] = React.useState("");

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

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-surface)]">
      {/* Compact filter bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={metricFilter}
            onChange={(e) => setMetricFilter(e.target.value)}
            placeholder="Filtrer une métrique…"
            className="h-6 w-[180px] rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pr-6 pl-6 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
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
          onClick={() => setOnlyDiffs((v) => !v)}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] border px-2 text-[11px] font-medium transition-colors",
            onlyDiffs
              ? "border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)]"
              : "border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
          )}
        >
          <Filter className="h-3 w-3" />
          <span>Écarts uniquement</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-[12px]">
          <thead className="sticky top-0 z-10 bg-[var(--bg-subtle)]">
            <tr className="border-b border-[var(--border)]">
              <th className="w-[152px] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text-muted)]">
                Métrique
              </th>
              {candidates.map((c, idx) => {
                const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
                const caRmsd = rmsdByVariant[c.variant_name];
                return (
                  <th key={c.variant_name} className="min-w-[102px] px-2 py-2 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tint }}
                      />
                      <span
                        className="font-mono-num truncate text-[11px] font-semibold text-[var(--text-primary)]"
                        title={c.variant_name}
                      >
                        {shortVariantLabel(c.variant_name, runId)}
                      </span>
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={() => onPromoteRef(c.variant_name)}
                          title="Définir comme référence #1 (alignement & deltas)"
                          aria-label={`Définir ${c.variant_name} comme référence`}
                          className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                        >
                          <Crown className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[10px] font-normal text-[var(--text-muted)]">
                      {idx === 0 ? (
                        <span className="text-[var(--accent)] font-medium">Référence #1</span>
                      ) : (
                        <span className="font-mono-num">
                          {caRmsd != null ? `Cα ${caRmsd.toFixed(2)}Å` : "Δ vs #1"}
                        </span>
                      )}
                      {isPassed(c) ? (
                        <Badge tone="pass" className="px-1.5 py-0 text-[9px]">
                          PASS
                        </Badge>
                      ) : isValidated(c) ? (
                        <Badge tone="fail" className="px-1.5 py-0 text-[9px]">
                          FAIL
                        </Badge>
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
                    className="px-3 py-1 text-[10px] font-semibold text-[var(--text-muted)]"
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
                      <td className="px-3 text-[12px] text-[var(--text-secondary)]">
                        <span>{def.label}</span>
                        {def.unit && (
                          <span className="ml-1 text-[10px] text-[var(--text-muted)]">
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
                              "px-3 text-right",
                              isBest && "bg-[var(--status-pass-soft)]/55",
                            )}
                          >
                            <div className="font-mono-num flex items-baseline justify-end gap-1.5">
                              <span
                                className={cn(
                                  "text-[12px]",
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
                                    "text-[10px]",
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
  const [hiddenMap, setHiddenMap] = React.useState<Record<string, boolean>>({});
  const [pickerSearch, setPickerSearch] = React.useState("");
  const [rightTab, setRightTab] = React.useState<RightTab>("matrix");
  const [exporting, setExporting] = React.useState<string | null>(null);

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

  const rmsdByVariant = React.useMemo(() => {
    const map: Record<string, number | null> = {};
    candidates.forEach((c, idx) => {
      map[c.variant_name] = idx === 0 ? 0 : (structureQueries[idx]?.data?.ca_rmsd_a ?? null);
    });
    return map;
  }, [candidates, structureQueries]);

  const structures = React.useMemo<SuperpositionStructure[]>(() => {
    const list: SuperpositionStructure[] = [];
    candidates.forEach((c, idx) => {
      const q = structureQueries[idx];
      if (!q?.data?.pdb_text) return;
      const short = shortVariantLabel(c.variant_name, currentRunId);
      const rmsd = idx > 0 ? q.data.ca_rmsd_a : null;
      list.push({
        id: `${c.variant_name}:${stateKind}:${idx === 0 ? "ref" : refCandidateName ?? ""}`,
        label: rmsd != null ? `#${idx + 1} ${short} (${rmsd.toFixed(2)}Å)` : `#${idx + 1} ${short}`,
        pdbText: q.data.pdb_text,
        format: q.data.format,
        color: COMPARE_TINTS[idx % COMPARE_TINTS.length].hexNum,
        visible: !hiddenMap[c.variant_name],
      });
    });
    return list;
  }, [candidates, structureQueries, hiddenMap, currentRunId, stateKind, refCandidateName]);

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

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      <PanelHeader
        title="Comparateur"
        subtitle="Superposition 3D alignée Kabsch Cα, profil radar multi-objectifs & diff de mutations (2–4 candidats)"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={currentRunId ?? ""}
              onChange={(e) => setCurrentRunId(e.target.value || null)}
              aria-label="Run pour comparaison"
              className="font-mono-num h-[var(--control-height)] max-w-[230px] truncate whitespace-nowrap rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            >
              {runs.length === 0 && <option value="">Aucun run</option>}
              {runs.map((r) => (
                <option key={r.run_id} value={r.run_id}>
                  {r.run_id}
                </option>
              ))}
            </select>

            <Popover.Root>
              <Popover.Trigger asChild>
                <Button size="sm" variant="primary" disabled={allRows.length === 0}>
                  <Plus className="h-3.5 w-3.5" />
                  Candidats ({compareSelection.length}/4)
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 flex max-h-[420px] w-[310px] flex-col rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  <div className="space-y-2 border-b border-[var(--border)] p-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        value={pickerSearch}
                        onChange={(e) => setPickerSearch(e.target.value)}
                        placeholder="Filtrer un variant..."
                        className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pr-2 pl-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => pickTopByMetric("score")}
                        className="cursor-pointer rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        Top-3 Score
                      </button>
                      {hasSwitchData && (
                        <button
                          type="button"
                          onClick={() => pickTopByMetric("switch")}
                          className="cursor-pointer rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          Top-3 Switch
                        </button>
                      )}
                      {hasBoltz2Data && (
                        <button
                          type="button"
                          onClick={() => pickTopByMetric("boltz2")}
                          className="cursor-pointer rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          Top-3 Boltz-2
                        </button>
                      )}
                      {hasMdData && (
                        <button
                          type="button"
                          onClick={() => pickTopByMetric("md")}
                          className="cursor-pointer rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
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
                          onClick={() => toggleCompareVariant(r.variant_name)}
                          className={cn(
                            "flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-45",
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
                              <span className="font-mono-num text-[10.5px] text-[var(--text-muted)]">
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
                  <Button size="sm" variant="secondary" disabled={exporting !== null}>
                    {exporting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>Exporter</span>
                    <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 w-[210px] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-[12px] text-[var(--text-primary)]"
                    style={{ boxShadow: "var(--shadow-popover)" }}
                  >
                    <button
                      type="button"
                      onClick={() => handleExportCompare("markdown")}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>Rapport Markdown (.md)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportCompare("csv")}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <span>Tableau CSV comparatif</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportCompare("fasta")}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <Dna className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <span>Séquences FASTA</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportCompare("pdb_zip")}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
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
                variant="subtle"
                onClick={() => {
                  clearCompareSelection();
                  setHiddenMap({});
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Vider
              </Button>
            )}
          </div>
        }
      />

      {/* Selected Candidate Chips + 3D State Switcher */}
      {candidates.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {candidates.map((c, idx) => {
              const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
              const visible = !hiddenMap[c.variant_name];
              const rmsd = rmsdByVariant[c.variant_name];
              return (
                <div
                  key={c.variant_name}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] py-0.5 pr-1.5 pl-2 text-[11px] transition-opacity",
                    !visible && "opacity-50",
                  )}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tint }}
                  />
                  <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                    #{idx + 1}
                  </span>
                  <span
                    className="font-mono-num font-medium text-[var(--text-primary)]"
                    title={c.variant_name}
                  >
                    {shortVariantLabel(c.variant_name, currentRunId)}
                  </span>
                  {idx === 0 ? (
                    <span className="rounded bg-[var(--accent-soft)] px-1 text-[9.5px] font-medium text-[var(--accent)]">
                      Réf.
                    </span>
                  ) : rmsd != null ? (
                    <span
                      title="Cα RMSD Kabsch par rapport au candidat #1"
                      className="font-mono-num rounded bg-[var(--bg-surface)] px-1 text-[9.5px] text-[var(--text-secondary)]"
                    >
                      {rmsd.toFixed(2)}Å
                    </span>
                  ) : null}

                  {idx > 0 && (
                    <button
                      type="button"
                      onClick={() => handlePromoteRef(c.variant_name)}
                      className="cursor-pointer rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                      title="Définir comme référence #1"
                      aria-label={`Définir ${c.variant_name} comme référence`}
                    >
                      <Crown className="h-3 w-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => toggleVisibility(c.variant_name)}
                    className="cursor-pointer rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    title={visible ? "Masquer en 3D" : "Afficher en 3D"}
                    aria-label={visible ? `Masquer ${c.variant_name}` : `Afficher ${c.variant_name}`}
                  >
                    {visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleCompareVariant(c.variant_name)}
                    className="cursor-pointer rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-fail)]"
                    title="Retirer"
                    aria-label={`Retirer ${c.variant_name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
            {loadingStructures && (
              <span className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                Alignement Kabsch…
              </span>
            )}
          </div>

          {/* Conformation State Switcher for 3D Superposition */}
          <div className="flex items-center gap-1.5">
            <span className="hidden text-[10.5px] text-[var(--text-muted)] xl:inline">État 3D</span>
            <div className="flex items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
              {STATE_OPTIONS.map((opt) => {
                const active = stateKind === opt.kind;
                return (
                  <button
                    key={opt.kind}
                    type="button"
                    title={opt.title}
                    onClick={() => setStateKind(opt.kind)}
                    className={cn(
                      "h-5 cursor-pointer rounded-[3px] px-2 text-[10.5px] font-medium transition-colors",
                      active
                        ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--accent)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {detailQuery.isLoading ? (
          <div className="grid h-full grid-cols-1 gap-4 p-4 lg:grid-cols-2">
            <Skeleton className="h-full w-full" />
            <Skeleton className="h-full w-full" />
          </div>
        ) : candidates.length < 2 ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--accent)]">
              <GitCompareArrows className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Sélectionnez au moins 2 candidats à comparer
              </h2>
              <p className="mt-1 max-w-md text-[12px] text-[var(--text-muted)]">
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
          <PanelGroup direction="horizontal" autoSaveId="optobind-compare-h-v2">
            {/* Left: Single-Instance Mol* Kabsch-Aligned Superposition */}
            <Panel defaultSize={46} minSize={28}>
              <div className="relative flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] p-2">
                {missingStateCount > 0 && !loadingStructures && (
                  <div className="mb-1.5 shrink-0 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/35 bg-[var(--status-warn-soft)] px-2.5 py-1 text-[11px] text-[var(--status-warn)]">
                    {missingStateCount} candidat(s) ne possèdent pas de fichier «{" "}
                    {STATE_OPTIONS.find((o) => o.kind === stateKind)?.title ?? stateKind} » dans ce run.
                  </div>
                )}
                <div className="min-h-0 flex-1">{superpositionSlot({ structures })}</div>
              </div>
            </Panel>

            <PanelResizeHandle />

            {/* Right: Matrix, Multi-Objective Radar & Mutation Alignment */}
            <Panel defaultSize={54} minSize={32}>
              <div className="flex h-full min-h-0 flex-col border-l border-[var(--border)] bg-[var(--bg-surface)]">
                <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-3 py-1.5">
                  <div className="flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
                    {(
                      [
                        { id: "matrix", label: "Matrice", icon: Table2 },
                        { id: "radar", label: "Profil Radar", icon: Radar },
                        { id: "alignment", label: "Mutations & Séq.", icon: Dna },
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
                            "relative inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[4px] px-2.5 text-[11px] font-medium transition-colors",
                            active
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                          )}
                        >
                          {active && (
                            <motion.span
                              layoutId="compare-right-tab"
                              transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                              className="absolute inset-0 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)]"
                            />
                          )}
                          <Icon
                            className={cn(
                              "relative z-10 h-3 w-3",
                              active && "text-[var(--accent)]",
                            )}
                          />
                          <span className="relative z-10">{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <span className="font-mono-num shrink-0 whitespace-nowrap pr-1 text-[11px] text-[var(--text-muted)]">
                    Kabsch Cα
                  </span>
                </div>

                {rightTab === "matrix" ? (
                  <ComparativeMetricsMatrix
                    candidates={candidates}
                    runId={currentRunId}
                    rmsdByVariant={rmsdByVariant}
                    onPromoteRef={handlePromoteRef}
                  />
                ) : rightTab === "radar" ? (
                  <CompareRadarChart candidates={candidates} runId={currentRunId} />
                ) : (
                  <SequenceAlignmentDiff candidates={candidates} runId={currentRunId} />
                )}
              </div>
            </Panel>
          </PanelGroup>
        )}
      </div>
    </div>
  );
}
