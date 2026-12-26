import { motion } from "framer-motion";
import {
  Activity,
  BarChart3,
  Box,
  Columns2,
  Cpu,
  FlaskConical,
  HelpCircle,
  LayoutDashboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from "lucide-react";
import type { AppView, ColabHealth } from "@/api/types";
import { parseLiveRunTelemetry } from "@/features/live-run/parseLiveRunTelemetry";
import { useStudioStore } from "@/store/useStudioStore";
import { cn, InfoTooltip } from "@/ui/design-system";

interface NavGroup {
  title: string;
  items: Array<{
    id: AppView;
    label: string;
    hint: string;
    icon: typeof LayoutDashboard;
    shortcut: string;
  }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: "Tableau de bord",
    items: [
      { id: "overview", label: "Vue d'ensemble", hint: "KPIs & campagnes", icon: LayoutDashboard, shortcut: "1" },
    ],
  },
  {
    title: "Conception",
    items: [
      { id: "builder", label: "Cible & Contigs", hint: "PDB & motifs 3D", icon: Box, shortcut: "2" },
      { id: "pipeline", label: "Pipeline Studio", hint: "Config & GPU", icon: Activity, shortcut: "3" },
    ],
  },
  {
    title: "Résultats",
    items: [
      { id: "analytics", label: "Explorateur", hint: "Pareto & 3D", icon: BarChart3, shortcut: "4" },
      { id: "compare", label: "Comparateur", hint: "2–4 finalistes", icon: Columns2, shortcut: "5" },
    ],
  },
];

export function SidebarRail({ colab }: { colab?: ColabHealth }) {
  const activeView = useStudioStore((s) => s.activeView);
  const setActiveView = useStudioStore((s) => s.setActiveView);
  const collapsed = useStudioStore((s) => s.sidebarCollapsed);
  const setCollapsed = useStudioStore((s) => s.setSidebarCollapsed);
  const theme = useStudioStore((s) => s.theme);
  const toggleTheme = useStudioStore((s) => s.toggleTheme);
  const density = useStudioStore((s) => s.density);
  const toggleDensity = useStudioStore((s) => s.toggleDensity);
  const mockMode = useStudioStore((s) => s.mockMode);
  const setMockMode = useStudioStore((s) => s.setMockMode);
  const compareCount = useStudioStore((s) => s.compareSelection.length);
  const activeJobId = useStudioStore((s) => s.activeJobId);
  const liveJobStatus = useStudioStore((s) => s.liveJobStatus);
  const setCommandOpen = useStudioStore((s) => s.setCommandOpen);
  const setShortcutsOpen = useStudioStore((s) => s.setShortcutsOpen);
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

  const isConnected = Boolean(colab?.connected);
  const isJobRunning =
    liveJobStatus?.status === "running" ||
    liveJobStatus?.status === "starting" ||
    liveJobStatus?.status === "queued";
  const isJobCompleted = liveJobStatus?.status === "completed";
  const isJobFailed = liveJobStatus?.status === "failed";
  const jobPct = liveJobStatus ? parseLiveRunTelemetry(liveJobStatus).computedProgressPct : 0;
  const vramTotal = colab?.vram_total_mb ?? 0;
  const vramFree = colab?.vram_free_mb ?? 0;
  const vramUsedGb = vramTotal > 0 ? Math.max(0, (vramTotal - vramFree) / 1024) : 0;
  const vramTotalGb = vramTotal > 0 ? vramTotal / 1024 : 0;
  const vramUsedPct =
    vramTotal > 0 ? Math.max(0, Math.min(100, ((vramTotal - vramFree) / vramTotal) * 100)) : 0;
  const gpuShortName = colab?.gpu_name
    ? colab.gpu_name.replace(/^NVIDIA\s+/i, "").replace(/-SXM4-/i, " ")
    : "Colab GPU";

  return (
    <aside
      className={cn(
        "flex h-full shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-rail)] transition-[width] duration-200",
        collapsed ? "w-[68px]" : "w-[244px]",
      )}
    >
      {/* Brand header */}
      <div className="flex h-[60px] items-center justify-between px-4">
        {!collapsed && (
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--accent-solid)] text-white shadow-xs">
              <FlaskConical className="h-4 w-4" />
            </span>
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[14px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                OptoBind
              </div>
              <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                Protein Studio
              </div>
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? "Déplier la barre latérale" : "Replier la barre latérale"}
          className={cn(
            "flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
            collapsed && "mx-auto",
          )}
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </button>
      </div>

      {/* Quick Search Pill */}
      <div className="px-3 pb-3">
        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className={cn(
            "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] bg-[var(--bg-subtle)] px-3 text-[12.5px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]",
            collapsed && "justify-center px-0",
          )}
          title="Palette de commandes (Ctrl+K)"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          {!collapsed && (
            <>
              <span className="flex-1 text-left">Rechercher…</span>
              <kbd className="font-mono-num rounded-[5px] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] shadow-xs">
                ⌘K
              </kbd>
            </>
          )}
        </button>
      </div>

      {/* Grouped Workflow Navigation */}
      <nav className="flex-1 space-y-4 overflow-y-auto px-3 py-1" aria-label="Navigation principale">
        {NAV_GROUPS.map((group) => (
          <div key={group.title} className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 pb-0.5 text-[10.5px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                {group.title}
              </div>
            )}
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              const btn = (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex h-9 w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 text-[13px] font-medium transition-colors",
                    collapsed && "justify-center px-0",
                    active
                      ? "text-[var(--accent)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="sidebar-active-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                      className="absolute inset-0 rounded-[10px] bg-[var(--accent-soft)]"
                    />
                  )}
                  <Icon
                    className={cn(
                      "relative z-10 h-[17px] w-[17px] shrink-0",
                      active ? "text-[var(--accent)]" : "text-[var(--text-muted)]",
                    )}
                  />
                  {!collapsed && (
                    <>
                      <span className="relative z-10 flex-1 truncate text-left">{item.label}</span>
                      {item.id === "compare" && compareCount > 0 && (
                        <span className="font-mono-num relative z-10 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          {compareCount}
                        </span>
                      )}
                    </>
                  )}
                </button>
              );
              return collapsed ? (
                <InfoTooltip key={item.id} content={`${item.label} (${item.shortcut})`} side="right">
                  {btn}
                </InfoTooltip>
              ) : (
                btn
              );
            })}

            {/* Always-accessible Live Run & Run History Tab under Conception */}
            {group.title === "Conception" && (() => {
              const liveActive = activeView === "live-run";
              const liveBtn = (
                <motion.button
                  key="live-run"
                  type="button"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  onClick={() => setActiveView("live-run")}
                  aria-current={liveActive ? "page" : undefined}
                  className={cn(
                    "relative flex h-9 w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 text-[13px] font-medium transition-colors",
                    collapsed && "justify-center px-0",
                    liveActive
                      ? "text-[var(--accent)]"
                      : activeJobId
                        ? "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {liveActive && (
                    <motion.span
                      layoutId="sidebar-active-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                      className="absolute inset-0 rounded-[10px] bg-[var(--accent-soft)]"
                    />
                  )}
                  <span className="relative z-10 flex h-[17px] w-[17px] shrink-0 items-center justify-center">
                    <Radio
                      className={cn(
                        "h-[17px] w-[17px]",
                        isJobRunning
                          ? "text-[var(--accent)]"
                          : isJobCompleted && activeJobId
                            ? "text-[var(--status-pass)]"
                            : isJobFailed && activeJobId
                              ? "text-[var(--status-fail)]"
                              : liveActive
                                ? "text-[var(--accent)]"
                                : "text-[var(--text-muted)]",
                      )}
                    />
                    {isJobRunning && (
                      <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse" />
                    )}
                  </span>
                  {!collapsed && (
                    <>
                      <span className="relative z-10 flex-1 truncate text-left">Run en direct</span>
                      {activeJobId && (isJobRunning || isJobCompleted || isJobFailed) && (
                        <span
                          className={cn(
                            "font-mono-num relative z-10 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
                            isJobCompleted
                              ? "bg-[var(--status-pass-soft)] text-[var(--status-pass)]"
                              : isJobFailed
                                ? "bg-[var(--status-fail-soft)] text-[var(--status-fail)]"
                                : "bg-[var(--accent-soft)] text-[var(--accent)]",
                          )}
                        >
                          {isJobCompleted ? "OK" : isJobFailed ? "ERR" : `${jobPct}%`}
                        </span>
                      )}
                    </>
                  )}
                </motion.button>
              );
              return collapsed ? (
                <InfoTooltip
                  key="live-run-tip"
                  content={
                    activeJobId
                      ? `Run en direct : ${activeJobId} (${isJobCompleted ? "Terminé" : `${jobPct}%`})`
                      : "Run en direct & historique (6)"
                  }
                  side="right"
                >
                  {liveBtn}
                </InfoTooltip>
              ) : (
                liveBtn
              );
            })()}
          </div>
        ))}
      </nav>

      {/* Bottom Dock: Compact GPU Card + Clean Single-Row Controls */}
      <div className="space-y-2 border-t border-[var(--border)] p-3">
        {!collapsed ? (
          <button
            type="button"
            onClick={() => setColabModalOpen(true)}
            className="w-full cursor-pointer rounded-[10px] border border-[var(--border)]/80 bg-[var(--bg-subtle)]/70 px-3 py-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                <span
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    mockMode
                      ? "bg-[var(--status-warn)]"
                      : isConnected
                        ? "bg-[var(--status-pass)]"
                        : "bg-[var(--text-muted)]/50",
                  )}
                />
                <span className="truncate">
                  {mockMode ? "Mode Démo" : isConnected ? gpuShortName : "Colab GPU"}
                </span>
              </span>
              {isConnected && vramTotalGb > 0 ? (
                <span className="font-mono-num shrink-0 text-[11px] text-[var(--text-muted)]">
                  {vramUsedGb.toFixed(0)}/{vramTotalGb.toFixed(0)} Go
                </span>
              ) : (
                <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                  {mockMode ? "Simulé" : isConnected ? "Actif" : "Hors ligne"}
                </span>
              )}
            </div>
            {isConnected && vramTotal > 0 && (
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                  style={{ width: `${vramUsedPct}%` }}
                />
              </div>
            )}
          </button>
        ) : (
          <InfoTooltip
            content={
              isConnected
                ? `${gpuShortName}${vramTotalGb > 0 ? ` (${vramUsedGb.toFixed(0)}/${vramTotalGb.toFixed(0)} Go)` : ""}`
                : "Connecter Colab GPU"
            }
            side="right"
          >
            <button
              type="button"
              onClick={() => setColabModalOpen(true)}
              aria-label="Runtime GPU"
              className="flex h-9 w-full cursor-pointer items-center justify-center rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <Cpu className={cn("h-4 w-4", isConnected && "text-[var(--status-pass)]")} />
            </button>
          </InfoTooltip>
        )}

        {/* Controls row: Theme, Density, Demo toggle, Shortcuts */}
        <div className={cn("flex items-center gap-1 rounded-[10px] bg-[var(--bg-subtle)] p-1", collapsed && "flex-col")}>
          <InfoTooltip content={theme === "dark" ? "Mode clair" : "Mode sombre"} side="right">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Basculer le thème"
              className="flex h-7 flex-1 cursor-pointer items-center justify-center gap-1 rounded-[7px] text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {!collapsed && <span>{theme === "dark" ? "Clair" : "Sombre"}</span>}
            </button>
          </InfoTooltip>
          <InfoTooltip content={`Densité : ${density === "comfort" ? "Confort" : "Compact"}`} side="right">
            <button
              type="button"
              onClick={toggleDensity}
              aria-label="Basculer la densité"
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          </InfoTooltip>
          <InfoTooltip content={mockMode ? "Quitter le mode Démo" : "Activer le mode Démo (520 designs)"} side="right">
            <button
              type="button"
              onClick={() => setMockMode(!mockMode)}
              aria-label="Basculer le mode Démo"
              className={cn(
                "flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] transition-colors",
                mockMode
                  ? "bg-[var(--status-warn-soft)] text-[var(--status-warn)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]",
              )}
            >
              <Sparkles className="h-3.5 w-3.5" />
            </button>
          </InfoTooltip>
          <InfoTooltip content="Raccourcis clavier (?)" side="right">
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Raccourcis clavier"
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
          </InfoTooltip>
        </div>
      </div>
    </aside>
  );
}
