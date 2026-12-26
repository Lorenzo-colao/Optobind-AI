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

  const sidebarEase = "ease-[cubic-bezier(0.22,1,0.36,1)]";

  return (
    <aside
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "flex h-full shrink-0 flex-col overflow-hidden border-r border-[var(--border)] bg-[var(--bg-rail)] will-change-[width] transition-[width] duration-[300ms]",
        sidebarEase,
        collapsed ? "w-[68px]" : "w-[244px]",
      )}
    >
      {/* Brand header — exact 52px height aligned with .ide-header across all 6 tabs */}
      <div className="flex h-[52px] shrink-0 items-center border-b border-[var(--border)] px-3">
        <div
          aria-hidden={collapsed}
          className={cn(
            "flex min-w-0 items-center gap-2.5 overflow-hidden whitespace-nowrap pl-1.5 transition-[max-width,opacity,transform] duration-[280ms]",
            sidebarEase,
            collapsed
              ? "pointer-events-none max-w-0 -translate-x-2 opacity-0"
              : "max-w-[172px] translate-x-0 opacity-100 delay-[40ms]",
          )}
        >
          <span className="flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-[7px] bg-gradient-to-br from-[#10b981] to-[#2563eb] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]">
            <FlaskConical className="h-3.5 w-3.5" />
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

        <InfoTooltip
          content={collapsed ? "Déplier la barre latérale" : "Replier la barre latérale"}
          side="right"
          disabled={!collapsed}
        >
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? "Déplier la barre latérale" : "Replier la barre latérale"}
            className={cn(
              "ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-[var(--text-muted)] transition-[margin,background-color,color] duration-[300ms] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
              sidebarEase,
              collapsed ? "mr-[6px]" : "mr-0",
            )}
          >
            <span className="relative flex h-4 w-4 items-center justify-center">
              <PanelLeftClose
                className={cn(
                  "absolute h-4 w-4 transition-[opacity,transform] duration-[220ms]",
                  sidebarEase,
                  collapsed ? "scale-75 -rotate-12 opacity-0" : "scale-100 rotate-0 opacity-100",
                )}
              />
              <PanelLeftOpen
                className={cn(
                  "absolute h-4 w-4 transition-[opacity,transform] duration-[220ms]",
                  sidebarEase,
                  collapsed ? "scale-100 rotate-0 opacity-100" : "scale-75 rotate-12 opacity-0",
                )}
              />
            </span>
          </button>
        </InfoTooltip>
      </div>

      {/* Quick Search Pill — icon permanently locked at center of collapsed rail */}
      <div className="shrink-0 px-3 pt-3 pb-3">
        <InfoTooltip content="Palette de commandes (Ctrl+K)" side="right" disabled={!collapsed}>
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="flex h-9 w-full cursor-pointer items-center overflow-hidden rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-0 text-[12.5px] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
            title="Palette de commandes (Ctrl+K)"
          >
            <span className="flex h-full w-[42px] shrink-0 items-center justify-center">
              <Search className="h-3.5 w-3.5 shrink-0" />
            </span>
            <span
              aria-hidden={collapsed}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 pr-2.5 whitespace-nowrap transition-[opacity,transform] duration-[200ms]",
                sidebarEase,
                collapsed
                  ? "pointer-events-none -translate-x-2 opacity-0"
                  : "translate-x-0 opacity-100 delay-[55ms]",
              )}
            >
              <span className="flex-1 truncate text-left">Rechercher…</span>
              <kbd className="font-mono-num shrink-0 rounded-[5px] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] shadow-xs">
                ⌘K
              </kbd>
            </span>
          </button>
        </InfoTooltip>
      </div>

      {/* Grouped Workflow Navigation — zero DOM unmount/remount, icons locked at fixed X */}
      <nav
        className={cn(
          "flex-1 overflow-x-hidden overflow-y-auto px-3 py-1 transition-[gap] duration-[280ms]",
          sidebarEase,
        )}
        aria-label="Navigation principale"
      >
        {NAV_GROUPS.map((group, groupIdx) => (
          <div
            key={group.title}
            className={cn(
              "space-y-1 transition-[margin] duration-[280ms]",
              sidebarEase,
              groupIdx > 0 && (collapsed ? "mt-2.5" : "mt-4"),
            )}
          >
            {/* Group title smoothly collapses height & fades without shifting icon X */}
            <div className="relative">
              <div
                aria-hidden={collapsed}
                className={cn(
                  "overflow-hidden px-3 whitespace-nowrap text-[10.5px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase transition-[max-height,opacity,margin,transform] duration-[240ms]",
                  sidebarEase,
                  collapsed
                    ? "pointer-events-none mb-0 max-h-0 -translate-x-1.5 opacity-0"
                    : "mb-1 max-h-5 translate-x-0 opacity-100 delay-[40ms]",
                )}
              >
                {group.title}
              </div>
              {groupIdx > 0 && (
                <div
                  aria-hidden="true"
                  className={cn(
                    "mx-2.5 h-px bg-[var(--border)] transition-[opacity,margin] duration-[240ms]",
                    sidebarEase,
                    collapsed ? "mb-2 opacity-100 delay-[60ms]" : "mb-0 opacity-0",
                  )}
                />
              )}
            </div>

            {group.items.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <InfoTooltip
                  key={item.id}
                  content={`${item.label} (${item.shortcut})`}
                  side="right"
                  disabled={!collapsed}
                >
                  <button
                    type="button"
                    onClick={() => setActiveView(item.id)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex h-9 w-full cursor-pointer items-center overflow-hidden rounded-[7px] px-0 text-[13px] font-medium transition-colors",
                      active
                        ? "text-[var(--accent)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    {active && (
                      <>
                        <motion.span
                          layoutId="sidebar-active-pill"
                          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute inset-0 rounded-[7px] bg-[var(--accent-soft)]"
                        />
                        <motion.span
                          layoutId="sidebar-active-bar"
                          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute top-2 bottom-2 left-0 w-[2.5px] rounded-r-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                        />
                      </>
                    )}
                    <span className="relative z-10 flex h-full w-[44px] shrink-0 items-center justify-center">
                      <Icon
                        className={cn(
                          "h-[17px] w-[17px]",
                          active ? "text-[var(--accent)]" : "text-[var(--text-muted)]",
                        )}
                      />
                      {item.id === "compare" && compareCount > 0 && (
                        <span
                          aria-hidden={!collapsed}
                          className={cn(
                            "absolute top-1.5 right-2 h-2 w-2 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-rail)] transition-[opacity,transform] duration-[200ms]",
                            collapsed ? "scale-100 opacity-100 delay-[90ms]" : "scale-50 opacity-0",
                          )}
                        />
                      )}
                    </span>
                    <span
                      aria-hidden={collapsed}
                      className={cn(
                        "relative z-10 flex min-w-0 flex-1 items-center gap-2 pr-2.5 whitespace-nowrap transition-[opacity,transform] duration-[200ms]",
                        sidebarEase,
                        collapsed
                          ? "pointer-events-none -translate-x-2 opacity-0"
                          : "translate-x-0 opacity-100 delay-[50ms]",
                      )}
                    >
                      <span className="flex-1 truncate text-left">{item.label}</span>
                      {item.id === "compare" && compareCount > 0 && (
                        <span className="font-mono-num shrink-0 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          {compareCount}
                        </span>
                      )}
                    </span>
                  </button>
                </InfoTooltip>
              );
            })}

            {/* Always-accessible Live Run & Run History Tab under Conception */}
            {group.title === "Conception" && (() => {
              const liveActive = activeView === "live-run";
              return (
                <InfoTooltip
                  key="live-run-tip"
                  content={
                    activeJobId
                      ? `Run en direct : ${activeJobId} (${isJobCompleted ? "Terminé" : `${jobPct}%`})`
                      : "Run en direct & historique (6)"
                  }
                  side="right"
                  disabled={!collapsed}
                >
                  <button
                    type="button"
                    onClick={() => setActiveView("live-run")}
                    aria-current={liveActive ? "page" : undefined}
                    className={cn(
                      "relative flex h-9 w-full cursor-pointer items-center overflow-hidden rounded-[7px] px-0 text-[13px] font-medium transition-colors",
                      liveActive
                        ? "text-[var(--accent)]"
                        : activeJobId
                          ? "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    {liveActive && (
                      <>
                        <motion.span
                          layoutId="sidebar-active-pill"
                          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute inset-0 rounded-[7px] bg-[var(--accent-soft)]"
                        />
                        <motion.span
                          layoutId="sidebar-active-bar"
                          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute top-2 bottom-2 left-0 w-[2.5px] rounded-r-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                        />
                      </>
                    )}
                    <span className="relative z-10 flex h-full w-[44px] shrink-0 items-center justify-center">
                      <span className="relative flex h-[17px] w-[17px] items-center justify-center">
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
                    </span>
                    <span
                      aria-hidden={collapsed}
                      className={cn(
                        "relative z-10 flex min-w-0 flex-1 items-center gap-2 pr-2.5 whitespace-nowrap transition-[opacity,transform] duration-[200ms]",
                        sidebarEase,
                        collapsed
                          ? "pointer-events-none -translate-x-2 opacity-0"
                          : "translate-x-0 opacity-100 delay-[50ms]",
                      )}
                    >
                      <span className="flex-1 truncate text-left">Run en direct</span>
                      {activeJobId && (isJobRunning || isJobCompleted || isJobFailed) && (
                        <span
                          className={cn(
                            "font-mono-num shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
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
                    </span>
                  </button>
                </InfoTooltip>
              );
            })()}
          </div>
        ))}
      </nav>

      {/* Bottom Dock: Smoothly Morphing GPU Pill + Controls Bar */}
      <div className="shrink-0 space-y-2 border-t border-[var(--border)] p-3">
        <InfoTooltip
          content={
            isConnected
              ? `${gpuShortName}${vramTotalGb > 0 ? ` (${vramUsedGb.toFixed(0)}/${vramTotalGb.toFixed(0)} Go)` : ""}`
              : "Connecter Colab GPU"
          }
          side="right"
          disabled={!collapsed}
        >
          <button
            type="button"
            onClick={() => setColabModalOpen(true)}
            aria-label="Runtime GPU"
            className="flex w-full cursor-pointer flex-col overflow-hidden rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/75 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
          >
            <div className="flex h-9 w-full items-center">
              <span className="relative flex h-full w-[42px] shrink-0 items-center justify-center">
                <Cpu
                  className={cn(
                    "h-4 w-4 transition-colors",
                    mockMode
                      ? "text-[var(--status-warn)]"
                      : isConnected
                        ? "text-[var(--status-pass)]"
                        : "text-[var(--text-muted)]",
                  )}
                />
                <span
                  className={cn(
                    "absolute top-2 right-2.5 h-1.5 w-1.5 rounded-full",
                    mockMode
                      ? "bg-[var(--status-warn)]"
                      : isConnected
                        ? "bg-[var(--status-pass)]"
                        : "bg-[var(--text-muted)]/50",
                  )}
                />
              </span>
              <div
                aria-hidden={collapsed}
                className={cn(
                  "flex min-w-0 flex-1 items-center justify-between gap-2 pr-3 whitespace-nowrap transition-[opacity,transform] duration-[200ms]",
                  sidebarEase,
                  collapsed
                    ? "pointer-events-none -translate-x-2 opacity-0"
                    : "translate-x-0 opacity-100 delay-[50ms]",
                )}
              >
                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {mockMode ? "Mode Démo" : isConnected ? gpuShortName : "Colab GPU"}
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
            </div>

            {isConnected && vramTotal > 0 && (
              <div
                className={cn(
                  "overflow-hidden px-3 transition-[max-height,opacity,padding] duration-[240ms]",
                  sidebarEase,
                  collapsed ? "max-h-0 pb-0 opacity-0" : "max-h-4 pb-2 opacity-100 delay-[60ms]",
                )}
              >
                <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                    style={{ width: `${vramUsedPct}%` }}
                  />
                </div>
              </div>
            )}
          </button>
        </InfoTooltip>

        {/* Controls dock: smooth height & cross-fade between horizontal row and vertical icon stack */}
        <div
          className={cn(
            "relative overflow-hidden rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] transition-[height] duration-[300ms]",
            sidebarEase,
            collapsed ? "h-[130px]" : "h-[38px]",
          )}
        >
          {/* Expanded Horizontal Bar */}
          <div
            aria-hidden={collapsed}
            className={cn(
              "absolute inset-x-0 top-0 flex h-[36px] items-center gap-1 p-1 transition-[opacity,transform] duration-[200ms]",
              sidebarEase,
              collapsed
                ? "pointer-events-none scale-95 opacity-0"
                : "scale-100 opacity-100 delay-[70ms]",
            )}
          >
            <InfoTooltip content={theme === "dark" ? "Mode clair" : "Mode sombre"} side="top">
              <button
                type="button"
                tabIndex={collapsed ? -1 : 0}
                onClick={toggleTheme}
                aria-label="Basculer le thème"
                className="flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                <span>{theme === "dark" ? "Clair" : "Sombre"}</span>
              </button>
            </InfoTooltip>
            <InfoTooltip content={`Densité : ${density === "comfort" ? "Confort" : "Compact"}`} side="top">
              <button
                type="button"
                tabIndex={collapsed ? -1 : 0}
                onClick={toggleDensity}
                aria-label="Basculer la densité"
                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
            </InfoTooltip>
            <InfoTooltip content={mockMode ? "Quitter le mode Démo" : "Activer le mode Démo (520 designs)"} side="top">
              <button
                type="button"
                tabIndex={collapsed ? -1 : 0}
                onClick={() => setMockMode(!mockMode)}
                aria-label="Basculer le mode Démo"
                className={cn(
                  "flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[5px] transition-colors",
                  mockMode
                    ? "bg-[var(--status-warn-soft)] text-[var(--status-warn)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]",
                )}
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>
            </InfoTooltip>
            <InfoTooltip content="Raccourcis clavier (?)" side="top">
              <button
                type="button"
                tabIndex={collapsed ? -1 : 0}
                onClick={() => setShortcutsOpen(true)}
                aria-label="Raccourcis clavier"
                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </button>
            </InfoTooltip>
          </div>

          {/* Collapsed Vertical Icon Stack */}
          <div
            aria-hidden={!collapsed}
            className={cn(
              "absolute inset-x-0 top-0 flex flex-col items-center gap-1 p-1 transition-[opacity,transform] duration-[200ms]",
              sidebarEase,
              collapsed
                ? "scale-100 opacity-100 delay-[80ms]"
                : "pointer-events-none scale-95 opacity-0",
            )}
          >
            <InfoTooltip content={theme === "dark" ? "Mode clair" : "Mode sombre"} side="right">
              <button
                type="button"
                tabIndex={collapsed ? 0 : -1}
                onClick={toggleTheme}
                aria-label="Basculer le thème"
                className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </button>
            </InfoTooltip>
            <InfoTooltip content={`Densité : ${density === "comfort" ? "Confort" : "Compact"}`} side="right">
              <button
                type="button"
                tabIndex={collapsed ? 0 : -1}
                onClick={toggleDensity}
                aria-label="Basculer la densité"
                className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
            </InfoTooltip>
            <InfoTooltip content={mockMode ? "Quitter le mode Démo" : "Activer le mode Démo (520 designs)"} side="right">
              <button
                type="button"
                tabIndex={collapsed ? 0 : -1}
                onClick={() => setMockMode(!mockMode)}
                aria-label="Basculer le mode Démo"
                className={cn(
                  "flex h-7 w-full cursor-pointer items-center justify-center rounded-[5px] transition-colors",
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
                tabIndex={collapsed ? 0 : -1}
                onClick={() => setShortcutsOpen(true)}
                aria-label="Raccourcis clavier"
                className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </button>
            </InfoTooltip>
          </div>
        </div>
      </div>
    </aside>
  );
}
