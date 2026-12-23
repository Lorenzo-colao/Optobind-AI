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
  ArrowUpDown,
  ChevronDown,
  Columns3,
  Download,
  GitCompareArrows,
  Loader2,
  Search,
  X,
} from "lucide-react";
import type { ExportFormat, VariantRow } from "@/api/types";
import { api } from "@/api/client";
import { useStudioStore } from "@/store/useStudioStore";
import { plddtColor } from "@/features/viewer-3d/molstarLoader";
import { Badge, Button, cn } from "@/ui/design-system";
import {
  COMPARE_TINTS,
  DEFAULT_VISIBLE_COLUMNS,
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
}

type ColumnPresetId = "essential" | "switch" | "boltz2" | "md" | "biophysics" | "custom";

const COLUMN_PRESETS: Array<{ id: Exclude<ColumnPresetId, "custom">; label: string; cols: string[] }> = [
  {
    id: "essential",
    label: "Essentiel",
    cols: DEFAULT_VISIBLE_COLUMNS,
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

const DEFAULT_VISIBILITY: VisibilityState = buildVisibilityFromList(DEFAULT_VISIBLE_COLUMNS);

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

function shortVariantLabel(variantName: string, runId?: string): string {
  if (runId && variantName.startsWith(`${runId}_`)) {
    return variantName.slice(runId.length + 1);
  }
  const idx = variantName.indexOf("scaffold_");
  if (idx > 0) return variantName.slice(idx);
  return variantName;
}

function getColumnWidth(def: MetricDef): number {
  if (def.key === "variant_name") return 190;
  if (def.key === "passed") return 66;
  if (def.key === "composite_score") return 88;
  if (def.key === "plddt_mean") return 82;
  if (def.key === "sequence") return 220;
  if (def.key.endsWith("_details") || def.key === "fail_reasons") return 170;
  if (def.key.endsWith("_pdb") || def.key === "fasta_path") return 180;
  if (def.kind === "number") return 82;
  return 110;
}

export function VirtualizedVariantTable({
  runId,
  rows,
  className,
  onRowDoubleClick,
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
  const [exporting, setExporting] = React.useState<ExportFormat | null>(null);
  const [exportError, setExportError] = React.useState<string | null>(null);

  const scrollParentRef = React.useRef<HTMLDivElement | null>(null);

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
      header: () => <span className="text-[10px] text-[var(--text-muted)]">#</span>,
      size: 38,
      enableSorting: false,
      enableHiding: false,
      cell: ({ row, table: tbl }) => {
        const idx = tbl.getRowModel().rows.findIndex((r) => r.id === row.id);
        return (
          <span className="font-mono-num block w-full text-right text-[10.5px] text-[var(--text-muted)]">
            {idx >= 0 ? idx + 1 : ""}
          </span>
        );
      },
    };

    const compareCol: ColumnDef<VariantRow> = {
      id: "_compare",
      header: () => <span className="sr-only">Comparer</span>,
      size: 34,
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
            {def.shortLabel ?? def.label}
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
            return (
              <div className="flex w-full min-w-0 items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  {dotColor && (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                      title="Sélectionné pour comparaison"
                    />
                  )}
                  <span
                    className="font-mono-num truncate text-[12px] font-medium text-[var(--text-primary)]"
                    title={r.variant_name}
                  >
                    {shortVariantLabel(r.variant_name, runId)}
                  </span>
                </div>
                {(hasApo || hasB2 || hasMd) && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    {hasApo && (
                      <span
                        title="Structure Apo / Allostérie disponible"
                        className="rounded bg-[var(--bg-subtle)] px-1 text-[9px] font-medium text-[var(--text-muted)]"
                      >
                        Apo
                      </span>
                    )}
                    {hasB2 && (
                      <span
                        title="Validation Boltz-2 disponible"
                        className="rounded bg-[var(--bg-subtle)] px-1 text-[9px] font-medium text-[var(--accent)]"
                      >
                        B2
                      </span>
                    )}
                    {hasMd && (
                      <span
                        title="Trajectoire MD OpenMM 310 K disponible"
                        className="rounded bg-[var(--status-pass-soft)] px-1 text-[9px] font-medium text-[var(--status-pass)]"
                      >
                        MD
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          }

          if (def.key === "passed") {
            const passed = isPassed(r);
            const validated = isValidated(r);
            if (passed) return <Badge tone="pass">PASS</Badge>;
            if (validated) return <Badge tone="fail">FAIL</Badge>;
            return <Badge tone="neutral">Pend.</Badge>;
          }

          if (def.key === "composite_score") {
            const n = parseNum(val);
            const txt = formatMetricValue(def, val);
            const pct = n !== null ? Math.max(0, Math.min(100, n)) : 0;
            return (
              <div className="relative flex w-full items-center justify-end overflow-hidden rounded-[3px] px-1.5 py-0.5">
                {n !== null && n > 0 && (
                  <div
                    className="pointer-events-none absolute inset-y-0 left-0 rounded-[3px] bg-[var(--accent)]/15"
                    style={{ width: `${pct}%` }}
                  />
                )}
                <span
                  className={cn(
                    "font-mono-num relative z-10 text-[12px] font-semibold",
                    txt === "—" ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]",
                  )}
                >
                  {txt}
                </span>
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

  const exportTargets = React.useMemo(() => {
    if (compareSelection.length > 0) return compareSelection;
    return tableRows.map((r) => r.original.variant_name);
  }, [compareSelection, tableRows]);

  const handleExport = async (format: ExportFormat) => {
    if (exportTargets.length === 0) return;
    setExporting(format);
    setExportError(null);
    try {
      const blob = await api.exportVariants(runId, exportTargets, format);
      const ext = format === "pdb_zip" ? "pdb.zip" : format;
      downloadBlob(blob, `${runId}_${exportTargets.length}variants.${ext}`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Export échoué.");
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col bg-[var(--bg-surface)]", className)}>
      {/* Clean single-row table toolbar: Scrollable Presets on left, Pinned Export & Columns on right */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          {/* Column view presets */}
          <div className="flex items-center gap-0.5 rounded-[8px] bg-[var(--bg-subtle)] p-0.5">
            {COLUMN_PRESETS.map((p) => {
              const active = activePreset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p.id)}
                  className={cn(
                    "h-6 cursor-pointer whitespace-nowrap rounded-[6px] px-2 text-[11px] font-medium transition-colors",
                    active
                      ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-[0_1px_2px_rgba(15,23,42,0.1)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <span className="font-mono-num whitespace-nowrap text-[11px] text-[var(--text-muted)]">
            {tableRows.length}
          </span>

          {compareSelection.length > 0 && (
            <div className="flex shrink-0 items-center gap-1 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] py-0.5 pr-1 pl-2 text-[11px] text-[var(--accent)]">
              <GitCompareArrows className="h-3 w-3" />
              <span className="font-mono-num font-medium">{compareSelection.length}/4</span>
              {compareSelection.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setActiveView("compare")}
                  className="ml-0.5 inline-flex cursor-pointer items-center gap-0.5 rounded-full bg-[var(--accent)] px-1.5 py-0 text-[10px] font-medium text-white hover:bg-[var(--accent-hover)]"
                >
                  Ouvrir
                  <ArrowRight className="h-2.5 w-2.5" />
                </button>
              )}
              <button
                type="button"
                onClick={clearCompareSelection}
                className="cursor-pointer rounded-full p-0.5 hover:bg-[var(--accent)]/20"
                title="Effacer la sélection"
                aria-label="Effacer la sélection"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {exportError && (
            <span className="text-[11px] text-[var(--status-fail)]">{exportError}</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Compact Selective Export Popover */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button
                size="sm"
                variant="secondary"
                disabled={exporting !== null || exportTargets.length === 0}
                className="h-7 px-2 text-[11px]"
                title="Exporter les variants affichés ou sélectionnés"
              >
                {exporting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Download className="h-3 w-3" />
                )}
                <span className="font-mono-num">{exportTargets.length}</span>
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 w-[195px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-[12px] text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="px-2.5 py-1.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                  Exporter {exportTargets.length} variant{exportTargets.length > 1 ? "s" : ""}
                  {compareSelection.length > 0 ? " (sélection)" : ""}
                </div>
                {(
                  [
                    ["fasta", "Séquences FASTA (.fasta)"],
                    ["csv", "Tableau CSV (.csv)"],
                    ["json", "Données JSON (.json)"],
                    ["pdb_zip", "Structures PDB (.zip)"],
                  ] as Array<[ExportFormat, string]>
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={exporting !== null}
                    onClick={() => handleExport(fmt)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[11.5px] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
                  >
                    <span>{label}</span>
                    {exporting === fmt && <Loader2 className="h-3 w-3 animate-spin" />}
                  </button>
                ))}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          {/* Column Visibility Popover covering ALL 74+ CSV + MD columns */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button size="sm" variant="secondary" className="h-7 px-2 text-[11px]">
                <Columns3 className="h-3 w-3" />
                <span className="font-mono-num">
                  {visibleCount}/{METRIC_CATALOG.length}
                </span>
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 flex max-h-[440px] w-[300px] flex-col rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="border-b border-[var(--border)] p-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={colSearch}
                      onChange={(e) => setColSearch(e.target.value)}
                      placeholder="Rechercher une colonne..."
                      className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] pr-2 pl-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="mt-2 flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="subtle"
                      className="h-6 flex-1 text-[11px]"
                      onClick={() => applyPreset("essential")}
                    >
                      Défaut (10)
                    </Button>
                    <Button
                      size="sm"
                      variant="subtle"
                      className="h-6 flex-1 text-[11px]"
                      onClick={() => {
                        setActivePreset("custom");
                        setColumnVisibility(
                          Object.fromEntries(METRIC_CATALOG.map((m) => [m.key, true])),
                        );
                      }}
                    >
                      Tout afficher
                    </Button>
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

      {/* Virtualized scroll container */}
      <div ref={scrollParentRef} className="min-h-0 flex-1 overflow-auto">
        <div style={{ width: totalWidth, minWidth: "100%" }}>
          {/* Sticky Header */}
          <div
            className="sticky top-0 z-10 flex items-center border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)]"
            style={{ height: Math.max(30, rowHeight) }}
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
                      {canSort && (
                        <span className="shrink-0 text-[var(--text-muted)]">
                          {sorted === "asc" ? (
                            <ArrowUp className="h-3 w-3 text-[var(--accent)]" />
                          ) : sorted === "desc" ? (
                            <ArrowDown className="h-3 w-3 text-[var(--accent)]" />
                          ) : (
                            <ArrowUpDown className="h-2.5 w-2.5 opacity-40" />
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
                      isSelected ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--bg-hover)]",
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
  );
}
