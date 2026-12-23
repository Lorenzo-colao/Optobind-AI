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
  ArrowUp,
  ArrowUpDown,
  Columns3,
  Download,
  Loader2,
  Search,
  X,
} from "lucide-react";
import type { ExportFormat, VariantRow } from "@/api/types";
import { api } from "@/api/client";
import { useStudioStore } from "@/store/useStudioStore";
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
}

const DEFAULT_VISIBILITY: VisibilityState = Object.fromEntries(
  METRIC_CATALOG.map((m) => [m.key, DEFAULT_VISIBLE_COLUMNS.includes(m.key)]),
);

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

function getColumnWidth(def: MetricDef): number {
  if (def.key === "variant_name") return 190;
  if (def.key === "passed") return 76;
  if (def.key === "sequence") return 220;
  if (def.key.endsWith("_details") || def.key === "fail_reasons") return 170;
  if (def.key.endsWith("_pdb") || def.key === "fasta_path") return 180;
  if (def.kind === "number") return 90;
  return 115;
}

export function VirtualizedVariantTable({
  runId,
  rows,
  className,
}: VirtualizedVariantTableProps) {
  const density = useStudioStore((s) => s.density);
  const selectedVariantId = useStudioStore((s) => s.selectedVariantId);
  const setSelectedVariantId = useStudioStore((s) => s.setSelectedVariantId);
  const compareSelection = useStudioStore((s) => s.compareSelection);
  const toggleCompareVariant = useStudioStore((s) => s.toggleCompareVariant);
  const clearCompareSelection = useStudioStore((s) => s.clearCompareSelection);

  const [sorting, setSorting] = React.useState<SortingState>([
    { id: "composite_score", desc: true },
  ]);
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

  const columns = React.useMemo<ColumnDef<VariantRow>[]>(() => {
    const compareCol: ColumnDef<VariantRow> = {
      id: "_compare",
      header: () => <span className="sr-only">Comparer</span>,
      size: 38,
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
          const val = row.original[def.key];
          if (def.key === "variant_name") {
            const dotColor = compareColorMap.get(row.original.variant_name);
            return (
              <div className="flex items-center gap-1.5 truncate">
                {dotColor && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: dotColor }}
                    title="Sélectionné pour comparaison"
                  />
                )}
                <span className="font-mono-num truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {row.original.variant_name}
                </span>
              </div>
            );
          }

          if (def.key === "passed") {
            const passed = isPassed(row.original);
            const validated = isValidated(row.original);
            if (passed) {
              return <Badge tone="pass">PASS</Badge>;
            }
            if (validated) {
              return <Badge tone="fail">FAIL</Badge>;
            }
            return <Badge tone="neutral">Pend.</Badge>;
          }

          if (def.kind === "number") {
            const txt = formatMetricValue(def, val);
            const isDim = txt === "—";
            return (
              <span
                className={cn(
                  "font-mono-num block w-full truncate text-right text-[12px]",
                  isDim ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]",
                  def.key === "composite_score" && !isDim && "font-medium text-[var(--text-primary)]",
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

    return [compareCol, ...metricCols];
  }, [compareSelection, compareColorMap, toggleCompareVariant]);

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, columnVisibility },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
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

  // Re-measure virtualized rows cleanly whenever density changes
  React.useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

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
      {/* Table toolbar & selective export bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono-num text-[11px] text-[var(--text-secondary)]">
            {tableRows.length} lignes
          </span>

          {compareSelection.length > 0 && (
            <div className="flex items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent)]">
              <span className="font-mono-num font-medium">
                {compareSelection.length}/4 sélectionnés
              </span>
              <button
                type="button"
                onClick={clearCompareSelection}
                className="rounded-full p-0.5 hover:bg-[var(--accent)]/20 cursor-pointer"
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

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Selective Export Bar */}
          <div className="flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
            <span className="flex items-center gap-1 px-1.5 text-[10px] font-medium text-[var(--text-muted)]">
              <Download className="h-3 w-3" />
              <span className="font-mono-num">{exportTargets.length}</span>
            </span>
            {(
              [
                ["fasta", "FASTA"],
                ["csv", "CSV"],
                ["json", "JSON"],
                ["pdb_zip", "PDB ZIP"],
              ] as Array<[ExportFormat, string]>
            ).map(([fmt, label]) => (
              <button
                key={fmt}
                type="button"
                disabled={exporting !== null || exportTargets.length === 0}
                onClick={() => handleExport(fmt)}
                className="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45 cursor-pointer"
              >
                {exporting === fmt && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                {label}
              </button>
            ))}
          </div>

          {/* Column Visibility Popover covering ALL 74+ CSV + MD columns */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button size="sm" variant="secondary" className="h-6 px-2 text-[11px]">
                <Columns3 className="h-3 w-3" />
                Colonnes
                <span className="font-mono-num text-[var(--text-muted)]">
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
                      onClick={() => setColumnVisibility(DEFAULT_VISIBILITY)}
                    >
                      Défaut (10)
                    </Button>
                    <Button
                      size="sm"
                      variant="subtle"
                      className="h-6 flex-1 text-[11px]"
                      onClick={() =>
                        setColumnVisibility(
                          Object.fromEntries(METRIC_CATALOG.map((m) => [m.key, true])),
                        )
                      }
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
                                  onChange={() =>
                                    setColumnVisibility((prev) => ({
                                      ...prev,
                                      [m.key]: !prev[m.key],
                                    }))
                                  }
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
                const alignRight = def?.kind === "number";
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
                    className={cn(
                      "absolute top-0 left-0 flex w-full cursor-pointer items-center border-b border-[var(--border)]/65 transition-colors duration-100",
                      isSelected
                        ? "bg-[var(--accent-soft)]"
                        : "hover:bg-[var(--bg-hover)]",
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
