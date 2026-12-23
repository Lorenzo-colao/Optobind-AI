import { useMemo, useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import type { PresetItem } from "@/api/types";
import type { PipelineConfig } from "@/schemas/pipelineConfig";
import { Badge, Button, Dialog, DialogContent, Switch, cn } from "@/ui/design-system";

export interface ConfigDiffModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draftConfig: PipelineConfig;
  presets: PresetItem[];
  initialPresetId?: string;
  onApplyPreset: (preset: PresetItem) => void;
}

function flattenObject(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj === null || obj === undefined) {
    if (prefix) out[prefix] = "null";
    return out;
  }
  if (Array.isArray(obj)) {
    out[prefix] = JSON.stringify(obj);
    return out;
  }
  if (typeof obj === "object") {
    const entries = Object.entries(obj as Record<string, unknown>);
    if (entries.length === 0 && prefix) {
      out[prefix] = "{}";
      return out;
    }
    for (const [k, v] of entries) {
      const nextKey = prefix ? `${prefix}.${k}` : k;
      flattenObject(v, nextKey, out);
    }
    return out;
  }
  out[prefix] = String(obj);
  return out;
}

export function ConfigDiffModal({
  open,
  onOpenChange,
  draftConfig,
  presets,
  initialPresetId,
  onApplyPreset,
}: ConfigDiffModalProps) {
  const [presetId, setPresetId] = useState<string>(initialPresetId || presets[0]?.id || "");
  const [onlyDiff, setOnlyDiff] = useState(true);

  const activePreset = useMemo(
    () => presets.find((p) => p.id === presetId) ?? presets[0] ?? null,
    [presets, presetId],
  );

  const rows = useMemo(() => {
    if (!activePreset) return [];
    const curFlat = flattenObject(draftConfig);
    const refFlat = flattenObject(activePreset.config);
    const allKeys = Array.from(new Set([...Object.keys(curFlat), ...Object.keys(refFlat)])).sort();
    return allKeys
      .map((key) => {
        const oldVal = refFlat[key] ?? "null";
        const newVal = curFlat[key] ?? "null";
        return { key, oldVal, newVal, changed: oldVal !== newVal };
      })
      .filter((r) => (onlyDiff ? r.changed : true));
  }, [draftConfig, activePreset, onlyDiff]);

  const totalChanged = useMemo(() => {
    if (!activePreset) return 0;
    const curFlat = flattenObject(draftConfig);
    const refFlat = flattenObject(activePreset.config);
    const allKeys = new Set([...Object.keys(curFlat), ...Object.keys(refFlat)]);
    let count = 0;
    for (const k of allKeys) {
      if ((refFlat[k] ?? "null") !== (curFlat[k] ?? "null")) count++;
    }
    return count;
  }, [draftConfig, activePreset]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Comparaison visuelle de configuration (Diff)"
        description="Comparez votre brouillon actuel face à n'importe quel preset enregistré."
        className="w-[min(94vw,860px)] p-0 overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-y border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-2.5">
          <div className="flex items-center gap-2">
            <label className="text-[12px] text-[var(--text-secondary)]">Preset de référence</label>
            <select
              value={activePreset?.id ?? ""}
              onChange={(e) => setPresetId(e.target.value)}
              className="h-7 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[12px] text-[var(--text-primary)]"
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <Badge tone={totalChanged > 0 ? "warn" : "pass"} mono>
              {totalChanged} diff{totalChanged > 1 ? "s" : ""}
            </Badge>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11.5px] text-[var(--text-secondary)]">Modifications uniquement</span>
            <Switch
              checked={onlyDiff}
              onCheckedChange={setOnlyDiff}
              aria-label="Afficher uniquement les différences"
            />
          </div>
        </div>

        <div className="max-h-[55vh] overflow-y-auto">
          {rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-[13px] text-[var(--text-muted)]">
              <Check className="h-5 w-5 text-[var(--status-pass)]" />
              <span>Aucune différence détectée avec « {activePreset?.name} ».</span>
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-[12px]">
              <thead className="sticky top-0 bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                <tr className="border-b border-[var(--border)]">
                  <th className="px-5 py-2">Paramètre (clé)</th>
                  <th className="px-3 py-2">Preset ({activePreset?.name})</th>
                  <th className="w-6 px-1 py-2 text-center" />
                  <th className="px-5 py-2">Brouillon actuel</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {rows.map((r) => (
                  <tr
                    key={r.key}
                    className={cn(
                      "h-[var(--row-height)]",
                      r.changed && "bg-[var(--accent-soft)]/45",
                    )}
                  >
                    <td className="font-mono-num px-5 py-1.5 text-[11.5px] text-[var(--text-primary)]">
                      {r.key}
                    </td>
                    <td className="font-mono-num px-3 py-1.5 text-[11.5px] text-[var(--text-muted)]">
                      {r.oldVal}
                    </td>
                    <td className="px-1 text-center text-[var(--text-muted)]">
                      {r.changed && <ArrowRight className="mx-auto h-3 w-3 text-[var(--accent)]" />}
                    </td>
                    <td
                      className={cn(
                        "font-mono-num px-5 py-1.5 text-[11.5px]",
                        r.changed ? "font-semibold text-[var(--accent)]" : "text-[var(--text-secondary)]",
                      )}
                    >
                      {r.newVal}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-surface)] px-5 py-3">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Fermer
          </Button>
          {activePreset && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                onApplyPreset(activePreset);
                onOpenChange(false);
              }}
            >
              Charger ce preset
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
