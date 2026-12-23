# OptoBind Studio v2 — Design System (`DESIGN.md`)

**Mode:** Operate — Scientific Instrument Workbench  
**References:** Linear, Vercel, Raycast, Benchling, Weights & Biases, RCSB / Mol* Workbench  
**Scope:** Complete frontend redesign (`frontend/` → compiled into `optobind_ai/web/dist/`, served by `web_server.py`). Legacy UI remains intact at `optobind_ai/web/static/` (`?legacy=1` fallback).

---

## 1. Visual World & Principles

OptoBind Studio v2 is a clinical, high-density structural biology workbench built for scientists running *de novo* protein/biosensor campaigns (BoltzGen / RFdiffusion All-Atom, LigandMPNN / SolubleMPNN, Chai-1, Boltz-2, OpenMM 310 K MD).

- **Editorial & restrained:** Near-monochrome neutral surfaces, crisp `1px` hairlines, generous alignment rhythm, and **one single accent color** for primary actions and active states.
- **Data owns the color:** Vivid hues are strictly reserved for scientific encodings (AlphaFold `pLDDT`, Viridis/Cividis `PAE` heatmaps, Pareto density, and semantic `PASS` / `WARN` / `FAIL` states).
- **Zero clutter bans:**
  - No neon purple/blue/cyan gradients, no decorative glassmorphism.
  - No kickers/eyebrows above headings; headings carry their own weight.
  - No nested cards or ghost cards (declare elevation once: `1px` border OR subtle offset shadow, never both).
  - No one-sided colored border bars on rounded boxes; use full borders, subtle tints, or leading icons.
  - No emoji or Unicode glyphs as UI icons; **Lucide React** is the single icon family.
- **Browser surfaces themed:** `::selection`, `caret-color`, custom thin scrollbars, `:focus-visible` rings, `text-underline-offset`, and `tabular-nums` are all wired to design tokens.

---

## 2. Color Tokens (CSS Variables)

### Dark Mode (Default — Calibrated Slate/Zinc, never `#000000`)
| Token | Hex | Role |
|---|---|---|
| `--bg-canvas` | `#0B0D10` | Primary workspace ground & Mol* dark background |
| `--bg-rail` | `#0E1116` | Left navigation rail & anchored GPU dock |
| `--bg-surface` | `#111419` | Primary panels, inspector, data grid |
| `--bg-subtle` | `#171B22` | Recessed inputs, table headers, code/log wells |
| `--bg-hover` | `#1D222B` | Interactive hover surface |
| `--border` | `#232934` | Crisp `1px` structural hairlines |
| `--border-strong` | `#323B4A` | Focused / active dividers & resize handles |
| `--text-primary` | `#F1F4F8` | Primary ink, headings, active values (AAA contrast) |
| `--text-secondary` | `#A9B4C4` | Descriptions, body labels, table cells (AA+) |
| `--text-muted` | `#727E90` | Units, metadata, placeholders (>= 4.5:1) |
| `--accent` | `#2F8F9D` | Single sober teal accent — primary CTAs, active tabs |
| `--accent-hover` | `#3AA5B5` | Hover state for primary accent |
| `--accent-soft` | `rgba(47, 143, 157, 0.14)` | Selected rows, active nav item tint |
| `--status-pass` | `#2DA876` | Validated / PASS / connected GPU |
| `--status-warn` | `#D49A3A` | Degraded / gray-zone / warning |
| `--status-fail` | `#DC5B57` | Rejected / FAIL / clash / error |

### Light Mode (Clinical — `[data-theme="light"]`)
| Token | Hex | Role |
|---|---|---|
| `--bg-canvas` | `#F8F9FB` | Primary workspace ground & Mol* light background |
| `--bg-rail` | `#F1F4F7` | Crisp clinical left rail |
| `--bg-surface` | `#FFFFFF` | Elevated panels & data grid |
| `--bg-subtle` | `#F2F4F8` | Inputs, recessed headers, log surface |
| `--bg-hover` | `#E9EDF3` | Hover surface |
| `--border` | `#E2E7EE` | Crisp `1px` hairlines |
| `--border-strong` | `#C7D0DC` | Active dividers & resize handles |
| `--text-primary` | `#11161E` | Primary ink |
| `--text-secondary` | `#4A5565` | Body / cells |
| `--text-muted` | `#667285` | Metadata / units (>= 4.5:1) |
| `--accent` | `#1E6F7D` | Clinical teal accent |
| `--accent-hover` | `#185A66` | Hover state |
| `--accent-soft` | `rgba(30, 111, 125, 0.10)` | Active tints |
| `--status-pass` | `#1B8158` | Validated / PASS |
| `--status-warn` | `#A96E12` | Warning / gray-zone |
| `--status-fail` | `#C13E3A` | FAIL / error |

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

- **UI / Headings:** `Geist` (bundled locally via `@fontsource-variable/geist`, fallback `Inter`, system-ui).
- **Data / Numbers / Sequences / Logs:** `Geist Mono` (bundled locally via `@fontsource-variable/geist-mono`, fallback `JetBrains Mono`, ui-monospace).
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
