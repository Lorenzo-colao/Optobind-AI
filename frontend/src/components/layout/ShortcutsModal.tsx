import { Dialog, DialogContent } from "@/ui/design-system";
import { useStudioStore } from "@/store/useStudioStore";

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl + K / ⌘K", "Ouvrir la palette de commandes"],
  ["?", "Afficher cette aide"],
  ["1 – 6", "Basculer entre les 6 espaces (Vue d'ensemble → Run en direct)"],
  ["↑ / ↓  ou  j / k", "Naviguer entre les candidats dans l'Explorateur"],
  ["/", "Rechercher un variant dans l'Explorateur"],
  ["Échap", "Fermer la modale / palette active"],
];

export function ShortcutsModal() {
  const open = useStudioStore((s) => s.shortcutsOpen);
  const setOpen = useStudioStore((s) => s.setShortcutsOpen);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        title="Raccourcis clavier"
        description="Navigation rapide dans OptoBind Studio."
      >
        <dl className="divide-y divide-[var(--border)]">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key} className="flex items-center justify-between py-2.5 text-[13px]">
              <dt className="text-[var(--text-secondary)]">{label}</dt>
              <dd className="font-mono-num rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] shadow-[0_1px_0_rgba(0,0,0,0.35)]">
                {key}
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
