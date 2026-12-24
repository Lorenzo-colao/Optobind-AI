import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { api } from "@/api/client";
import type { AppView } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { Button, Dialog, DialogContent, ErrorBoundary } from "@/ui/design-system";
import { CommandPalette } from "./CommandPalette";
import { ShortcutsModal } from "./ShortcutsModal";
import { SidebarRail } from "./SidebarRail";

export interface AppShellProps {
  views: Record<AppView, React.ReactNode>;
}

const KEY_TO_VIEW: Record<string, AppView> = {
  "1": "overview",
  "2": "builder",
  "3": "pipeline",
  "4": "analytics",
  "5": "compare",
  "6": "live-run",
};

export function AppShell({ views }: AppShellProps) {
  const activeView = useStudioStore((s) => s.activeView);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const mockMode = useStudioStore((s) => s.mockMode);
  const activeJobId = useStudioStore((s) => s.activeJobId);
  const setActiveJobId = useStudioStore((s) => s.setActiveJobId);
  const setActiveJobMeta = useStudioStore((s) => s.setActiveJobMeta);
  const setLiveJobStatus = useStudioStore((s) => s.setLiveJobStatus);
  const setLiveJobError = useStudioStore((s) => s.setLiveJobError);
  const colabModalOpen = useStudioStore((s) => s.colabModalOpen);
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

  const [colabUrl, setColabUrl] = useState("");
  const [colabToken, setColabToken] = useState("");
  const [colabErr, setColabErr] = useState("");
  const [colabBusy, setColabBusy] = useState(false);

  const qc = useQueryClient();

  const workspaceQ = useQuery({
    queryKey: ["workspace", mockMode],
    queryFn: () => api.getWorkspace(),
    refetchInterval: mockMode ? false : 25_000,
  });

  const runsQ = useQuery({
    queryKey: ["runs", mockMode],
    queryFn: () => api.listRuns(),
  });

  const presetsQ = useQuery({
    queryKey: ["presets", mockMode],
    queryFn: () => api.listPresets(),
  });

  // Auto-reattach to any active running job on the server after page reload (Ctrl+Shift+R / F5)
  useEffect(() => {
    if (mockMode || activeJobId) return;
    let cancelled = false;
    api
      .listJobs()
      .then((jobs) => {
        if (cancelled || !jobs.length) return;
        const running = jobs.find(
          (j) => j.status === "running" || j.status === "starting" || j.status === "queued",
        );
        if (!running) return;
        setActiveJobId(running.run_id);
        setLiveJobStatus(running);
        setActiveJobMeta({
          runId: running.run_id,
          execMode: running.mode === "local_wsl" ? "local_wsl" : running.mode === "dry_run" ? "dry_run" : "colab",
          target: "",
          ligand: "",
          config: useStudioStore.getState().draftConfig,
          startedAt: Date.now() - Math.round((running.elapsed_sec ?? 0) * 1000),
        });
      })
      .catch(() => {
        /* server offline or no jobs */
      });
    return () => {
      cancelled = true;
    };
  }, [mockMode, activeJobId, setActiveJobId, setActiveJobMeta, setLiveJobStatus]);

  // Persistent app-level job stream so navigating between tabs never drops live telemetry
  useEffect(() => {
    if (!activeJobId) return;
    setLiveJobError(null);
    const unsubscribe = api.subscribeJobStream(
      activeJobId,
      (st) => {
        setLiveJobStatus(st);
      },
      (finalSt) => {
        setLiveJobStatus(finalSt);
        qc.invalidateQueries({ queryKey: ["runs"] });
      },
      (err) => {
        setLiveJobError(err.message);
      },
    );
    return () => {
      unsubscribe();
    };
  }, [activeJobId, mockMode, setLiveJobStatus, setLiveJobError, qc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (t instanceof HTMLElement && t.isContentEditable) return;
      const target = KEY_TO_VIEW[e.key];
      if (target) setActiveView(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setActiveView]);

  const handleConnect = async () => {
    setColabErr("");
    setColabBusy(true);
    try {
      await api.connectColab(colabUrl.trim(), colabToken.trim());
      await qc.invalidateQueries({ queryKey: ["workspace"] });
      setColabModalOpen(false);
    } catch (err) {
      setColabErr(err instanceof Error ? err.message : "Connexion impossible");
    } finally {
      setColabBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setColabBusy(true);
    try {
      await api.disconnectColab();
      await qc.invalidateQueries({ queryKey: ["workspace"] });
      setColabModalOpen(false);
    } finally {
      setColabBusy(false);
    }
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <SidebarRail colab={workspaceQ.data?.colab} />

      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={activeView}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -3 }}
            transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
            className="flex h-full min-h-0 w-full flex-col"
          >
            <ErrorBoundary label={activeView}>{views[activeView]}</ErrorBoundary>
          </motion.div>
        </AnimatePresence>
      </main>

      <CommandPalette runs={runsQ.data} presets={presetsQ.data} />
      <ShortcutsModal />

      <Dialog open={colabModalOpen} onOpenChange={setColabModalOpen}>
        <DialogContent
          title="Runtime GPU Google Colab"
          description="Connectez l'URL publique trycloudflare.com exposée par colab_worker.py pour lancer vos campagnes GPU."
        >
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                URL publique du worker
              </label>
              <input
                type="url"
                value={colabUrl}
                onChange={(e) => setColabUrl(e.target.value)}
                placeholder="https://xxx.trycloudflare.com"
                className="font-mono-num h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                Jeton optionnel (X-Optobind-Token)
              </label>
              <input
                type="password"
                value={colabToken}
                onChange={(e) => setColabToken(e.target.value)}
                placeholder="Laisser vide si aucun jeton configuré"
                className="font-mono-num h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            {colabErr && (
              <p className="rounded-[var(--radius-sm)] border border-[var(--status-fail)]/30 bg-[var(--status-fail-soft)] px-3 py-2 text-[12px] text-[var(--status-fail)]">
                {colabErr}
              </p>
            )}
            <div className="flex items-center justify-between pt-2">
              {workspaceQ.data?.colab?.connected ? (
                <Button variant="danger" size="sm" onClick={handleDisconnect} disabled={colabBusy}>
                  Déconnecter
                </Button>
              ) : (
                <span className="text-[11px] text-[var(--text-muted)]">Mode Local WSL2 &amp; Démo toujours disponibles.</span>
              )}
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setColabModalOpen(false)}>
                  Annuler
                </Button>
                <Button variant="primary" size="sm" onClick={handleConnect} disabled={colabBusy || !colabUrl.trim()}>
                  {colabBusy ? "Connexion..." : "Connecter"}
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
