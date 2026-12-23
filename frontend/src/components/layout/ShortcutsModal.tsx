import { Dialog, DialogContent } from "@/ui/design-system";
import { useStudioStore } from "@/store/useStudioStore";

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl + K / ⌘K", "Ouvrir la palette de commandes"],
  ["?", "Afficher cette aide"],
  ["1 – 5", "Basculer entre les 5 espaces (Vue d'ensemble → Comparateur)"],
  ["Échap", "Fermer la modale / palette active"],
];

export function ShortcutsModal() {
  const open = useStudioStore((s) => s.shortcutsOpen);
  const setOpen = useStudioStore((s) => s.setShortcutsOpen);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        title="Raccourcis clavier"
        description="Navigation rapide dans OptoBind Studio v2."
      >
        <dl className="divide-y divide-[var(--border)]">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key} className="flex items-center justify-between py-2.5 text-[13px]">
              <dt className="text-[var(--text-secondary)]">{label}</dt>
              <dd className="font-mono-num rounded border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-primary)]">
                {key}
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
