import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  Eye,
  EyeOff,
  GitCompareArrows,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { api } from "@/api/client";
import type { VariantRow } from "@/api/types";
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
      "md_holo_prot_rmsd_a",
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

function SequenceAlignmentDiff({ candidates }: { candidates: VariantRow[] }) {
  const refSeq = candidates[0]?.sequence ?? "";
  const maxLen = React.useMemo(
    () => Math.max(...candidates.map((c) => (c.sequence ?? "").length), 0),
    [candidates],
  );

  if (maxLen === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-[12px] text-[var(--text-muted)]">
        Séquences indisponibles pour ces candidats.
      </div>
    );
  }

  // Ruler positions: show index every 10 residues
  const positions = Array.from({ length: maxLen }, (_, i) => i);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2 text-[11px]">
        <span className="font-medium text-[var(--text-secondary)]">
          Alignement de séquence (référence : Candidat #1)
        </span>
        <div className="flex flex-wrap items-center gap-3">
          {candidates.slice(1).map((c, idx) => {
            const seq = c.sequence ?? "";
            let muts = 0;
            const len = Math.max(refSeq.length, seq.length);
            for (let i = 0; i < len; i++) {
              if ((seq[i] ?? "-") !== (refSeq[i] ?? "-")) muts++;
            }
            const idPct = len > 0 ? ((len - muts) / len) * 100 : 100;
            const tint = COMPARE_TINTS[(idx + 1) % COMPARE_TINTS.length].css;
            return (
              <span key={c.variant_name} className="font-mono-num flex items-center gap-1.5 text-[11px]">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: tint }} />
                <span className="text-[var(--text-muted)]">#{idx + 2}</span>
                <span className="text-[var(--status-warn)]">{muts} mut.</span>
                <span className="text-[var(--text-muted)]">({idPct.toFixed(1)}% id.)</span>
              </span>
            );
          })}
        </div>
      </div>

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
                      {shortVariantLabel(cand.variant_name)}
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
    </div>
  );
}

function shortVariantLabel(name: string): string {
  const m = /(scaffold_\d+_seq_\d+)/i.exec(name);
  if (m) return m[1];
  return name.length > 24 ? `…${name.slice(-22)}` : name;
}

function ComparativeMetricsMatrix({ candidates }: { candidates: VariantRow[] }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-surface)]">
      <table className="w-full border-collapse text-[12px]">
        <thead className="sticky top-0 z-10 bg-[var(--bg-subtle)]">
          <tr className="border-b border-[var(--border)]">
            <th className="w-[180px] px-3 py-2 text-left text-[11px] font-medium text-[var(--text-muted)]">
              Métrique
            </th>
            {candidates.map((c, idx) => {
              const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
              return (
                <th key={c.variant_name} className="min-w-[116px] px-2.5 py-2 text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: tint }} />
                    <span
                      className="font-mono-num truncate text-[11px] font-semibold text-[var(--text-primary)]"
                      title={c.variant_name}
                    >
                      {shortVariantLabel(c.variant_name)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] font-normal text-[var(--text-muted)]">
                    <span>{idx === 0 ? "Référence" : `Δ vs #1`}</span>
                    {isPassed(c) ? (
                      <Badge tone="pass" className="px-1.5 py-0 text-[9px]">PASS</Badge>
                    ) : isValidated(c) ? (
                      <Badge tone="fail" className="px-1.5 py-0 text-[9px]">FAIL</Badge>
                    ) : null}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {COMPARE_METRIC_GROUPS.map((grp) => (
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
                        <span className="ml-1 text-[10px] text-[var(--text-muted)]">({def.unit})</span>
                      )}
                    </td>
                    {candidates.map((c, idx) => {
                      const val = rawNums[idx];
                      const display = formatMetricValue(def, c[key]);
                      const isBest = best !== null && val !== null && Math.abs(val - best) < 1e-6;
                      const delta = idx > 0 ? formatDelta(val, refNum, decimals) : null;
                      const deltaNum = idx > 0 && val !== null && refNum !== null ? val - refNum : null;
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
        </tbody>
      </table>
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

  const [hiddenMap, setHiddenMap] = React.useState<Record<string, boolean>>({});
  const [pickerSearch, setPickerSearch] = React.useState("");
  const [rightTab, setRightTab] = React.useState<"matrix" | "alignment">("matrix");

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

  // Load PDB texts in parallel for active candidates (single Mol* instance superposition)
  const structureQueries = useQueries({
    queries: candidates.map((c) => ({
      queryKey: ["structure", currentRunId, c.variant_name, "predicted", mockMode],
      queryFn: () => api.getStructure(currentRunId!, c.variant_name, "predicted"),
      enabled: Boolean(currentRunId),
      staleTime: 60_000,
    })),
  });

  const structures = React.useMemo<SuperpositionStructure[]>(() => {
    const list: SuperpositionStructure[] = [];
    candidates.forEach((c, idx) => {
      const q = structureQueries[idx];
      if (!q?.data?.pdb_text) return;
      list.push({
        id: c.variant_name,
        label: c.variant_name,
        pdbText: q.data.pdb_text,
        format: q.data.format,
        color: COMPARE_TINTS[idx % COMPARE_TINTS.length].hexNum,
        visible: !hiddenMap[c.variant_name],
      });
    });
    return list;
  }, [candidates, structureQueries, hiddenMap]);

  const loadingStructures = structureQueries.some((q) => q.isLoading);

  const handleCompareTop3 = () => {
    if (allRows.length === 0) return;
    const ranked = [...allRows]
      .filter((r) => isValidated(r))
      .sort((a, b) => {
        const pa = Number(isPassed(a));
        const pb = Number(isPassed(b));
        if (pa !== pb) return pb - pa;
        return (parseNum(b.composite_score) ?? -1) - (parseNum(a.composite_score) ?? -1);
      });
    const pick = (ranked.length >= 2 ? ranked : allRows).slice(0, 3).map((r) => r.variant_name);
    setCompareSelection(pick);
    setHiddenMap({});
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

  const runs = runsQuery.data ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      <PanelHeader
        title="Comparateur"
        subtitle="Superposition 3D unique, alignement différentiel et matrice de métriques (2–4 candidats)"
        actions={
          <>
            <select
              value={currentRunId ?? ""}
              onChange={(e) => setCurrentRunId(e.target.value || null)}
              aria-label="Run pour comparaison"
              className="font-mono-num h-[var(--control-height)] max-w-[220px] rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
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
                  Ajouter ({compareSelection.length}/4)
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 flex max-h-[380px] w-[290px] flex-col rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
                  style={{ boxShadow: "var(--shadow-popover)" }}
                >
                  <div className="border-b border-[var(--border)] p-2">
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
                            "flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-[12px] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45",
                            selected
                              ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                              : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]",
                          )}
                        >
                          <span className="font-mono-num truncate font-medium">
                            {r.variant_name}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {score !== null && (
                              <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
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
          </>
        }
      />

      {/* Selected Candidate Chips with color tint, visibility toggle & remove */}
      {candidates.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-4 py-2">
          {candidates.map((c, idx) => {
            const tint = COMPARE_TINTS[idx % COMPARE_TINTS.length].css;
            const visible = !hiddenMap[c.variant_name];
            return (
              <div
                key={c.variant_name}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] py-0.5 pr-1.5 pl-2 text-[11px] transition-opacity",
                  !visible && "opacity-55",
                )}
              >
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: tint }} />
                <span className="font-mono-num text-[10px] text-[var(--text-muted)]">#{idx + 1}</span>
                <span className="font-mono-num font-medium text-[var(--text-primary)]">
                  {c.variant_name}
                </span>
                <button
                  type="button"
                  onClick={() => toggleVisibility(c.variant_name)}
                  className="ml-0.5 rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  title={visible ? "Masquer en 3D" : "Afficher en 3D"}
                  aria-label={visible ? `Masquer ${c.variant_name}` : `Afficher ${c.variant_name}`}
                >
                  {visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                </button>
                <button
                  type="button"
                  onClick={() => toggleCompareVariant(c.variant_name)}
                  className="rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-fail)] cursor-pointer"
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
              <Loader2 className="h-3 w-3 animate-spin" />
              Chargement structures 3D...
            </span>
          )}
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
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--accent)]">
              <GitCompareArrows className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Sélectionnez au moins 2 candidats
              </h2>
              <p className="mt-1 max-w-md text-[12px] text-[var(--text-muted)]">
                Cochez jusqu'à 4 designs dans l'Explorateur ou utilisez le sélecteur ci-dessus pour
                superposer leurs structures 3D et comparer leurs mutations et métriques.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="primary" onClick={handleCompareTop3} disabled={allRows.length < 2}>
                <Sparkles className="h-3.5 w-3.5" />
                Comparer le Top-3 du run
              </Button>
            </div>
          </div>
        ) : (
          <PanelGroup direction="horizontal" autoSaveId="optobind-compare-h">
            {/* Left: Single-Instance Mol* Superposition */}
            <Panel defaultSize={46} minSize={28}>
              <div className="relative h-full min-h-0 bg-[var(--bg-canvas)]">
                {superpositionSlot({ structures })}
                <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap gap-1.5">
                  {structures.map((s, idx) => (
                    <span
                      key={s.id}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-mono-num text-[var(--text-primary)]",
                        !s.visible && "opacity-45",
                      )}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: COMPARE_TINTS[idx % COMPARE_TINTS.length].css }}
                      />
                      {s.label}
                    </span>
                  ))}
                </div>
              </div>
            </Panel>

            <PanelResizeHandle />

            {/* Right: Matrix & Sequence Alignment Diff */}
            <Panel defaultSize={54} minSize={32}>
              <div className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)]">
                <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-3 py-1.5">
                  <div className="flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setRightTab("matrix")}
                      className={cn(
                        "h-6 rounded-[4px] px-2.5 text-[11px] font-medium transition-colors cursor-pointer",
                        rightTab === "matrix"
                          ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                      )}
                    >
                      Matrice des métriques
                    </button>
                    <button
                      type="button"
                      onClick={() => setRightTab("alignment")}
                      className={cn(
                        "h-6 rounded-[4px] px-2.5 text-[11px] font-medium transition-colors cursor-pointer",
                        rightTab === "alignment"
                          ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
                      )}
                    >
                      Alignement séquences (Diff)
                    </button>
                  </div>
                  <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                    {candidates.length} candidats
                  </span>
                </div>

                {rightTab === "matrix" ? (
                  <ComparativeMetricsMatrix candidates={candidates} />
                ) : (
                  <SequenceAlignmentDiff candidates={candidates} />
                )}
              </div>
            </Panel>
          </PanelGroup>
        )}
      </div>
    </div>
  );
}
