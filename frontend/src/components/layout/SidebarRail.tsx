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
  Search,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import type { AppView, ColabHealth } from "@/api/types";
import { useStudioStore } from "@/store/useStudioStore";
import { cn, InfoTooltip } from "@/ui/design-system";

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof LayoutDashboard; shortcut: string }> = [
  { id: "overview", label: "Vue d'ensemble", icon: LayoutDashboard, shortcut: "1" },
  { id: "builder", label: "Cible & Contigs", icon: Box, shortcut: "2" },
  { id: "pipeline", label: "Pipeline Studio", icon: Activity, shortcut: "3" },
  { id: "analytics", label: "Explorateur", icon: BarChart3, shortcut: "4" },
  { id: "compare", label: "Comparateur", icon: Columns2, shortcut: "5" },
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
  const setCommandOpen = useStudioStore((s) => s.setCommandOpen);
  const setShortcutsOpen = useStudioStore((s) => s.setShortcutsOpen);
  const setColabModalOpen = useStudioStore((s) => s.setColabModalOpen);

  const isConnected = Boolean(colab?.connected);
  const vramTotal = colab?.vram_total_mb ?? 0;
  const vramFree = colab?.vram_free_mb ?? 0;
  const vramUsedPct = vramTotal > 0 ? Math.max(0, Math.min(100, ((vramTotal - vramFree) / vramTotal) * 100)) : 0;

  return (
    <aside
      className={cn(
        "flex h-full shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-rail)] transition-[width] duration-200",
        collapsed ? "w-[56px]" : "w-[224px]",
      )}
    >
      {/* Brand header */}
      <div className="flex h-[48px] items-center justify-between border-b border-[var(--border)] px-3">
        {!collapsed && (
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <FlaskConical className="h-3.5 w-3.5" />
            </span>
            <span className="truncate text-[13px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              OptoBind Studio
            </span>
          </div>
        )}
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? "Déplier la barre latérale" : "Replier la barre latérale"}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </button>
      </div>

      {/* Command Palette quick trigger */}
      <div className="px-2 pt-2.5 pb-1">
        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className={cn(
            "flex w-full items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 h-8 text-[12px] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)] cursor-pointer",
            collapsed && "justify-center px-0",
          )}
          title="Palette de commandes (Ctrl+K)"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          {!collapsed && (
            <>
              <span className="flex-1 text-left">Rechercher...</span>
              <kbd className="font-mono-num rounded border border-[var(--border)] px-1 py-0.2 text-[10px]">
                Ctrl K
              </kbd>
            </>
          )}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2" aria-label="Navigation principale">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          const btn = (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveView(item.id)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex h-8 w-full items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 text-[13px] font-medium transition-colors cursor-pointer",
                collapsed && "justify-center px-0",
                active
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
              )}
            >
              {active && (
                <motion.span
                  layoutId="sidebar-active-pill"
                  transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }}
                  className="absolute inset-0 rounded-[var(--radius-sm)] bg-[var(--accent-soft)] border border-[var(--accent)]/25"
                />
              )}
              <Icon className={cn("relative z-10 h-4 w-4 shrink-0", active && "text-[var(--accent)]")} />
              {!collapsed && (
                <>
                  <span className="relative z-10 flex-1 truncate text-left">{item.label}</span>
                  {item.id === "pipeline" && activeJobId && (
                    <span className="relative z-10 h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]" />
                  )}
                  {item.id === "compare" && compareCount > 0 && (
                    <span className="relative z-10 font-mono-num rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-semibold text-[var(--accent-ink)]">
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
      </nav>

      {/* Bottom dock: GPU + Preferences */}
      <div className="space-y-2 border-t border-[var(--border)] p-2">
        {!collapsed ? (
          <button
            type="button"
            onClick={() => setColabModalOpen(true)}
            className="w-full rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-surface)] p-2.5 text-left transition-colors hover:border-[var(--border-strong)] cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                <Cpu className="h-3.5 w-3.5" />
                GPU Runtime
              </span>
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  isConnected ? "bg-[var(--status-pass)]" : "bg-[var(--text-muted)]/60",
                )}
              />
            </div>
            <div className="mt-1 truncate text-[12px] font-medium text-[var(--text-primary)]">
              {mockMode ? "Mode Démo actif" : isConnected ? colab?.gpu_name || "Colab connecté" : "Hors ligne"}
            </div>
            {isConnected && vramTotal > 0 && (
              <div className="mt-1.5">
                <div className="flex justify-between font-mono-num text-[10px] text-[var(--text-muted)]">
                  <span>VRAM</span>
                  <span>
                    {((vramTotal - vramFree) / 1024).toFixed(1)} / {(vramTotal / 1024).toFixed(0)} Go
                  </span>
                </div>
                <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                    style={{ width: `${vramUsedPct}%` }}
                  />
                </div>
              </div>
            )}
          </button>
        ) : (
          <InfoTooltip content={isConnected ? colab?.gpu_name || "GPU connecté" : "GPU hors ligne"} side="right">
            <button
              type="button"
              onClick={() => setColabModalOpen(true)}
              aria-label="Runtime GPU"
              className="flex h-8 w-full items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Cpu className={cn("h-4 w-4", isConnected && "text-[var(--status-pass)]")} />
            </button>
          </InfoTooltip>
        )}

        {/* Controls row */}
        <div className={cn("flex items-center gap-1", collapsed && "flex-col")}>
          <InfoTooltip content={theme === "dark" ? "Passer en mode clair" : "Passer en mode sombre"} side="right">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Basculer le thème"
              className="flex h-7 flex-1 items-center justify-center gap-1 rounded-[var(--radius-sm)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </InfoTooltip>
          <InfoTooltip content={`Densité : ${density === "comfort" ? "Confort" : "Compact"}`} side="right">
            <button
              type="button"
              onClick={toggleDensity}
              aria-label="Basculer la densité"
              className="flex h-7 flex-1 items-center justify-center gap-1 rounded-[var(--radius-sm)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          </InfoTooltip>
          <InfoTooltip content="Raccourcis clavier (?)" side="right">
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Raccourcis clavier"
              className="flex h-7 flex-1 items-center justify-center rounded-[var(--radius-sm)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
          </InfoTooltip>
        </div>

        {!collapsed && (
          <button
            type="button"
            onClick={() => setMockMode(!mockMode)}
            className={cn(
              "flex h-7 w-full items-center justify-between rounded-[var(--radius-sm)] border px-2 text-[11px] font-medium transition-colors cursor-pointer",
              mockMode
                ? "border-[var(--status-warn)]/40 bg-[var(--status-warn-soft)] text-[var(--status-warn)]"
                : "border-[var(--border)] bg-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]",
            )}
          >
            <span>Mode Démo (mock)</span>
            <span className="font-mono-num">{mockMode ? "ON" : "OFF"}</span>
          </button>
        )}
      </div>
    </aside>
  );
}
