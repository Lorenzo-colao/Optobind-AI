# OptoBind Studio — Design System (`DESIGN.md`)

**Mode:** Operate (Scientific Instrument Workbench)  
**Inspiration:** Oxford Nanopore MinKNOW & EPI2ME Desktop, CryoSPARC, Benchling  
**Skill Reference:** `.agents/skills/impeccable/SKILL.md`  
**Implémentation :** [index.html](optobind_ai/web/static/index.html) · [styles.css](optobind_ai/web/static/styles.css) · [app.js](optobind_ai/web/static/app.js) · [mol_views.js](optobind_ai/web/static/mol_views.js)

---

## 1. Visual World & Spatial Thesis

OptoBind Studio is an operational protein-engineering instrument. Scientists open it to prepare 3D target structures, launch GPU compute runs on Google Colab / WSL2, monitor multi-stage inference in real time, and inspect 3D predicted complexes against strict biophysical thresholds.

- **Shell:** Persistent `232px` left navigation rail in deep oceanic slate-teal + full-height main workspace. No cramped top bar with scattered pills; hardware & GPU telemetry live anchored in the rail footer (MinKNOW device dock pattern).
- **Workspaces (4 clear operational surfaces):**
  1. **Vue d'ensemble** — Calm instrument dashboard: hardware/Colab GPU card with VRAM bar, 3 direct launch actions, and recent runs telemetry table.
  2. **Préparation Cible** — Guided 2-pane PDB target builder:
     - Left form (*Source → Mode d'extraction (`Site Métallique` / `Poche Ligand` / `Domaine Cible`) → Mode Biosenseur universel & Distance allostérique avec bouton **`Auto`** → Paramètres de poche (`Résidus d'ancrage 0–12`, `Rayon Å`) & Contigs*).
     - Right full-height **Mol\* v5.13.1 WebGL2** viewport (bundled locally under `optobind_ai/web/static/vendor/molstar/`, zero CDN) with SSAO ambient occlusion, subtle outline, SMAA, WBOIT transparency, native pLDDT confidence coloring, default non-covalent dashed interactions (`Liaisons`), smooth `Tout`/`Métal`/`Ligand` focus, `Spin`, collapsible `Mol*` controls/sequence panel, dark/light theme sync, and Cα–Cα geometry table.
  3. **Exécution Pipeline** — Progressive-disclosure launcher left (essentials visible, expert knobs tucked inside a collapsible *Paramètres avancés* accordion) + live 5-stage **Pipeline Signal Track** and searchable stdout stream right.
  4. **Analyse & Résultats** — Scannable scientific table left + dedicated right **3D Molecular Inspector** (Mol\* v5.13.1) organized into 3 clean sub-tabs (*Vue 3D*, *Biophysique*, *Synthèse ADN*).

## 2. Color Roles (OKLCH)

### Dark Lab Theme (Default)
| Role | Token | Value | Purpose |
|---|---|---|---|
| Canvas | `--bg-canvas` | `oklch(14.5% 0.016 232)` | Primary workspace ground |
| Rail | `--bg-rail` | `oklch(17.5% 0.024 226)` | Committed Oxford-teal slate navigation rail |
| Surface | `--bg-surface` | `oklch(19.2% 0.018 230)` | Primary panels & inspector panes |
| Surface Subtle | `--bg-subtle` | `oklch(22.4% 0.019 230)` | Inputs, table headers, recessed wells |
| Border | `--border` | `oklch(28.5% 0.020 228)` | Crisp 1px hairlines (elevation declared once) |
| Primary Ink | `--text-primary` | `oklch(95.5% 0.008 220)` | Headings, values, active labels (WCAG AAA) |
| Secondary Ink | `--text-secondary` | `oklch(76.0% 0.016 225)` | Descriptions, table cells (WCAG AA+) |
| Muted Ink | `--text-muted` | `oklch(62.5% 0.015 225)` | Metadata, units, placeholders (>= 4.7:1) |
| Accent (Teal) | `--accent` | `oklch(69.5% 0.140 198)` | Primary CTA, active selection, live signal |
| Pass / Online | `--status-pass` | `oklch(72.0% 0.155 158)` | Validated structures, connected GPU |
| Warning / Motif | `--status-warn` | `oklch(78.0% 0.145 75)` | Motif highlights, degraded warnings |
| Fail / Critical | `--status-fail` | `oklch(65.0% 0.185 24)` | Rejected runs, clashes, error states |

### Light Clinical Theme (`[data-theme="light"]`)
- Composed explicitly (never mechanically inverted): crisp clinical ground `oklch(97.2% 0.006 226)`, pure white elevated surfaces, retained deep oceanic-teal left rail (`oklch(20.5% 0.030 226)`) matching EPI2ME / Benchling benchtop contrast. Synchronized automatically with Mol\* WebGL2 canvas background (`#f4f7fa` light / `#0c141f` dark).

## 3. Typography

- **UI / Headings:** `IBM Plex Sans` (`400`, `500`, `600`) — engineered for technical software clarity.
- **Data / Sequences / Logs:** `IBM Plex Mono` (`400`, `500`, `600`) with `font-variant-numeric: tabular-nums`.
- **Hierarchy:** View title `1.25rem / 600`, Section title `0.875rem / 600`, Body `0.875rem / 400`, Dense table `0.8125rem`, Metadata `0.75rem`.

## 4. Signature Move

- **Live Pipeline Signal Track** (5 connected hardware-style nodes with animated progress conduits and real-time stage timing) + **Biophysical Threshold Gauge Bars** showing exact pass/fail cutoffs inline for `pLDDT`, `mRMSD`, `RMSD`, `Solubilité`, and `Enfouissement Ligand`.
