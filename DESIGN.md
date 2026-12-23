# OptoBind Studio v3 — Design System (`DESIGN.md`)

**Mode:** Modern Scientific Analytics Workbench (Setproduct Bento-inspired)  
**References:** Setproduct Analytics (Material-X / Xela), Linear, Stripe Dashboard, Benchling, RCSB / Mol* Workbench  
**Scope:** Complete frontend redesign (`frontend/` → compiled into `optobind_ai/web/dist/`, served by `web_server.py`). Legacy UI remains intact at `optobind_ai/web/static/` (`?legacy=1` fallback).

---

## 1. Visual World & Principles

OptoBind Studio v3 pairs **modern Bento analytics ergonomics** with **clinical structural biology precision** for scientists running *de novo* protein/biosensor campaigns (BoltzGen / RFdiffusion All-Atom, LigandMPNN / SolubleMPNN, Chai-1, Boltz-2, OpenMM 310 K MD).

- **Floating Bento architecture:** Airy cool-alabaster ground (`#F3F5F9` light) / midnight obsidian (`#0B0E14` dark) hosting floating rounded `.bento-card` panels (`14px` radius, soft `--shadow-card` elevation, `12px`–`20px` breathing gutters) instead of edge-to-edge 1px wireframes.
- **Luminous Indigo focus:** Near-monochrome neutral canvas + pure white/obsidian cards + **one crisp Indigo primary accent** (`#4F46E5` light / `#6366F1` dark) paired with semantic Emerald/Amber/Rose for scientific statuses.
- **Data owns the color:** Vivid hues are reserved for scientific encodings (AlphaFold `pLDDT`, Viridis `PAE` heatmaps, Kabsch 3D superposition tints, and `PASS` / `WARN` / `FAIL` states).
- **Zero clutter bans:**
  - No neon gradients, no decorative glassmorphism, no stacked double toolbars.
  - No kickers/eyebrows above headings; headings carry their own weight.
  - No nested ghost cards (`.bento-card` declares elevation once via `--shadow-card`).
  - No emoji or Unicode glyphs as UI icons; **Lucide React** is the single icon family.
- **Browser surfaces themed:** `::selection`, `caret-color`, custom thin scrollbars, `:focus-visible` rings, `text-underline-offset`, and `tabular-nums` are wired to design tokens.

---

## 2. Color Tokens (CSS Variables)

### Dark Mode (`[data-theme="dark"]` — Deep Midnight Obsidian & Cobalt Sapphire)
| Token | Hex | Role |
|---|---|---|
| `--bg-canvas` | `#090C11` | Deep midnight workspace ground |
| `--bg-rail` | `#0E111A` | Left navigation rail |
| `--bg-surface` | `#111520` | Floating `.bento-card` panels, inspector, data grid |
| `--bg-subtle` | `#161C2A` | Segmented pill wells, KPI tiles, inputs |
| `--bg-hover` | `#1D2538` | Interactive hover surface |
| `--molstar-bg` | `#121622` | Calibrated Mol* 3D dark canvas |
| `--border` | `rgba(125,155,210,0.14)` | Crisp sapphire-slate hairlines |
| `--border-strong` | `rgba(125,155,210,0.26)` | Active outlines & grabber pills |
| `--text-primary` | `#F1F5FF` | Primary ink, headings, KPI numerals |
| `--text-secondary` | `#CBD5E8` | Descriptions, body labels, table cells |
| `--text-muted` | `#8292B0` | Units, metadata, placeholders |
| `--accent` | `#68A0FF` | Luminous Cobalt-Sapphire text, icons & active pills |
| `--accent-solid` | `#3B6EF5` | Solid primary CTAs & brand mark |
| `--accent-hover` | `#4E7EF7` | Hover state for primary CTA |
| `--accent-soft` | `rgba(59, 110, 245, 0.17)` | Selected rows, active nav tint |
| `--status-pass` | `#38D9C0` | Validated / PASS / Aqua-Mint metrics |
| `--status-warn` | `#F5B742` | Warm Gold warnings & thresholds |
| `--status-fail` | `#F66282` | Coral-Rose FAIL / clash / error |

### Light Mode (`[data-theme="light"]` — Airy Cool Alabaster)
| Token | Hex | Role |
|---|---|---|
| `--bg-canvas` | `#F3F5F9` | Airy cool-alabaster ground |
| `--bg-rail` | `#FFFFFF` | Clean white navigation rail |
| `--bg-surface` | `#FFFFFF` | Floating pure-white `.bento-card` panels |
| `--bg-subtle` | `#F5F7FB` | Segmented pill wells, inputs, table headers |
| `--bg-hover` | `#EEF2F8` | Hover surface |
| `--molstar-bg` | `#F8FAFC` | Calibrated Mol* 3D light canvas |
| `--border` | `#E5E9F2` | Subtle hairlines |
| `--border-strong` | `#CFD7E6` | Active dividers |
| `--text-primary` | `#0F172A` | Primary ink |
| `--text-secondary` | `#475569` | Body / cells |
| `--text-muted` | `#64748B` | Metadata / units |
| `--accent` | `#4F46E5` | Crisp Indigo primary accent |
| `--accent-hover` | `#4338CA` | Hover state |
| `--accent-soft` | `rgba(79, 70, 229, 0.10)` | Active tints |
| `--status-pass` | `#059669` | Validated / PASS |
| `--status-warn` | `#D97706` | Warning / gray-zone |
| `--status-fail` | `#E11D48` | FAIL / error |

### Scientific Data Palettes (Reserved strictly for data)
- **AlphaFold `pLDDT` standard:**
  - `>= 90` (Very high): `#0053D6`
  - `70–90` (Confident): `#65CBF3`
  - `50–70` (Low): `#FFDB13`
  - `< 50` (Very low): `#FF7D45`
- **`PAE` / Matrix / Density (perceptually uniform):**
  - Viridis stops: `#440154 → #3B528B → #21918C → #5EC962 → #FDE725`
  - Cividis option: `#00224E → #414D6B → #7C7B78 → #BCAC6D → #FEE838`

---

## 3. Typography & Density

- **Display / Headings & KPIs:** `Plus Jakarta Sans` (bundled locally via `@fontsource-variable/plus-jakarta-sans`, fallback `Inter`, system-ui).
- **UI / Body / Table Numbers / Chart Axes:** `Inter` (bundled locally via `@fontsource-variable/inter`) with OpenType `tabular-nums` (`tnum`, `cv02`, `cv03`, `cv04`, `cv11`) so numbers align cleanly without typewriter monospace clutter.
- **Code / Sequences / YAML / Logs:** `Geist Mono` (bundled locally via `@fontsource-variable/geist-mono`, fallback `JetBrains Mono`, ui-monospace).
- **Tabular numerals:** `font-variant-numeric: tabular-nums` enforced on every numeric readout, score, coordinate, residue length, duration, table cell, and chart tick.
- **Scale:**
  - View title: `1.125rem` (`18px`) / `600` / `-0.02em`
  - Section title: `0.875rem` (`14px`) / `600` / `-0.01em`
  - Body / Form label: `0.8125rem` (`13px`) / `400–500`
  - Data table / dense badge: `0.75rem` (`12px`) / `400–500`
  - Micro metadata / unit: `0.6875rem` (`11px`) / `500`
- **Density modes (`[data-density="comfort" | "compact"]`):**
  - **Comfort (default):** row height `34px`, panel padding `16px`, section gap `16px`.
  - **Compact:** row height `26px`, panel padding `10px`, section gap `10px`.

---

## 4. Layout Shell & Grid

- **Desktop-first:** Designed for `1440px+` scientific displays, clean down to `1280px` / `1024px`.
- **Collapsible left navigation rail:** `224px` expanded / `56px` collapsed, anchored GPU/Colab telemetry dock, theme & density toggles, Command Palette trigger (`Cmd/Ctrl+K`), shortcuts help (`?`).
- **5 Workspaces:**
  1. **Overview (`overview`)** — Hardware/GPU status, 3-click guided onboarding, recent runs.
  2. **Target Builder (`builder`)** — PDB/AFDB/PubChem/Upload, visual + textual contig editor, Mol* 3D preview, Cα–Cα table.
  3. **Pipeline Studio (`pipeline`)** — Interactive 11-stage DAG, full dynamic schema-driven parameter editor (100% of parameters + optional scoring weights), presets & visual YAML diff, live SSE console.
  4. **Explorer (`analytics`)** — Resizable split panes (`localStorage` persisted): ECharts Canvas 2D scatter/Pareto (`large: true`), linked histograms, dynamic multi-criteria filter bar (`X / N`), TanStack virtualized 74-column table, synced 4-tab `VariantInspector` (Mol* 3D + Sequence Ribbon + pLDDT/PAE + Biophysics + DNA Synthesis).
  5. **Compare (`compare`)** — Side-by-side comparison of 2–4 candidates: sequence alignment diff, metrics delta matrix, single-instance Mol* superposition.

---

## 5. Radii, Elevation & Motion

- **Radii:** inputs/buttons `6px`, panels/containers `8px`, dialogs/drawers `12px`, small pills/chips `999px`.
- **Elevation:** Flat hairline-separated panels (`1px solid var(--border)`). Popovers/dialogs/command palette use soft offset shadows without border halo (`0 12px 32px -8px rgba(0, 0, 0, 0.45)` in dark / `0 12px 32px -8px rgba(15, 23, 42, 0.14)` in light).
- **Motion (`framer-motion`, GPU-only `transform`/`opacity`, 60 fps):**
  - Shared spring preset: `{ type: "spring", stiffness: 420, damping: 34, mass: 0.9 }`.
  - Shared ease-out: `[0.16, 1, 0.3, 1]` (`duration: 0.18s`).
  - `layoutId` for active nav pill, sub-tabs, and segmented controls.
  - Animated conduit progress on active DAG stages and smooth `X / N` filter counter transitions.
  - Strict `<MotionConfig reducedMotion="user">` wrapper honoring `prefers-reduced-motion`.

---

## 6. Graphics & WebGL Context Budget

- **Single primary WebGL2 context** per active view via **Mol\* v5.13.1** (bundled locally under `/static/vendor/molstar/`, zero CDN).
- **ECharts uses Canvas 2D (`renderer: 'canvas'`)** with `large: true` and `largeThreshold: 200` for scatter/Pareto plots so thousands of designs stay silky at 60 fps without competing with Mol* for WebGL contexts.
- **Compare mode** superposes 2–4 candidates inside **one single Mol\* instance** with per-structure tinting and visibility toggles to prevent WebGL context loss.
