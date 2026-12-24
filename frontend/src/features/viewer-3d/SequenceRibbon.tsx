import * as React from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { cn } from "@/ui/design-system";
import { plddtColor, plddtTierLabel } from "./molstarLoader";

export interface SequenceRibbonProps {
  sequence: string;
  perResiduePlddt?: number[];
  motifPositions?: number[];
  pocketPositions?: number[];
  liabilityPositions?: number[];
  highlightedResidue?: number | null;
  onSelectResidue?: (residueNum: number) => void;
  onHoverResidue?: (residueNum: number | null) => void;
  onCollapse?: () => void;
  className?: string;
}

const AA3: Record<string, string> = {
  A: "ALA", C: "CYS", D: "ASP", E: "GLU", F: "PHE",
  G: "GLY", H: "HIS", I: "ILE", K: "LYS", L: "LEU",
  M: "MET", N: "ASN", P: "PRO", Q: "GLN", R: "ARG",
  S: "SER", T: "THR", V: "VAL", W: "TRP", Y: "TYR",
};

export function SequenceRibbon({
  sequence,
  perResiduePlddt = [],
  motifPositions = [],
  pocketPositions = [],
  liabilityPositions = [],
  highlightedResidue = null,
  onSelectResidue,
  onHoverResidue,
  onCollapse,
  className,
}: SequenceRibbonProps) {
  const [copied, setCopied] = React.useState(false);
  const [hovered, setHovered] = React.useState<number | null>(null);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const cellRefs = React.useRef<Map<number, HTMLButtonElement>>(new Map());

  const motifSet = React.useMemo(() => new Set(motifPositions), [motifPositions]);
  const pocketSet = React.useMemo(() => new Set(pocketPositions), [pocketPositions]);
  const liabilitySet = React.useMemo(() => new Set(liabilityPositions), [liabilityPositions]);

  // Smoothly keep externally highlighted residue visible inside the horizontal ribbon
  React.useEffect(() => {
    if (highlightedResidue === null || highlightedResidue === undefined) return;
    const el = cellRefs.current.get(highlightedResidue);
    if (el && scrollRef.current) {
      el.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  }, [highlightedResidue]);

  // Translate vertical mouse-wheel scrolling into horizontal scrolling on the sequence strip
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta === 0) return;
      const px = e.deltaMode === 1 ? delta * 28 : delta;
      el.scrollLeft += px;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [sequence]);

  const handleCopy = async () => {
    if (!sequence) return;
    try {
      await navigator.clipboard.writeText(sequence);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard refusal */
    }
  };

  if (!sequence) {
    return (
      <div
        className={cn(
          "rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2 text-[12px] text-[var(--text-muted)]",
          className,
        )}
      >
        Séquence en acides aminés indisponible.
      </div>
    );
  }

  const residues = sequence.split("");
  const inspectedNum = hovered ?? highlightedResidue;
  const inspectedIndex = inspectedNum ? inspectedNum - 1 : -1;
  const inspectedAa = inspectedIndex >= 0 && inspectedIndex < residues.length ? residues[inspectedIndex] : null;
  const inspectedPlddt =
    inspectedIndex >= 0 && inspectedIndex < perResiduePlddt.length
      ? perResiduePlddt[inspectedIndex]
      : null;

  return (
    <div
      className={cn(
        "rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] overflow-hidden",
        className,
      )}
    >
      {/* Compact header & legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
          <span className="font-medium text-[var(--text-primary)] font-mono-num">
            {residues.length} AA
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-[2px] bg-[var(--accent)]" />
            Motif ({motifPositions.length})
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-[2px] bg-[var(--status-pass)]" />
            Poche ({pocketPositions.length})
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-[2px] bg-[var(--status-fail)]" />
            Liabilité ({liabilityPositions.length})
          </span>
        </div>

        <div className="flex items-center gap-2">
          {inspectedNum !== null && inspectedAa && (
            <div className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-mono-num text-[var(--text-primary)]">
              <span className="font-semibold">
                {AA3[inspectedAa] ?? inspectedAa}
                {inspectedNum}
              </span>
              {inspectedPlddt !== null && Number.isFinite(inspectedPlddt) && (
                <span className="text-[var(--text-muted)]">
                  · pLDDT{" "}
                  <span style={{ color: plddtColor(inspectedPlddt) }} className="font-semibold">
                    {inspectedPlddt.toFixed(1)}
                  </span>{" "}
                  ({plddtTierLabel(inspectedPlddt)})
                </span>
              )}
              {motifSet.has(inspectedNum) && (
                <span className="text-[var(--accent)]">· Motif</span>
              )}
              {pocketSet.has(inspectedNum) && (
                <span className="text-[var(--status-pass)]">· Poche</span>
              )}
              {liabilitySet.has(inspectedNum) && (
                <span className="text-[var(--status-fail)]">· Risque</span>
              )}
            </div>
          )}

          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              title="Réduire le ruban de séquence pour agrandir la vue 3D"
              aria-label="Réduire le ruban de séquence"
              className="pill-toggle h-6 w-6 px-0"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="pill-toggle h-6 px-2 text-[11px]"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-[var(--status-pass)]" />
                <span>Copié</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>Copier AA</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Scrollable interactive residue ribbon */}
      <div
        ref={scrollRef}
        onMouseLeave={() => {
          setHovered(null);
          onHoverResidue?.(null);
        }}
        className="overflow-x-auto px-2 py-2"
      >
        <div className="inline-flex items-end gap-[2px] min-w-max">
          {residues.map((aa, idx) => {
            const resNum = idx + 1;
            const isMotif = motifSet.has(resNum);
            const isPocket = pocketSet.has(resNum);
            const isLiability = liabilitySet.has(resNum);
            const isSelected = highlightedResidue === resNum;
            const plddt = idx < perResiduePlddt.length ? perResiduePlddt[idx] : null;
            const barHeight =
              plddt !== null && Number.isFinite(plddt)
                ? Math.max(2, Math.round((Math.min(100, Math.max(0, plddt)) / 100) * 14))
                : 2;

            return (
              <button
                key={resNum}
                ref={(node) => {
                  if (node) cellRefs.current.set(resNum, node);
                  else cellRefs.current.delete(resNum);
                }}
                type="button"
                onClick={() => onSelectResidue?.(resNum)}
                onMouseEnter={() => {
                  setHovered(resNum);
                  onHoverResidue?.(resNum);
                }}
                title={`${AA3[aa] ?? aa}${resNum}${plddt !== null ? ` — pLDDT ${plddt.toFixed(1)}` : ""}`}
                className={cn(
                  "group flex w-[18px] shrink-0 flex-col items-center gap-[2px] rounded-[3px] py-0.5 transition-colors cursor-pointer",
                  isSelected
                    ? "bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]"
                    : "hover:bg-[var(--bg-hover)]",
                )}
              >
                {/* Index ruler every 10 residues */}
                <span className="h-[10px] text-[8.5px] leading-none font-mono-num text-[var(--text-muted)]">
                  {resNum === 1 || resNum % 10 === 0 ? resNum : ""}
                </span>

                {/* Residue badge */}
                <span
                  className={cn(
                    "flex h-[18px] w-[16px] items-center justify-center rounded-[3px] text-[10.5px] font-semibold font-mono-num leading-none border",
                    isLiability
                      ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)] border-[var(--status-fail)]/40"
                      : isMotif
                        ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40"
                        : isPocket
                          ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)] border-[var(--status-pass)]/40"
                          : "bg-[var(--bg-subtle)] text-[var(--text-primary)] border-transparent",
                  )}
                >
                  {aa}
                </span>

                {/* Per-residue pLDDT micro-bar */}
                <span className="flex h-[14px] w-[12px] items-end justify-center rounded-[1px] bg-[var(--bg-subtle)] overflow-hidden">
                  <span
                    className="w-full rounded-t-[1px]"
                    style={{
                      height: `${barHeight}px`,
                      backgroundColor:
                        plddt !== null && Number.isFinite(plddt)
                          ? plddtColor(plddt)
                          : "var(--border-strong)",
                    }}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
