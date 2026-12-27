import * as React from "react";
import { ArrowUpRight, ChevronDown, Target } from "lucide-react";
import { cn } from "@/ui/design-system";
import { plddtColor } from "./molstarLoader";
import {
  INTERACTION_META,
  type InteractionType,
  type PocketAnalysis,
  type PocketContact,
  type SwitchDeltaStatus,
} from "./pocketInteractions";

export interface PocketInteractionsPanelProps {
  analysis: PocketAnalysis;
  contacts: PocketContact[];
  hasApoDiff?: boolean;
  highlightedResidue?: number | null;
  hoveredResidue?: number | null;
  onSelectResidue: (residueNum: number) => void;
  onHoverResidue?: (residueNum: number | null) => void;
  onCollapse?: () => void;
  className?: string;
}

const FILTER_ORDER: InteractionType[] = [
  "clash",
  "metal",
  "salt",
  "hbond",
  "pi",
  "hydrophobic",
];

function switchBadge(c: PocketContact): { text: string; tone: string; title: string } | null {
  const st: SwitchDeltaStatus | undefined = c.switchStatus;
  if (!st || st === "conserved") return null;
  if (st === "gained_holo") {
    return {
      text: "ON+",
      tone: "border-[var(--status-pass)]/35 bg-[var(--status-pass-soft)]/70 text-[var(--status-pass)]",
      title: "Contact exclusif à l'état Holo (ON) — absent en Apo (OFF)",
    };
  }
  if (st === "tightened" && c.deltaDistA !== null && c.deltaDistA !== undefined) {
    return {
      text: `−${c.deltaDistA.toFixed(1)} Å`,
      tone: "border-[var(--status-pass)]/35 bg-[var(--status-pass-soft)]/70 text-[var(--status-pass)]",
      title: `Contact resserré en Holo (${c.distanceA.toFixed(2)} Å vs ${c.apoDistanceA?.toFixed(2)} Å en Apo)`,
    };
  }
  if (st === "loosened" && c.deltaDistA !== null && c.deltaDistA !== undefined) {
    return {
      text: `+${Math.abs(c.deltaDistA).toFixed(1)} Å`,
      tone: "border-[var(--status-warn)]/35 bg-[var(--status-warn-soft)]/70 text-[var(--status-warn)]",
      title: `Contact plus lâche en Holo (${c.distanceA.toFixed(2)} Å vs ${c.apoDistanceA?.toFixed(2)} Å en Apo)`,
    };
  }
  if (st === "apo_only") {
    return {
      text: "OFF",
      tone: "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-muted)]",
      title: `Présent uniquement en Apo (${c.apoDistanceA?.toFixed(2)} Å)`,
    };
  }
  return null;
}

export function PocketInteractionsPanel({
  analysis,
  contacts,
  hasApoDiff = false,
  highlightedResidue = null,
  hoveredResidue = null,
  onSelectResidue,
  onHoverResidue,
  onCollapse,
  className,
}: PocketInteractionsPanelProps) {
  const [typeFilter, setTypeFilter] = React.useState<InteractionType | "all">("all");
  const [onlySwitchDelta, setOnlySwitchDelta] = React.useState(false);
  const rowRefs = React.useRef<Map<number, HTMLButtonElement>>(new Map());

  // Scroll the matching pocket contact into view when selected from 3D / PAE / pLDDT
  React.useEffect(() => {
    if (highlightedResidue === null || highlightedResidue === undefined) return;
    const el = rowRefs.current.get(highlightedResidue);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [highlightedResidue]);

  const filtered = React.useMemo(() => {
    return contacts.filter((c) => {
      if (typeFilter !== "all" && c.type !== typeFilter) return false;
      if (onlySwitchDelta) {
        return (
          c.switchStatus === "gained_holo" ||
          c.switchStatus === "tightened" ||
          c.switchStatus === "loosened" ||
          c.switchStatus === "apo_only"
        );
      }
      return true;
    });
  }, [contacts, typeFilter, onlySwitchDelta]);

  const switchDeltaCount = React.useMemo(
    () =>
      contacts.filter(
        (c) =>
          c.switchStatus === "gained_holo" ||
          c.switchStatus === "tightened" ||
          c.switchStatus === "loosened" ||
          c.switchStatus === "apo_only",
      ).length,
    [contacts],
  );

  return (
    <div
      className={cn(
        "overflow-hidden rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)]",
        className,
      )}
    >
      {/* Compact filter & coordination header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border)] bg-[var(--bg-subtle)]/75 px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setTypeFilter("all")}
            className={cn(
              "font-mono-num inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[5px] border px-1.5 text-[10.5px] font-medium transition-colors",
              typeFilter === "all"
                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
            )}
          >
            <span>Tous</span>
            <span className="opacity-75">{contacts.length}</span>
          </button>

          {FILTER_ORDER.map((t) => {
            const count = contacts.filter((c) => c.type === t).length;
            if (count === 0) return null;
            const meta = INTERACTION_META[t];
            const active = typeFilter === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(active ? "all" : t)}
                title={meta.label}
                className={cn(
                  "font-mono-num inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[5px] border px-1.5 text-[10.5px] font-medium transition-colors",
                  active
                    ? "text-[var(--text-primary)]"
                    : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                )}
                style={
                  active
                    ? { backgroundColor: meta.bg, borderColor: meta.border, color: meta.color }
                    : undefined
                }
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: meta.color }}
                />
                <span>{meta.shortLabel}</span>
                <span className="opacity-75">{count}</span>
              </button>
            );
          })}

          {hasApoDiff && switchDeltaCount > 0 && (
            <button
              type="button"
              onClick={() => setOnlySwitchDelta((v) => !v)}
              title="Afficher uniquement les contacts qui évoluent entre Holo (ON) et Apo (OFF)"
              className={cn(
                "font-mono-num inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[5px] border px-1.5 text-[10.5px] font-medium transition-colors",
                onlySwitchDelta
                  ? "border-[var(--status-pass)]/40 bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                  : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
              )}
            >
              <span>Δ ON/OFF</span>
              <span className="opacity-75">{switchDeltaCount}</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {analysis.metalLabel && analysis.metalCoordCount > 0 && (
            <span
              className="font-mono-num hidden items-center gap-1 text-[10.5px] text-[var(--text-muted)] sm:inline-flex"
              title={`Nombre de coordination directe autour de ${analysis.metalLabel}`}
            >
              <span>{analysis.metalLabel}</span>
              <strong className="text-[var(--text-primary)]">CN {analysis.metalCoordCount}</strong>
              {analysis.meanMetalDistA !== null && (
                <span>· {analysis.meanMetalDistA.toFixed(2)} Å</span>
              )}
            </span>
          )}
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              title="Replier la carte d'interactions"
              aria-label="Replier la poche"
              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable interactive contacts list */}
      {filtered.length === 0 ? (
        <div className="flex items-center justify-center gap-2 px-3 py-5 text-[11.5px] text-[var(--text-muted)]">
          <Target className="h-3.5 w-3.5 opacity-60" />
          <span>
            {contacts.length === 0
              ? "Aucun contact ligand/métal détecté dans cette structure."
              : "Aucun contact pour ce filtre."}
          </span>
        </div>
      ) : (
        <div className="table-scroll-x max-h-[162px] divide-y divide-[var(--border)]/60 overflow-y-auto">
          {filtered.map((c) => {
            const meta = INTERACTION_META[c.type];
            const isSelected = highlightedResidue === c.seqId;
            const isHovered = hoveredResidue === c.seqId;
            const badge = hasApoDiff ? switchBadge(c) : null;
            const distTone =
              c.type === "clash"
                ? "text-[var(--status-fail)] font-semibold"
                : c.distanceA <= 2.9
                  ? "text-[var(--status-pass)] font-semibold"
                  : c.distanceA <= 3.6
                    ? "text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-secondary)]";

            return (
              <button
                key={c.id}
                ref={(el) => {
                  if (el) rowRefs.current.set(c.seqId, el);
                  else rowRefs.current.delete(c.seqId);
                }}
                type="button"
                onClick={() => onSelectResidue(c.seqId)}
                onMouseEnter={() => onHoverResidue?.(c.seqId)}
                onMouseLeave={() => onHoverResidue?.(null)}
                className={cn(
                  "group flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11.5px] transition-colors",
                  isSelected
                    ? "bg-[var(--accent-soft)]/85 text-[var(--text-primary)]"
                    : isHovered
                      ? "bg-[var(--bg-hover)]/80"
                      : "hover:bg-[var(--bg-hover)]/55",
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {/* Interaction micro-signal pill */}
                  <span
                    className="inline-flex w-[64px] shrink-0 items-center justify-center gap-1 rounded-[5px] border px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                    style={{
                      backgroundColor: meta.bg,
                      borderColor: meta.border,
                      color: meta.color,
                    }}
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: meta.color }}
                    />
                    <span className="truncate">{meta.shortLabel}</span>
                  </span>

                  {/* Residue identifier + pLDDT dot */}
                  <span className="font-mono-num inline-flex w-[58px] shrink-0 items-center gap-1 font-semibold text-[var(--text-primary)]">
                    {c.plddt !== null && (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: plddtColor(c.plddt) }}
                        title={`pLDDT ${c.plddt.toFixed(1)}`}
                      />
                    )}
                    <span>
                      {c.resName} {c.seqId}
                    </span>
                  </span>

                  {/* Atom pair */}
                  <span className="font-mono-num truncate text-[11px] text-[var(--text-muted)]">
                    {c.atomName}
                    {c.isBackbone ? " (bb)" : ""} ↔ {c.targetLabel}
                    {c.targetKind === "ligand" ? `:${c.targetAtom}` : ""}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {badge && (
                    <span
                      title={badge.title}
                      className={cn(
                        "font-mono-num inline-flex items-center rounded-[4px] border px-1.5 py-0.5 text-[9.5px] font-semibold leading-none",
                        badge.tone,
                      )}
                    >
                      {badge.text}
                    </span>
                  )}
                  <span className={cn("font-mono-num w-[46px] text-right text-[11px]", distTone)}>
                    {c.distanceA.toFixed(2)} Å
                  </span>
                  <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--accent)] opacity-0 transition-opacity group-hover:opacity-100" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
