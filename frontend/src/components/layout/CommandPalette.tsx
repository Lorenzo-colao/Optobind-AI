import { useEffect } from "react";
import { Command } from "cmdk";
import {
  Activity,
  BarChart3,
  Box,
  Columns2,
  Cpu,
  FlaskConical,
  LayoutDashboard,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import type { PresetItem, RunSummary } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";

export function CommandPalette({
  runs = [],
  presets = [],
}: {
  runs?: RunSummary[];
  presets?: PresetItem[];
}) {
  const open = useStudioStore((s) => s.commandOpen);
  const setOpen = useStudioStore((s) => s.setCommandOpen);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const setCurrentRunId = useStudioStore((s) => s.setCurrentRunId);
  const setDraftConfig = useStudioStore((s) => s.setDraftConfig);
  const toggleTheme = useStudioStore((s) => s.toggleTheme);
  const toggleDensity = useStudioStore((s) => s.toggleDensity);
  const mockMode = useStudioStore((s) => s.mockMode);
  const setMockMode = useStudioStore((s) => s.setMockMode);
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!open);
      } else if (e.key === "?" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        useStudioStore.getState().setShortcutsOpen(true);
      } else if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const runAction = (fn: () => void) => {
    fn();
    setOpen(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 pt-[12vh] backdrop-blur-[6px]"
      onMouseDown={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Palette de commandes"
        className="w-[min(92vw,560px)] overflow-hidden rounded-[11px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]/90 shadow-[var(--shadow-popover)] backdrop-blur-2xl"
        style={{ animation: "popover-glide-in 150ms cubic-bezier(0.22, 1, 0.36, 1) forwards" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <Command label="Palette de commandes OptoBind Studio">
          <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5">
            <Search className="h-4 w-4 text-[var(--accent)]" />
            <Command.Input
              autoFocus
              placeholder="Aller vers une vue, un run, un preset ou une action..."
              className="h-12 w-full bg-transparent text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            <kbd className="font-mono-num shrink-0 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] shadow-[0_1px_0_rgba(0,0,0,0.35)]">
              ESC
            </kbd>
          </div>
          <Command.List className="max-h-[340px] overflow-y-auto p-2">
            <Command.Empty className="py-6 text-center text-[12px] text-[var(--text-muted)]">
              Aucun résultat trouvé.
            </Command.Empty>

            <Command.Group heading="Navigation" className="text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
              <CommandItem icon={LayoutDashboard} onSelect={() => runAction(() => setActiveView("overview"))}>
                Vue d'ensemble
              </CommandItem>
              <CommandItem icon={Box} onSelect={() => runAction(() => setActiveView("builder"))}>
                Préparation Cible & Contigs
              </CommandItem>
              <CommandItem icon={Activity} onSelect={() => runAction(() => setActiveView("pipeline"))}>
                Pipeline Studio (11 étapes)
              </CommandItem>
              <CommandItem icon={BarChart3} onSelect={() => runAction(() => setActiveView("analytics"))}>
                Explorateur & Analytics
              </CommandItem>
              <CommandItem icon={Columns2} onSelect={() => runAction(() => setActiveView("compare"))}>
                Comparateur (2–4 candidats)
              </CommandItem>
            </Command.Group>

            {runs.length > 0 && (
              <Command.Group heading="Campagnes récentes" className="mt-1 text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
                {runs.slice(0, 8).map((r) => (
                  <CommandItem
                    key={r.run_id}
                    icon={FlaskConical}
                    onSelect={() =>
                      runAction(() => {
                        setCurrentRunId(r.run_id);
                        setActiveView("analytics");
                      })
                    }
                    right={`${r.n_passed}/${r.n_validated} PASS`}
                  >
                    <span className="font-mono-num">{r.run_id}</span>
                  </CommandItem>
                ))}
              </Command.Group>
            )}

            {presets.length > 0 && (
              <Command.Group heading="Appliquer un preset" className="mt-1 text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
                {presets.map((p) => (
                  <CommandItem
                    key={p.id}
                    icon={SlidersHorizontal}
                    onSelect={() =>
                      runAction(() => {
                        setDraftConfig(structuredClone(p.config));
                        setActiveView("pipeline");
                      })
                    }
                  >
                    {p.name}
                  </CommandItem>
                ))}
              </Command.Group>
            )}

            <Command.Group heading="Actions système" className="mt-1 text-[11px] font-medium text-[var(--text-muted)] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
              <CommandItem icon={Cpu} onSelect={() => runAction(() => setColabModalOpen(true))}>
                Configurer le runtime Google Colab GPU
              </CommandItem>
              <CommandItem icon={Sun} onSelect={() => runAction(toggleTheme)}>
                Basculer thème clair / sombre
              </CommandItem>
              <CommandItem icon={Moon} onSelect={() => runAction(toggleDensity)}>
                Basculer densité Confort / Compact
              </CommandItem>
              <CommandItem icon={FlaskConical} onSelect={() => runAction(() => setMockMode(!mockMode))}>
                {mockMode ? "Désactiver le Mode Démo (mock)" : "Activer le Mode Démo (520 candidats)"}
              </CommandItem>
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}

function CommandItem({
  icon: Icon,
  children,
  right,
  onSelect,
}: {
  icon: typeof LayoutDashboard;
  children: React.ReactNode;
  right?: string;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      onSelect={onSelect}
      className="flex h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-[13px] text-[var(--text-primary)] aria-selected:bg-[var(--accent-soft)] aria-selected:text-[var(--accent)]"
    >
      <Icon className="h-3.5 w-3.5 shrink-0 opacity-75" />
      <span className="flex-1 truncate">{children}</span>
      {right && <span className="font-mono-num text-[11px] text-[var(--text-muted)]">{right}</span>}
    </Command.Item>
  );
}
