import { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
  Plus,
  Sparkles,
  Trash2,
  Unlock,
  Wand2,
} from "lucide-react";
import {
  parseContigs,
  serializeContigs,
  validateContigsAgainstLength,
  type ContigSegment,
} from "@/schemas/pipelineConfig";
import { Badge, Button, InfoTooltip, cn } from "@/ui/design-system";

export interface ContigEditorProps {
  value: string;
  onChange: (value: string) => void;
  minLength: number;
  maxLength: number;
  onSyncLengthRange?: (range: [number, number]) => void;
  onFocusResidue?: (resseq: number) => void;
  defaultChain?: string;
}

function makeId(): string {
  return `seg-${Math.random().toString(36).slice(2, 9)}`;
}

export function ContigEditor({
  value,
  onChange,
  minLength,
  maxLength,
  onSyncLengthRange,
  onFocusResidue,
  defaultChain = "A",
}: ContigEditorProps) {
  const [textDraft, setTextDraft] = useState(value || "auto");
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    setTextDraft(value || "auto");
  }, [value]);

  const validation = useMemo(
    () => validateContigsAgainstLength(textDraft, minLength, maxLength),
    [textDraft, minLength, maxLength],
  );

  const parsed = useMemo(() => parseContigs(value || "auto"), [value]);
  const segments = parsed.ok ? parsed.segments : validation.segments;

  const archStats = useMemo(() => {
    let fixedAa = 0;
    let varMin = 0;
    let varMax = 0;
    let midTotal = 0;
    const widths: number[] = [];

    for (const s of segments) {
      if (s.kind === "fixed") {
        const len = Math.max(1, s.end - s.start + 1);
        fixedAa += len;
        midTotal += len;
        widths.push(len);
      } else {
        const mid = Math.max(1, (s.min + s.max) / 2);
        varMin += s.min;
        varMax += s.max;
        midTotal += mid;
        widths.push(mid);
      }
    }

    const hints: string[] = [];
    if (segments.length > 0) {
      if (segments[0].kind === "fixed") {
        hints.push("Motif verrouillé au N-ter sans segment variable (ajoutez ≥ 15 AA pour fermer la poche).");
      }
      if (segments[segments.length - 1].kind === "fixed") {
        hints.push("Motif verrouillé au C-ter sans flanc variable.");
      }
    }
    const fixedPct = midTotal > 0 ? Math.round((fixedAa / midTotal) * 100) : 0;
    return { fixedAa, varMin, varMax, midTotal, widths, fixedPct, hints };
  }, [segments]);

  const commitSegments = (next: ContigSegment[]) => {
    const serialized = serializeContigs(next);
    setTextDraft(serialized);
    onChange(serialized);
  };

  const handleTextChange = (raw: string) => {
    setTextDraft(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      onChange("auto");
      return;
    }
    onChange(trimmed);
  };

  const addVariableSegment = () => {
    const base: ContigSegment[] = parsed.isAuto ? [] : [...segments];
    const remainingMin = Math.max(10, Math.min(45, minLength - (parsed.totalMin || 0)));
    const lo = Math.max(5, remainingMin > 0 ? remainingMin : 20);
    const hi = lo + 10;
    const newSeg: ContigSegment = { id: makeId(), kind: "variable", min: lo, max: hi };
    commitSegments([...base, newSeg]);
    setEditingId(newSeg.id);
  };

  const addFixedSegment = () => {
    const base: ContigSegment[] = parsed.isAuto ? [] : [...segments];
    const lastFixed = [...base].reverse().find((s) => s.kind === "fixed");
    const nextStart = lastFixed && lastFixed.kind === "fixed" ? lastFixed.end + 10 : 1;
    const newSeg: ContigSegment = {
      id: makeId(),
      kind: "fixed",
      chain: defaultChain.toUpperCase().slice(0, 1) || "A",
      start: nextStart,
      end: nextStart + 11,
    };
    commitSegments([...base, newSeg]);
    setEditingId(newSeg.id);
  };

  const updateSegment = (idx: number, patch: Partial<ContigSegment>) => {
    const next = segments.map((s, i) => {
      if (i !== idx) return s;
      return { ...s, ...patch } as ContigSegment;
    });
    commitSegments(next);
  };

  const removeSegment = (idx: number) => {
    const next = segments.filter((_, i) => i !== idx);
    setEditingId(null);
    commitSegments(next);
  };

  const moveSegment = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= segments.length) return;
    const next = [...segments];
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    commitSegments(next);
  };

  const editingIndex = editingId ? segments.findIndex((s) => s.id === editingId) : -1;
  const editingSeg = editingIndex >= 0 ? segments[editingIndex] : null;

  const canAutoSyncLength =
    !validation.ok &&
    !validation.isAuto &&
    parsed.ok &&
    parsed.totalMin >= 30 &&
    parsed.totalMax <= 500 &&
    Boolean(onSyncLengthRange);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[12px] font-medium text-[var(--text-primary)]">
            Architecture &amp; Contigs (N → C)
          </span>
          <InfoTooltip content="Définissez l'ordre des segments générés : segments variables '38-48' (boucles/hélices de novo) et segments verrouillés 'A1-12' (résidus catalytiques ou motif métal).">
            <span className="cursor-help text-[11px] text-[var(--text-muted)] underline decoration-dotted">
              ?
            </span>
          </InfoTooltip>
        </div>

        <div className="flex items-center gap-1.5">
          {!validation.isAuto && (
            <Badge tone={validation.ok ? "pass" : "fail"} mono>
              [{validation.totalMin}–{validation.totalMax} AA]
            </Badge>
          )}
          {validation.isAuto ? (
            <Badge tone="accent">
              <Sparkles className="h-3 w-3" />
              Auto
            </Badge>
          ) : validation.ok ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-pass)]" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 text-[var(--status-fail)]" />
          )}
        </div>
      </div>

      {/* Textual input */}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={textDraft}
          onChange={(e) => handleTextChange(e.target.value)}
          placeholder="auto ou ex. 38-48,A1-12,70-90"
          spellCheck={false}
          className={cn(
            "font-mono-num h-[var(--control-height)] flex-1 rounded-[var(--radius-sm)] border bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none",
            validation.ok
              ? "border-[var(--border)] focus:border-[var(--accent)]"
              : "border-[var(--status-fail)] focus:border-[var(--status-fail)]",
          )}
        />
        <Button
          variant={validation.isAuto ? "primary" : "secondary"}
          size="sm"
          onClick={() => {
            setEditingId(null);
            setTextDraft("auto");
            onChange("auto");
          }}
        >
          Auto
        </Button>
      </div>

      {/* Proportional N -> C Scaffold Architecture Diagram */}
      {segments.length > 0 && archStats.midTotal > 0 && (
        <div className="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
            <span className="font-mono-num font-semibold">N-ter</span>
            <span className="font-mono-num">
              Verrouillé <strong className="text-[var(--accent)]">{archStats.fixedAa} AA</strong> ({archStats.fixedPct}%) · De novo{" "}
              <strong className="text-[var(--text-primary)]">
                {archStats.varMin === archStats.varMax
                  ? `${archStats.varMin}`
                  : `${archStats.varMin}–${archStats.varMax}`}{" "}
                AA
              </strong>
            </span>
            <span className="font-mono-num font-semibold">C-ter</span>
          </div>

          <div className="flex h-7 w-full items-stretch gap-0.5 overflow-hidden rounded-[4px] bg-[var(--bg-subtle)] p-0.5">
            {segments.map((seg, idx) => {
              const pct = Math.max(6, (archStats.widths[idx] / archStats.midTotal) * 100);
              const active = seg.id === editingId;
              const shortText =
                seg.kind === "fixed"
                  ? seg.start === seg.end
                    ? `${seg.chain}${seg.start}`
                    : `${seg.chain}${seg.start}-${seg.end}`
                  : seg.min === seg.max
                    ? `${seg.min}`
                    : `${seg.min}-${seg.max}`;
              return (
                <button
                  key={seg.id}
                  type="button"
                  style={{ flexGrow: pct, flexBasis: 0 }}
                  onClick={() => {
                    setEditingId(active ? null : seg.id);
                    if (seg.kind === "fixed") onFocusResidue?.(seg.start);
                  }}
                  title={
                    seg.kind === "fixed"
                      ? `Motif verrouillé ${shortText} (${seg.end - seg.start + 1} AA) — cliquer pour éditer & centrer en 3D`
                      : `Segment de novo ${shortText} AA — cliquer pour éditer`
                  }
                  className={cn(
                    "font-mono-num flex min-w-[26px] cursor-pointer items-center justify-center gap-0.5 overflow-hidden rounded-[3px] px-1 text-[10px] font-semibold transition-all",
                    seg.kind === "fixed"
                      ? active
                        ? "bg-[var(--accent-solid)] text-white ring-1 ring-[var(--text-primary)]"
                        : "bg-[var(--accent-solid)]/85 text-white hover:bg-[var(--accent-solid)]"
                      : active
                        ? "border border-[var(--accent)] bg-[var(--bg-hover)] text-[var(--text-primary)]"
                        : "border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]",
                  )}
                >
                  {seg.kind === "fixed" && <Lock className="h-2.5 w-2.5 shrink-0" />}
                  <span className="truncate">{shortText}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Visual chips rail */}
      <div className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {segments.length === 0 ? (
            <span className="px-1 py-0.5 text-[11.5px] text-[var(--text-muted)]">
              Mode automatique — les contigs seront générés depuis la cible et l'intervalle [{minLength}–{maxLength} AA].
            </span>
          ) : (
            <AnimatePresence initial={false}>
              {segments.map((seg, idx) => {
                const active = seg.id === editingId;
                const label =
                  seg.kind === "variable"
                    ? seg.min === seg.max
                      ? `${seg.min}`
                      : `${seg.min}-${seg.max}`
                    : seg.start === seg.end
                      ? `${seg.chain}${seg.start}`
                      : `${seg.chain}${seg.start}-${seg.end}`;
                const aaLen =
                  seg.kind === "variable"
                    ? seg.min === seg.max
                      ? `${seg.min} AA`
                      : `${seg.min}–${seg.max} AA`
                    : `${seg.end - seg.start + 1} AA`;

                return (
                  <motion.div
                    key={seg.id}
                    layout
                    initial={{ opacity: 0, scale: 0.92 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.92 }}
                    transition={{ duration: 0.14 }}
                    className={cn(
                      "group inline-flex items-center gap-1 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11.5px] transition-colors",
                      seg.kind === "fixed"
                        ? active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "border-[var(--accent)]/40 bg-[var(--accent-soft)]/60 text-[var(--text-primary)]"
                        : active
                          ? "border-[var(--border-strong)] bg-[var(--bg-hover)] text-[var(--text-primary)]"
                          : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(active ? null : seg.id);
                        if (seg.kind === "fixed") onFocusResidue?.(seg.start);
                      }}
                      className="flex cursor-pointer items-center gap-1.5"
                    >
                      {seg.kind === "fixed" ? (
                        <Lock className="h-3 w-3 text-[var(--accent)]" />
                      ) : (
                        <Unlock className="h-3 w-3 text-[var(--text-muted)]" />
                      )}
                      <span className="font-mono-num font-medium">{label}</span>
                      <span className="font-mono-num text-[10px] text-[var(--text-muted)]">{aaLen}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeSegment(idx)}
                      aria-label={`Supprimer ${label}`}
                      className="ml-0.5 cursor-pointer rounded p-0.5 text-[var(--text-muted)] opacity-70 hover:bg-[var(--bg-hover)] hover:text-[var(--status-fail)] hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          )}
        </div>

        {/* Inline segment editor */}
        <AnimatePresence initial={false}>
          {editingSeg && editingIndex >= 0 && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
              className="mt-2 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2"
            >
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                {editingSeg.kind === "variable" ? "Segment variable" : "Segment verrouillé"}
              </span>

              {editingSeg.kind === "variable" ? (
                <div className="flex items-center gap-1.5">
                  <label className="text-[11px] text-[var(--text-muted)]">Min</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={editingSeg.min}
                    onChange={(e) => {
                      const val = Math.max(1, Number(e.target.value) || 1);
                      updateSegment(editingIndex, {
                        min: val,
                        max: Math.max(val, editingSeg.max),
                      });
                    }}
                    className="font-mono-num h-7 w-16 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)]"
                  />
                  <label className="text-[11px] text-[var(--text-muted)]">Max</label>
                  <input
                    type="number"
                    min={editingSeg.min}
                    max={500}
                    value={editingSeg.max}
                    onChange={(e) => {
                      const val = Math.max(editingSeg.min, Number(e.target.value) || editingSeg.min);
                      updateSegment(editingIndex, { max: val });
                    }}
                    className="font-mono-num h-7 w-16 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)]"
                  />
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <label className="text-[11px] text-[var(--text-muted)]">Chaîne</label>
                  <input
                    type="text"
                    maxLength={1}
                    value={editingSeg.chain}
                    onChange={(e) =>
                      updateSegment(editingIndex, {
                        chain: (e.target.value || "A").toUpperCase().replace(/[^A-Z]/g, "") || "A",
                      })
                    }
                    className="font-mono-num h-7 w-10 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-center text-[12px] text-[var(--text-primary)]"
                  />
                  <label className="text-[11px] text-[var(--text-muted)]">Début</label>
                  <input
                    type="number"
                    min={1}
                    value={editingSeg.start}
                    onChange={(e) => {
                      const val = Math.max(1, Number(e.target.value) || 1);
                      updateSegment(editingIndex, {
                        start: val,
                        end: Math.max(val, editingSeg.end),
                      });
                    }}
                    className="font-mono-num h-7 w-16 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)]"
                  />
                  <label className="text-[11px] text-[var(--text-muted)]">Fin</label>
                  <input
                    type="number"
                    min={editingSeg.start}
                    value={editingSeg.end}
                    onChange={(e) => {
                      const val = Math.max(editingSeg.start, Number(e.target.value) || editingSeg.start);
                      updateSegment(editingIndex, { end: val });
                    }}
                    className="font-mono-num h-7 w-16 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)]"
                  />
                </div>
              )}

              <div className="ml-auto flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={editingIndex === 0}
                  onClick={() => moveSegment(editingIndex, -1)}
                  title="Déplacer à gauche"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={editingIndex === segments.length - 1}
                  onClick={() => moveSegment(editingIndex, 1)}
                  title="Déplacer à droite"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Action row */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] pt-2">
          <Button variant="secondary" size="sm" onClick={addVariableSegment}>
            <Plus className="h-3 w-3" />
            Variable
          </Button>
          <Button variant="secondary" size="sm" onClick={addFixedSegment}>
            <Lock className="h-3 w-3" />
            Verrouillé
          </Button>
          <span className="font-mono-num ml-auto text-[11px] text-[var(--text-muted)]">
            Cible : [{minLength}–{maxLength} AA]
          </span>
        </div>
      </div>

      {/* Real-time validation error + 1-click auto-sync length fix */}
      {!validation.ok && validation.error && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-fail)]/35 bg-[var(--status-fail-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--status-fail)]">
          <div className="flex items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{validation.error}</span>
          </div>
          {canAutoSyncLength && (
            <button
              type="button"
              onClick={() =>
                onSyncLengthRange?.([
                  Math.max(30, parsed.totalMin),
                  Math.min(500, Math.max(parsed.totalMin + 1, parsed.totalMax)),
                ])
              }
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Wand2 className="h-3 w-3 text-[var(--accent)]" />
              Recaler [{parsed.totalMin}–{Math.max(parsed.totalMin + 1, parsed.totalMax)} AA]
            </button>
          )}
        </div>
      )}

      {/* Structural architectural hints */}
      {validation.ok && archStats.hints.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/35 bg-[var(--status-warn-soft)] px-2.5 py-1.5 text-[11px] text-[var(--status-warn)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{archStats.hints.join(" ")}</span>
        </div>
      )}
    </div>
  );
}
