import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { cn } from "./cn";

export interface StudioSelectOption {
  value: string;
  label: string;
  meta?: string;
  group?: string;
  dotColor?: string;
  disabled?: boolean;
}

export interface StudioSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: StudioSelectOption[];
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  variant?: "default" | "glass";
  size?: "sm" | "xs";
  align?: "start" | "end";
  popoverClassName?: string;
  className?: string;
  leadingIcon?: React.ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
}

/**
 * Custom frosted-glass select built on Radix Popover — eliminates ugly OS native <select> popups
 * while preserving compact IDE height, tabular metadata, groups, and optional instant search.
 */
export function StudioSelect({
  value,
  onValueChange,
  options,
  placeholder = "Sélectionner…",
  searchable,
  searchPlaceholder = "Filtrer…",
  variant = "default",
  size = "sm",
  align = "start",
  popoverClassName,
  className,
  leadingIcon,
  ariaLabel,
  disabled = false,
}: StudioSelectProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const showSearch = searchable ?? options.length >= 8;
  const selected = React.useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.meta?.toLowerCase().includes(q) ?? false) ||
        (o.group?.toLowerCase().includes(q) ?? false),
    );
  }, [options, query]);

  const grouped = React.useMemo(() => {
    const map = new Map<string, StudioSelectOption[]>();
    for (const opt of filtered) {
      const g = opt.group ?? "";
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(opt);
    }
    return Array.from(map.entries());
  }, [filtered]);

  React.useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          className={cn(
            "inline-flex min-w-0 cursor-pointer items-center justify-between gap-2 whitespace-nowrap font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45",
            size === "xs" ? "h-[30px] rounded-[7px] px-2.5 text-[11.5px]" : "h-8 rounded-[6px] px-2.5 text-[12px]",
            variant === "glass"
              ? "cinema-glass text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              : "border border-[var(--border)] bg-[var(--bg-control)] text-[var(--text-primary)] shadow-[var(--shadow-btn-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-control-hover)]",
            className,
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            {leadingIcon && <span className="shrink-0 text-[var(--text-muted)]">{leadingIcon}</span>}
            {selected?.dotColor && (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: selected.dotColor }}
              />
            )}
            <span className="truncate">{selected ? selected.label : placeholder}</span>
          </span>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150",
              open && "rotate-180 text-[var(--text-primary)]",
            )}
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={6}
          className={cn(
            "z-50 flex max-h-[340px] min-w-[210px] flex-col overflow-hidden rounded-[9px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 text-[12px] text-[var(--text-primary)] backdrop-blur-xl",
            popoverClassName,
          )}
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          {showSearch && (
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-2.5 py-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                autoFocus
                className="w-full bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  aria-label="Effacer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <div className="px-3 py-5 text-center text-[11.5px] text-[var(--text-muted)]">
                Aucun résultat
              </div>
            ) : (
              grouped.map(([groupName, items]) => (
                <div key={groupName || "__default__"} className="mb-1 last:mb-0">
                  {groupName && (
                    <div className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                      {groupName}
                    </div>
                  )}
                  {items.map((opt) => {
                    const isSelected = opt.value === value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={opt.disabled}
                        onClick={() => {
                          onValueChange(opt.value);
                          setOpen(false);
                        }}
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[6px] px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                          isSelected
                            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {opt.dotColor && (
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ backgroundColor: opt.dotColor }}
                            />
                          )}
                          <span
                            className={cn(
                              "truncate",
                              isSelected && "font-medium text-[var(--text-primary)]",
                            )}
                          >
                            {opt.label}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {opt.meta && (
                            <span className="font-mono-num text-[10.5px] text-[var(--text-muted)]">
                              {opt.meta}
                            </span>
                          )}
                          {isSelected && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
