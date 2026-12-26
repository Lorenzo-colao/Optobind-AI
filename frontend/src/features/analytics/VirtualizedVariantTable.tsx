import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  Columns3,
  GitCompareArrows,
  Search,
  X,
} from "lucide-react";
import type { VariantRow } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { cn } from "@/ui/design-system";
import {
  COMPARE_TINTS,
  METRIC_CATALOG,
  METRIC_GROUPS,
  formatMetricValue,
  isPassed,
  isValidated,
  parseNum,
  type MetricDef,
} from "./metrics";

export interface VirtualizedVariantTableProps {
  runId: string;
  rows: VariantRow[];
  className?: string;
  onRowDoubleClick?: (variant: VariantRow) => void;
  /** Optional left-side controls injected into the single unified table header (e.g. search & filters) */
  toolbarLeft?: React.ReactNode;
}

type ColumnPresetId = "essential" | "compact" | "switch" | "boltz2" | "md" | "biophysics" | "custom";

const ESSENTIAL_COLUMNS: string[] = [
  "variant_name",
  "passed",
  "composite_score",
  "plddt_mean",
  "motif_rmsd_angstrom",
  "allosteric_switch_score",
  "boltz2_consensus_score",
  "md_stability_score",
  "iptm",
  "rmsd_angstrom",
];

const COMPACT_COLUMNS: string[] = [
  "variant_name",
  "passed",
  "composite_score",
  "plddt_mean",
  "motif_rmsd_angstrom",
];

const COLUMN_PRESETS: Array<{ id: Exclude<ColumnPresetId, "custom">; label: string; cols: string[] }> = [
  {
    id: "essential",
    label: "Essentiel",
    cols: ESSENTIAL_COLUMNS,
  },
  {
    id: "compact",
    label: "Compact",
    cols: COMPACT_COLUMNS,
  },
  {
    id: "switch",
    label: "Switch",
    cols: [
      "variant_name",
      "passed",
      "allosteric_switch_score",
      "holo_apo_pocket_rmsd",
      "delta_burial_pct",
      "delta_photophysics_on_off",
      "delta_iptm_on_off",
      "apo_plddt",
      "apo_photophysics_score",
      "selectivity_margin",
    ],
  },
  {
    id: "boltz2",
    label: "Boltz-2",
    cols: [
      "variant_name",
      "passed",
      "boltz2_consensus_score",
      "boltz2_bind_prob",
      "boltz2_kd_um",
      "boltz2_delta_g_kcal",
      "boltz2_ligand_shift_a",
      "boltz2_metal_shift_a",
      "boltz2_chai_rmsd",
      "boltz2_plddt",
    ],
  },
  {
    id: "md",
    label: "MD",
    cols: [
      "variant_name",
      "passed",
      "md_stability_score",
      "md_holo_lig_rmsd_a",
      "md_apo_lig_rmsd_a",
      "md_holo_prot_rmsd_a",
      "md_holo_photo_mean",
      "plddt_mean",
      "allosteric_switch_score",
    ],
  },
  {
    id: "biophysics",
    label: "Biophys.",
    cols: [
      "variant_name",
      "passed",
      "composite_score",
      "solubility_percent",
      "n_steric_clashes",
      "n_liabilities",
      "n_buns",
      "n_interface_hbonds",
      "ligand_burial_pct",
      "photophysics_score",
      "gravy",
      "pi",
    ],
  },
];

function buildVisibilityFromList(cols: string[]): VisibilityState {
  const set = new Set(cols);
  return Object.fromEntries(METRIC_CATALOG.map((m) => [m.key, set.has(m.key)]));
}

const DEFAULT_VISIBILITY: VisibilityState = buildVisibilityFromList(ESSENTIAL_COLUMNS);

function shortVariantLabel(variantName: string, runId?: string): string {
  if (runId && variantName.startsWith(`${runId}_`)) {
    return variantName.slice(runId.length + 1);
  }
  const idx = variantName.indexOf("scaffold_");
  if (idx > 0) return variantName.slice(idx);
  return variantName;
}

function getColumnWidth(def: MetricDef): number {
  if (def.key === "variant_name") return 176;
  if (def.key === "passed") return 60;
  if (def.key === "composite_score") return 74;
  if (def.key === "plddt_mean") return 70;
  if (def.key === "motif_rmsd_angstrom") return 72;
  if (def.key === "allosteric_switch_score") return 72;
  if (def.key === "boltz2_consensus_score") return 78;
  if (def.key === "md_stability_score") return 80;
  if (def.key === "iptm") return 66;
  if (def.key === "rmsd_angstrom") return 68;
  if (def.key === "sequence") return 220;
  if (def.key.endsWith("_details") || def.key === "fail_reasons") return 170;
  if (def.key.endsWith("_pdb") || def.key === "fasta_path") return 180;
  if (def.kind === "number") return 80;
  return 110;
}

export function VirtualizedVariantTable({
  runId,
  rows,
  className,
  onRowDoubleClick,
  toolbarLeft,
}: VirtualizedVariantTableProps) {
  const density = useStudioStore((s) => s.density);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const selectedVariantId = useStudioStore((s) => s.selectedVariantId);
  const setSelectedVariantId = useStudioStore((s) => s.setSelectedVariantId);
  const compareSelection = useStudioStore((s) => s.compareSelection);
  const toggleCompareVariant = useStudioStore((s) => s.toggleCompareVariant);
  const clearCompareSelection = useStudioStore((s) => s.clearCompareSelection);

  const [sorting, setSorting] = React.useState<SortingState>([
    { id: "composite_score", desc: true },
  ]);
  const [activePreset, setActivePreset] = React.useState<ColumnPresetId>("essential");
  const [columnVisibility, setColumnVisibility] =
    React.useState<VisibilityState>(DEFAULT_VISIBILITY);
  const [colSearch, setColSearch] = React.useState("");

  const scrollParentRef = React.useRef<HTMLDivElement | null>(null);
  const [hasRightOverflow, setHasRightOverflow] = React.useState(false);

  React.useEffect(() => {
    const el = scrollParentRef.current;
    if (!el) return;
    const sync = () => {
      setHasRightOverflow(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      ro?.disconnect();
    };
  }, [columnVisibility, rows.length]);

  const rowHeight = density === "compact" ? 26 : 34;

  const compareColorMap = React.useMemo(() => {
    const map = new Map<string, string>();
    compareSelection.forEach((name, idx) => {
      map.set(name, COMPARE_TINTS[idx % COMPARE_TINTS.length].css);
    });
    return map;
  }, [compareSelection]);

  const applyPreset = (presetId: Exclude<ColumnPresetId, "custom">) => {
    const p = COLUMN_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setActivePreset(presetId);
    setColumnVisibility(buildVisibilityFromList(p.cols));
  };

  const columns = React.useMemo<ColumnDef<VariantRow>[]>(() => {
    const rankCol: ColumnDef<VariantRow> = {
      id: "_rank",
      header: () => <span className="text-[11px] text-[var(--text-muted)]">#</span>,
      size: 26,
      enableSorting: false,
      enableHiding: false,
      cell: ({ row, table: tbl }) => {
        const idx = tbl.getRowModel().rows.findIndex((r) => r.id === row.id);
        return (
          <span className="font-mono-num block w-full text-right text-[11px] text-[var(--text-muted)]">
            {idx >= 0 ? idx + 1 : ""}
          </span>
        );
      },
    };

    const compareCol: ColumnDef<VariantRow> = {
      id: "_compare",
      header: () => <span className="sr-only">Comparer</span>,
      size: 24,
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => {
        const name = row.original.variant_name;
        const checked = compareSelection.includes(name);
        const disabled = !checked && compareSelection.length >= 4;
        const dotColor = compareColorMap.get(name);
        return (
          <div
            className="flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => toggleCompareVariant(name)}
              title={
                disabled
                  ? "Maximum 4 candidats en comparaison"
                  : checked
                    ? "Retirer de la comparaison"
                    : "Ajouter à la comparaison (max 4)"
              }
              aria-label={`Comparer ${name}`}
              className="h-3.5 w-3.5 cursor-pointer rounded accent-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
              style={dotColor ? { accentColor: dotColor } : undefined}
            />
          </div>
        );
      },
    };

    const metricCols: ColumnDef<VariantRow>[] = METRIC_CATALOG.map((def) => {
      const col: ColumnDef<VariantRow> = {
        id: def.key,
        accessorFn: (r) => r[def.key],
        header: () => (
          <span className="truncate" title={`${def.label}${def.unit ? ` (${def.unit})` : ""}`}>
            {def.key === "passed" ? "État" : (def.shortLabel ?? def.label)}
          </span>
        ),
        size: getColumnWidth(def),
        enableHiding: def.key !== "variant_name",
        sortingFn:
          def.kind === "number"
            ? (rowA, rowB, colId) => {
                const a = parseNum(rowA.original[colId]);
                const b = parseNum(rowB.original[colId]);
                const aValid = a !== null && !(colId.includes("rmsd") && a >= 90);
                const bValid = b !== null && !(colId.includes("rmsd") && b >= 90);
                if (!aValid && !bValid) return 0;
                if (!aValid) return -1;
                if (!bValid) return 1;
                return a - b;
              }
            : def.kind === "boolean"
              ? (rowA, rowB) => Number(isPassed(rowA.original)) - Number(isPassed(rowB.original))
              : "alphanumeric",
        cell: ({ row }) => {
          const r = row.original;
          const val = r[def.key];

          if (def.key === "variant_name") {
            const dotColor = compareColorMap.get(r.variant_name);
            const hasApo = Boolean(r.has_apo_pdb) || parseNum(r.allosteric_switch_score) !== null;
            const hasB2 = Boolean(r.has_boltz2_pdb) || parseNum(r.boltz2_bind_prob) !== null;
            const hasMd = Boolean(r.has_md_holo_pdb) || parseNum(r.md_stability_score) !== null;
            const stagesTooltip = [
              r.variant_name,
              hasApo ? "Apo/Switch" : null,
              hasB2 ? "Boltz-2" : null,
              hasMd ? "MD 310 K" : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <div className="flex w-full min-w-0 items-center justify-between gap-1.5" title={stagesTooltip}>
                <div className="flex min-w-0 items-center gap-1.5">
                  {dotColor && (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                      title="Sélectionné pour comparaison"
                    />
                  )}
                  <span className="font-mono-num truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                    {shortVariantLabel(r.variant_name, runId)}
                  </span>
                </div>
                {hasMd && (
                  <span
                    className="font-mono-num shrink-0 rounded-[4px] border border-[var(--accent)]/35 px-1 py-0.5 text-[9px] leading-none font-semibold tracking-[0.03em] text-[var(--accent)]"
                    title="Trajectoire MD OpenMM 310 K disponible"
                  >
                    MD
                  </span>
                )}
              </div>
            );
          }

          if (def.key === "passed") {
            const passed = isPassed(r);
            const validated = isValidated(r);
            if (passed) {
              return (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.02em] text-[var(--status-pass)]">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-pass)] shadow-[0_0_6px_var(--status-pass)]" />
                  <span>PASS</span>
                </span>
              );
            }
            if (validated) {
              return (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium tracking-[0.02em] text-[var(--status-fail)]/85">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-fail)]/85" />
                  <span>FAIL</span>
                </span>
              );
            }
            return (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-[var(--text-muted)]/60" />
                <span>Pend.</span>
              </span>
            );
          }

          if (def.key === "composite_score") {
            const n = parseNum(val);
            const txt = formatMetricValue(def, val);
            const pct = n !== null ? Math.max(0, Math.min(100, n)) : 0;
            const passed = isPassed(r);
            return (
              <div className="flex w-full flex-col items-end justify-center gap-1">
                <span
                  className={cn(
                    "font-mono-num text-[12px] leading-none font-semibold",
                    txt === "—" ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]",
                  )}
                >
                  {txt}
                </span>
                {n !== null && n > 0 && (
                  <span className="block h-[2px] w-full overflow-hidden rounded-full bg-[var(--border-strong)]/55">
                    <span
                      className={cn(
                        "block h-full rounded-full transition-[width] duration-200",
                        passed ? "bg-[var(--status-pass)]" : "bg-[var(--accent)]",
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </span>
                )}
              </div>
            );
          }

          if (def.key === "plddt_mean") {
            const n = parseNum(val);
            const txt = formatMetricValue(def, val);
            if (txt === "—" || n === null) {
              return (
                <span className="font-mono-num block w-full text-right text-[12px] text-[var(--text-muted)]">
                  —
                </span>
              );
            }
            return (
              <div className="flex w-full items-center justify-end gap-1.5">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: plddtColor(n) }}
                />
                <span className="font-mono-num text-[12px] text-[var(--text-primary)]">{txt}</span>
              </div>
            );
          }

          if (def.kind === "number") {
            const n = parseNum(val);
            const txt = formatMetricValue(def, val);
            const isDim = txt === "—";
            let semanticCls = "text-[var(--text-secondary)]";
            if (!isDim && n !== null) {
              if (def.key === "motif_rmsd_angstrom") {
                semanticCls =
                  n <= 1.5 ? "text-[var(--status-pass)]" : n > 2.5 ? "text-[var(--status-fail)]" : semanticCls;
              } else if (def.key === "allosteric_switch_score") {
                semanticCls = n >= 20 ? "text-[var(--status-pass)]" : semanticCls;
              } else if (def.key === "boltz2_bind_prob") {
                semanticCls = n >= 0.45 ? "text-[var(--status-pass)]" : semanticCls;
              } else if (def.key === "md_holo_lig_rmsd_a") {
                semanticCls =
                  n <= 3.5 ? "text-[var(--status-pass)]" : "text-[var(--status-fail)]";
              } else if (def.key === "delta_photophysics_on_off") {
                semanticCls =
                  n > 0 ? "text-[var(--status-pass)]" : n < -5 ? "text-[var(--status-fail)]" : semanticCls;
              }
            }
            return (
              <span
                className={cn(
                  "font-mono-num block w-full truncate text-right text-[12px]",
                  isDim ? "text-[var(--text-muted)]" : semanticCls,
                )}
              >
                {txt}
              </span>
            );
          }

          const str = formatMetricValue(def, val);
          return (
            <span
              className={cn(
                "block truncate text-[12px]",
                def.key === "sequence" && "font-mono-num text-[11px]",
                str === "—" ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]",
              )}
              title={str !== "—" ? str : undefined}
            >
              {str}
            </span>
          );
        },
      };
      return col;
    });

    return [rankCol, compareCol, ...metricCols];
  }, [compareSelection, compareColorMap, toggleCompareVariant, runId]);

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, columnVisibility },
    onSortingChange: setSorting,
    onColumnVisibilityChange: (updater) => {
      setActivePreset("custom");
      setColumnVisibility(updater);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const visibleLeafColumns = table.getVisibleLeafColumns();
  const totalWidth = React.useMemo(
    () => visibleLeafColumns.reduce((acc, col) => acc + col.getSize(), 0),
    [visibleLeafColumns],
  );

  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => rowHeight,
    overscan: 14,
  });

  React.useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

  // Keep selected row visible when navigating via keyboard or scatter click
  React.useEffect(() => {
    if (!selectedVariantId) return;
    const idx = tableRows.findIndex((r) => r.original.variant_name === selectedVariantId);
    if (idx >= 0) {
      rowVirtualizer.scrollToIndex(idx, { align: "auto" });
    }
  }, [selectedVariantId, tableRows, rowVirtualizer]);

  const visibleCount = Object.values(columnVisibility).filter(Boolean).length;

  const groupedCatalog = React.useMemo(() => {
    const q = colSearch.trim().toLowerCase();
    return METRIC_GROUPS.map((group) => ({
      group,
      items: METRIC_CATALOG.filter((m) => {
        if (m.group !== group) return false;
        if (!q) return true;
        return (
          m.label.toLowerCase().includes(q) ||
          m.key.toLowerCase().includes(q) ||
          (m.shortLabel?.toLowerCase().includes(q) ?? false)
        );
      }),
    })).filter((g) => g.items.length > 0);
  }, [colSearch]);

  return (
    <div className={cn("flex h-full min-h-0 flex-col bg-[var(--bg-surface)]", className)}>
      {/* ONE unified 40px single-row table header: Search/Filters on left + compact Columns picker on right */}
      <div className="flex h-[40px] shrink-0 items-center justify-between gap-1.5 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {toolbarLeft}

          {compareSelection.length > 0 && (
            <div className="flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--accent)]/35 bg-[var(--accent-soft)] py-0.5 pr-1 pl-1.5 text-[10.5px] text-[var(--accent)]">
              <GitCompareArrows className="h-3 w-3" />
              <span className="font-mono-num font-medium">{compareSelection.length}/4</span>
              {compareSelection.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setActiveView("compare")}
                  className="ml-0.5 inline-flex cursor-pointer items-center gap-0.5 rounded-[4px] bg-[var(--accent-solid)] px-1.5 py-0.5 text-[10px] leading-none font-medium text-white hover:bg-[var(--accent-hover)]"
                >
                  <span className="hidden 2xl:inline">Comparer</span>
                  <ArrowRight className="h-2.5 w-2.5" />
                </button>
              )}
              <button
                type="button"
                onClick={clearCompareSelection}
                className="cursor-pointer rounded p-0.5 hover:bg-[var(--accent)]/20"
                title="Effacer la sélection"
                aria-label="Effacer la sélection"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Compact Columns & Presets Menu */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                className="pill-toggle h-7 px-2 text-[11px]"
                title="Choisir les colonnes affichées dans le tableau"
              >
                <Columns3 className="h-3 w-3 text-[var(--text-muted)]" />
                <span className="hidden text-[var(--text-muted)] 2xl:inline">Colonnes :</span>
                <span className="font-medium text-[var(--text-primary)]">
                  {activePreset === "custom"
                    ? `${visibleCount} col.`
                    : COLUMN_PRESETS.find((p) => p.id === activePreset)?.label ?? "Essentiel"}
                </span>
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 flex max-h-[460px] w-[310px] flex-col rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="space-y-2 border-b border-[var(--border)] p-2.5">
                  <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    Jeux de colonnes rapides
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {COLUMN_PRESETS.map((p) => {
                      const active = activePreset === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          data-active={active}
                          onClick={() => applyPreset(p.id)}
                          className="pill-toggle h-6 px-2 text-[11px]"
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="relative pt-1">
                    <Search className="pointer-events-none absolute top-[13px] left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={colSearch}
                      onChange={(e) => setColSearch(e.target.value)}
                      placeholder="Rechercher parmi les 80 colonnes…"
                      className="h-7 w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg-track)] pr-2 pl-8 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono-num text-[var(--text-muted)]">
                      {visibleCount} / {METRIC_CATALOG.length} visibles
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => applyPreset("essential")}
                        className="cursor-pointer text-[var(--accent)] hover:underline"
                      >
                        Défaut
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActivePreset("custom");
                          setColumnVisibility(
                            Object.fromEntries(METRIC_CATALOG.map((m) => [m.key, true])),
                          );
                        }}
                        className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        Tout afficher
                      </button>
                    </div>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-2">
                  {groupedCatalog.map(({ group, items }) => (
                    <div key={group} className="mb-3 last:mb-0">
                      <div className="mb-1 px-1 text-[10px] font-semibold text-[var(--text-muted)]">
                        {group}
                      </div>
                      <div className="space-y-0.5">
                        {items.map((m) => {
                          const locked = m.key === "variant_name";
                          const checked = locked || Boolean(columnVisibility[m.key]);
                          return (
                            <label
                              key={m.key}
                              className={cn(
                                "flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-[12px] hover:bg-[var(--bg-hover)]",
                                locked && "cursor-not-allowed opacity-70",
                              )}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={locked}
                                  onChange={() => {
                                    setActivePreset("custom");
                                    setColumnVisibility((prev) => ({
                                      ...prev,
                                      [m.key]: !prev[m.key],
                                    }));
                                  }}
                                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                                />
                                <span className="truncate text-[var(--text-primary)]">
                                  {m.label}
                                </span>
                              </span>
                              {m.unit && (
                                <span className="font-mono-num shrink-0 text-[10px] text-[var(--text-muted)]">
                                  {m.unit}
                                </span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  {groupedCatalog.length === 0 && (
                    <div className="py-6 text-center text-[12px] text-[var(--text-muted)]">
                      Aucune colonne trouvée.
                    </div>
                  )}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>

      {/* Virtualized scroll container with right-edge scroll fade so edge columns never hard-chop */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {hasRightOverflow && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 bottom-[10px] z-20 w-7 bg-gradient-to-l from-[var(--bg-surface)] via-[var(--bg-surface)]/65 to-transparent"
          />
        )}
        <div ref={scrollParentRef} className="table-scroll-x min-h-0 flex-1 overflow-auto">
        <div style={{ width: totalWidth, minWidth: "100%" }}>
          {/* Sticky Header */}
          <div
            className="sticky top-0 z-10 flex items-center border-b border-[var(--border)] bg-[var(--bg-subtle)]/75 text-[12px] font-medium text-[var(--text-muted)]"
            style={{ height: Math.max(32, rowHeight) }}
            role="row"
          >
            {table.getHeaderGroups().map((hg) =>
              hg.headers.map((header) => {
                const canSort = header.column.getCanSort();
                const sorted = header.column.getIsSorted();
                const def = METRIC_CATALOG.find((m) => m.key === header.column.id);
                const alignRight = def?.kind === "number" || header.column.id === "_rank";
                return (
                  <div
                    key={header.id}
                    style={{ width: header.getSize() }}
                    className={cn(
                      "flex h-full shrink-0 items-center px-2 select-none",
                      alignRight && "justify-end",
                      canSort && "cursor-pointer hover:text-[var(--text-primary)]",
                    )}
                    onClick={canSort ? header.column.getToggleSortingHandler() : undefined}
                    role="columnheader"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      {canSort && sorted && (
                        <span className="shrink-0 text-[var(--accent)]">
                          {sorted === "asc" ? (
                            <ArrowUp className="h-3 w-3" />
                          ) : (
                            <ArrowDown className="h-3 w-3" />
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                );
              }),
            )}
          </div>

          {/* Virtualized Rows */}
          {tableRows.length === 0 ? (
            <div className="flex h-36 items-center justify-center text-[12px] text-[var(--text-muted)]">
              Aucun design ne correspond aux filtres actifs.
            </div>
          ) : (
            <div
              className="relative w-full"
              style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
            >
              {rowVirtualizer.getVirtualItems().map((vi) => {
                const row = tableRows[vi.index];
                const isSelected = row.original.variant_name === selectedVariantId;
                return (
                  <div
                    key={row.id}
                    role="row"
                    data-index={vi.index}
                    onClick={() => setSelectedVariantId(row.original.variant_name)}
                    onDoubleClick={() => onRowDoubleClick?.(row.original)}
                    className={cn(
                      "absolute top-0 left-0 flex w-full cursor-pointer items-center border-b border-[var(--border)]/65 transition-colors duration-100",
                      isSelected
                        ? "bg-[var(--accent-soft)]/75 before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-[var(--accent)]"
                        : "hover:bg-[var(--bg-hover)]/75",
                    )}
                    style={{
                      height: "var(--row-height)",
                      transform: `translateY(${vi.start}px)`,
                    }}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <div
                        key={cell.id}
                        style={{ width: cell.column.getSize() }}
                        className="flex h-full shrink-0 items-center overflow-hidden px-2"
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}
