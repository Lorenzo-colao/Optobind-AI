/**
 * Lazy singleton loader for the locally bundled Mol* v5.13.1 runtime
 * (`/static/vendor/molstar/molstar.js` + `molstar.css`, zero CDN).
 * Also centralizes lightweight PDB/mmCIF entity scanning & AlphaFold helpers.
 */

export interface MolstarComponentRef {
  key?: string;
  cell?: {
    transform?: { ref?: string; params?: { type?: { name?: string } } };
    obj?: { label?: string };
  };
  representations?: Array<{
    cell?: {
      transform?: { ref?: string; params?: { type?: { name?: string } } };
    };
  }>;
}

export interface MolstarStructureRef {
  cell?: { transform?: { ref?: string } };
  components?: MolstarComponentRef[];
}

export interface MolstarPlugin {
  clear: () => Promise<void>;
  canvas3d?: {
    props?: {
      postprocessing?: {
        outline?: { params?: Record<string, unknown> };
        occlusion?: { params?: Record<string, unknown> };
        antialiasing?: { name?: string; params?: Record<string, unknown> };
      };
    };
    setProps: (props: Record<string, unknown>) => void;
    handleResize?: () => void;
  };
  state: {
    data: {
      cells: Map<string, unknown>;
      tree?: {
        children?: {
          get: (ref: string) =>
            | {
                forEach?: (cb: (childRef: string) => void) => void;
                toArray?: () => string[];
              }
            | Iterable<string>
            | undefined;
        };
      };
      build: () => {
        delete: (ref: string) => unknown;
        commit: () => Promise<unknown>;
      };
      updateCellState: (ref: string, state: { isHidden?: boolean }) => void;
    };
  };
  builders: {
    structure: {
      representation: {
        addRepresentation: (
          cell: unknown,
          params: Record<string, unknown>,
        ) => Promise<{ ref?: string } | undefined>;
      };
    };
  };
  managers: {
    structure: {
      hierarchy: {
        current: {
          structures: MolstarStructureRef[];
        };
      };
      component: {
        updateRepresentationsTheme: (
          components: MolstarComponentRef[],
          theme: Record<string, unknown>,
        ) => Promise<void>;
      };
      selection: {
        entries: Map<
          string,
          { selection?: { elements?: unknown[] } }
        >;
      };
      focus: {
        setFromLoci: (loci: unknown) => void;
        clear: () => void;
      };
    };
    interactivity: {
      lociSelects: {
        deselectAll: () => void;
      };
    };
    camera: {
      focusLoci: (loci: unknown, opts?: { durationMs?: number }) => void;
      reset: (snapshot?: unknown, durationMs?: number) => void;
    };
  };
}

export interface MolstarViewer {
  plugin: MolstarPlugin;
  loadStructureFromData: (
    data: string,
    format: "pdb" | "mmcif",
    options?: { dataLabel?: string },
  ) => Promise<unknown>;
  structureInteractivity: (params: {
    elements: Record<string, unknown>;
    action: "select" | "highlight" | "focus";
  }) => Promise<void>;
  handleResize: () => void;
  dispose?: () => void;
}

export interface MolstarGlobal {
  Viewer: {
    create: (
      element: HTMLElement,
      options: Record<string, unknown>,
    ) => Promise<MolstarViewer>;
  };
}

declare global {
  interface Window {
    molstar?: MolstarGlobal;
  }
}

const MOLSTAR_CSS_URL = "/static/vendor/molstar/molstar.css";
const MOLSTAR_JS_URL = "/static/vendor/molstar/molstar.js";

let molstarLoadPromise: Promise<MolstarGlobal> | null = null;

/**
 * Injects the local Mol* CSS & JS once into `document.head`.
 * Concurrent callers share the exact same singleton Promise.
 */
export function loadMolstar(): Promise<MolstarGlobal> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Mol* nécessite un environnement navigateur."));
  }
  if (window.molstar?.Viewer) {
    return Promise.resolve(window.molstar);
  }
  if (molstarLoadPromise) {
    return molstarLoadPromise;
  }

  molstarLoadPromise = new Promise<MolstarGlobal>((resolve, reject) => {
    if (!document.querySelector(`link[data-molstar-css="true"]`)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = MOLSTAR_CSS_URL;
      link.dataset.molstarCss = "true";
      document.head.appendChild(link);
    }

    const existingScript = document.querySelector(
      `script[data-molstar-js="true"]`,
    ) as HTMLScriptElement | null;

    if (existingScript) {
      if (window.molstar?.Viewer) {
        resolve(window.molstar);
        return;
      }
      existingScript.addEventListener("load", () => {
        if (window.molstar?.Viewer) resolve(window.molstar);
        else {
          molstarLoadPromise = null;
          reject(new Error("Mol* chargé mais API window.molstar introuvable."));
        }
      });
      existingScript.addEventListener("error", () => {
        molstarLoadPromise = null;
        reject(new Error("Impossible de charger /static/vendor/molstar/molstar.js."));
      });
      return;
    }

    const script = document.createElement("script");
    script.src = MOLSTAR_JS_URL;
    script.async = true;
    script.dataset.molstarJs = "true";
    script.onload = () => {
      if (window.molstar?.Viewer) {
        resolve(window.molstar);
      } else {
        molstarLoadPromise = null;
        reject(new Error("Mol* chargé mais API window.molstar introuvable."));
      }
    };
    script.onerror = () => {
      molstarLoadPromise = null;
      reject(new Error("Échec du chargement local de Mol* (/static/vendor/molstar/molstar.js)."));
    };
    document.head.appendChild(script);
  });

  return molstarLoadPromise;
}

export const METALS = [
  "ZN", "CA", "MG", "FE", "FE2", "FE3", "CU", "CU1", "MN", "NI", "CO", "CD",
  "NA", "K", "HG", "PT", "AU", "MO", "SR", "BA", "LA", "GD", "EU", "TB", "PB", "V", "W",
] as const;

export const METAL_SET = new Set<string>(METALS);

export const METAL_DISPLAY: Record<string, string> = {
  ZN: "Zn²⁺",
  CA: "Ca²⁺",
  MG: "Mg²⁺",
  FE: "Fe²⁺",
  FE2: "Fe²⁺",
  FE3: "Fe³⁺",
  CU: "Cu²⁺",
  CU1: "Cu⁺",
  MN: "Mn²⁺",
  NI: "Ni²⁺",
  CO: "Co²⁺",
  CD: "Cd²⁺",
  NA: "Na⁺",
  K: "K⁺",
  HG: "Hg²⁺",
  PT: "Pt²⁺",
  AU: "Au⁺",
  MO: "Mo⁶⁺",
  SR: "Sr²⁺",
  BA: "Ba²⁺",
  LA: "La³⁺",
  GD: "Gd³⁺",
  EU: "Eu³⁺",
  TB: "Tb³⁺",
  PB: "Pb²⁺",
};

const WATER_SET = new Set(["HOH", "WAT", "DOD", "TIP"]);

export interface DetectedEntity {
  auth_comp_id: string;
  auth_asym_id: string;
  auth_seq_id?: number;
  element?: string;
}

export interface DetectedEntities {
  metals: DetectedEntity[];
  ligands: DetectedEntity[];
  polymerCount: number;
  /** True only when the structure file genuinely carries per-residue pLDDT scores (e.g. Chai-1, Boltz-2, AlphaFold). */
  hasPlddt: boolean;
}

export function detectEntitiesFromText(
  text: string | null | undefined,
  format: "pdb" | "cif" = "pdb",
): DetectedEntities {
  const metals: DetectedEntity[] = [];
  const ligands: DetectedEntity[] = [];
  const polymerResidues = new Set<string>();
  const seenMetal = new Set<string>();
  const seenLig = new Set<string>();
  const distinctB100 = new Set<string>();
  const distinctBFrac = new Set<string>();
  let hasPlddt = false;

  if (!text) return { metals, ligands, polymerCount: 0, hasPlddt: false };

  const lines = text.split(/\r?\n/);
  if (format === "pdb") {
    for (const line of lines) {
      if (line.startsWith("ATOM  ")) {
        const chain = (line.slice(21, 22) || "A").trim() || "A";
        const resSeq = line.slice(22, 26).trim();
        polymerResidues.add(`${chain}:${resSeq}`);
        if (!hasPlddt && line.length >= 66) {
          const b = Number.parseFloat(line.slice(60, 66));
          if (Number.isFinite(b)) {
            if (b > 1.0 && b <= 100.0) {
              distinctB100.add(b.toFixed(1));
              if (distinctB100.size >= 2) hasPlddt = true;
            } else if (b > 0.05 && b <= 1.0) {
              distinctBFrac.add(b.toFixed(2));
              if (distinctBFrac.size >= 3) hasPlddt = true;
            }
          }
        }
      } else if (line.startsWith("HETATM")) {
        const resn = line.slice(17, 20).trim().toUpperCase();
        const chain = (line.slice(21, 22) || "A").trim() || "A";
        const seqId = Number.parseInt(line.slice(22, 26).trim(), 10);
        const elem = line.slice(76, 78).trim().toUpperCase();
        if (!resn || WATER_SET.has(resn)) continue;
        const key = `${resn}:${chain}:${seqId}`;
        if (METAL_SET.has(resn) || METAL_SET.has(elem)) {
          if (!seenMetal.has(key)) {
            seenMetal.add(key);
            metals.push({
              auth_comp_id: resn,
              auth_asym_id: chain,
              auth_seq_id: Number.isFinite(seqId) ? seqId : undefined,
              element: METAL_SET.has(elem) ? elem : resn,
            });
          }
        } else if (!seenLig.has(key)) {
          seenLig.add(key);
          ligands.push({
            auth_comp_id: resn,
            auth_asym_id: chain,
            auth_seq_id: Number.isFinite(seqId) ? seqId : undefined,
          });
        }
      }
    }
  } else {
    if (text.includes("_ma_qa_metric_local")) hasPlddt = true;
    let bColIdx = -1;
    let atomSiteColCount = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("_atom_site.")) {
        if (trimmed === "_atom_site.B_iso_or_equiv") bColIdx = atomSiteColCount;
        atomSiteColCount += 1;
      } else if (line.startsWith("ATOM ")) {
        const parts = trimmed.split(/\s+/);
        if (parts.length > 8) polymerResidues.add(`${parts[6]}:${parts[8]}`);
        if (!hasPlddt && bColIdx >= 0 && parts.length > bColIdx) {
          const b = Number.parseFloat(parts[bColIdx]);
          if (Number.isFinite(b)) {
            if (b > 1.0 && b <= 100.0) {
              distinctB100.add(b.toFixed(1));
              if (distinctB100.size >= 2) hasPlddt = true;
            } else if (b > 0.05 && b <= 1.0) {
              distinctBFrac.add(b.toFixed(2));
              if (distinctBFrac.size >= 3) hasPlddt = true;
            }
          }
        }
      } else if (line.startsWith("HETATM ")) {
        const parts = line.trim().split(/\s+/);
        const elem = (parts[2] || "").toUpperCase();
        const resn = (parts[5] || "").toUpperCase();
        const chain = parts[6] || "A";
        const seqId = Number.parseInt(parts[8] || "", 10);
        if (!resn || WATER_SET.has(resn)) continue;
        const key = `${resn}:${chain}:${seqId}`;
        if (METAL_SET.has(resn) || METAL_SET.has(elem)) {
          if (!seenMetal.has(key)) {
            seenMetal.add(key);
            metals.push({
              auth_comp_id: resn,
              auth_asym_id: chain,
              auth_seq_id: Number.isFinite(seqId) ? seqId : undefined,
              element: METAL_SET.has(elem) ? elem : resn,
            });
          }
        } else if (!seenLig.has(key)) {
          seenLig.add(key);
          ligands.push({
            auth_comp_id: resn,
            auth_asym_id: chain,
            auth_seq_id: Number.isFinite(seqId) ? seqId : undefined,
          });
        }
      }
    }
  }

  return { metals, ligands, polymerCount: polymerResidues.size, hasPlddt };
}

/** AlphaFold standard pLDDT color encoding (matches DESIGN.md v2). */
export function plddtColor(value: number): string {
  if (value >= 90) return "#0053d6";
  if (value >= 70) return "#65cbf3";
  if (value >= 50) return "#ffdb13";
  return "#ff7d45";
}

export function plddtTierLabel(value: number): string {
  if (value >= 90) return "Très haute";
  if (value >= 70) return "Confiante";
  if (value >= 50) return "Faible";
  return "Très faible";
}

export function parseMetricNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace("%", "").replace("Å", "").trim();
  if (!s || s === "N/A" || s === "None" || s === "—" || s === "null" || s === "nan") return null;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

export function fmtMetric(v: unknown, digits = 2, suffix = ""): string {
  const n = parseMetricNum(v);
  if (n === null) return "—";
  return `${n.toFixed(digits)}${suffix}`;
}

export const SUPERPOSE_PALETTE: number[] = [
  0x4f46e5, // Indigo accent
  0xf59e0b, // Warm amber
  0x10b981, // Emerald
  0xec4899, // Rose pink
];
