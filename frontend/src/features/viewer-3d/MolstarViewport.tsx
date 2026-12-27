import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  AlertTriangle,
  Atom,
  Box,
  Camera,
  Check,
  Crosshair,
  Link2,
  Loader2,
  RefreshCw,
  RotateCw,
  Sparkles,
  Target,
  Layers,
  X,
} from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { cn } from "@/ui/design-system";
import {
  detectEntitiesFromText,
  loadMolstar,
  METAL_DISPLAY,
  SUPERPOSE_PALETTE,
  type DetectedEntities,
  type MolstarComponentRef,
  type MolstarPlugin,
  type MolstarStructureRef,
  type MolstarViewer,
} from "./molstarLoader";

export interface SuperposedStructure {
  id: string;
  label: string;
  pdbText: string;
  format: "pdb" | "cif";
  color?: number;
  visible?: boolean;
}

export interface MolstarFocusTarget {
  auth_asym_id?: string;
  auth_seq_id?: number;
  auth_comp_id?: string;
  label?: string;
  /** Incrementing key so re-clicking the same entity re-centers the camera */
  nonce?: number;
}

export type MolstarRenderStyle = "studio" | "illustration" | "publication";
export type MolstarSuperposeStyle = "ghost" | "tube" | "solid";

export interface MolstarViewportProps {
  pdbText?: string | null;
  format?: "pdb" | "cif";
  colorMode?: "plddt" | "chain" | "spectrum" | "illustrative";
  reprMode?: "cartoon" | "sticks";
  renderStyle?: MolstarRenderStyle;
  /** Anti-Z-fighting rendering mode when superposing multiple candidates. */
  superposeStyle?: MolstarSuperposeStyle;
  /** Hide the built-in bottom-left superposition legend when the parent already displays candidates. */
  hideSuperposeLegend?: boolean;
  surface?: boolean;
  showBonds?: boolean;
  spin?: boolean;
  compactToolbar?: boolean;
  /** Edge-to-edge full-bleed stage (no outer border or radius inside IDE split panes). */
  flush?: boolean;
  /** Optional frosted-glass HUD controls injected into the top floating toolbar row. */
  topOverlay?: React.ReactNode;
  /** Optional frosted-glass HUD controls injected into the bottom-left corner. */
  bottomLeftOverlay?: React.ReactNode;
  highlightedResidue?: number | null;
  /** Real-time hover highlight in 3D without moving camera */
  hoveredResidue?: number | null;
  /** Optional custom label for the currently focused residue (e.g. "ARG42 · H-Bond 2.8 Å" or "E42K") */
  highlightedLabel?: string | null;
  focusTarget?: MolstarFocusTarget | null;
  /** Fired when the user clicks a protein residue directly inside the 3D canvas */
  onSelectResidue?: (residueNum: number | null) => void;
  /** Fired when the user hovers a protein residue inside the 3D canvas */
  onHoverResidue?: (residueNum: number | null) => void;
  /** Fired when the user toggles the 1-click "Poche" active cavity view */
  onPocketModeChange?: (active: boolean) => void;
  structures?: SuperposedStructure[];
  emptyMessage?: string;
  className?: string;
  filename?: string;
}

function getPolymerComponents(struct: MolstarStructureRef | null): MolstarComponentRef[] {
  if (!struct) return [];
  const all = struct.components ?? [];
  const poly = all.filter((c) => {
    const keyStr = String(c.key ?? c.cell?.obj?.label ?? "").toLowerCase();
    return keyStr.includes("polymer");
  });
  return poly.length ? poly : all;
}

async function deleteRefs(plugin: MolstarPlugin, refs: string[]): Promise<void> {
  if (!refs.length) return;
  const update = plugin.state.data.build();
  let hasWork = false;
  for (const ref of refs) {
    if (ref && plugin.state.data.cells.has(ref)) {
      update.delete(ref);
      hasWork = true;
    }
  }
  if (hasWork) {
    try {
      await update.commit();
    } catch {
      /* ignore stale cell refs */
    }
  }
}

function applyStudioPostProcessing(plugin: MolstarPlugin, bgHex: number): void {
  try {
    const c3d = plugin.canvas3d;
    if (!c3d) return;
    const curPP = c3d.props?.postprocessing ?? {};
    const curOutline = curPP.outline?.params ?? {};
    const curOcc = curPP.occlusion?.params ?? {};
    const curSmaa = curPP.antialiasing?.name === "smaa" ? curPP.antialiasing.params ?? {} : {};
    c3d.setProps({
      renderer: {
        backgroundColor: bgHex,
        selectColor: 0xffc83d,
        selectStrength: 0.76,
        highlightColor: 0x38bdf8,
        highlightStrength: 0.52,
      },
      camera: { helper: { axes: { name: "off", params: {} } } },
      postprocessing: {
        occlusion: {
          name: "on",
          params: { ...curOcc, samples: 24, radius: 5, bias: 0.85 },
        },
        outline: {
          name: "on",
          params: { ...curOutline, scale: 1, threshold: 0.33, includeTransparent: true },
        },
        antialiasing: { name: "smaa", params: curSmaa },
      },
    });
  } catch {
    /* fallback gracefully on limited GPUs */
  }
}

async function applyThemeToComponents(
  plugin: MolstarPlugin,
  comps: MolstarComponentRef[],
  mode: NonNullable<MolstarViewportProps["colorMode"]>,
): Promise<void> {
  if (!comps.length) return;
  let themeName = "chain-id";
  if (mode === "plddt") themeName = "plddt-confidence";
  else if (mode === "spectrum") themeName = "sequence-id";
  else if (mode === "illustrative") themeName = "illustrative";

  try {
    await plugin.managers.structure.component.updateRepresentationsTheme(comps, {
      color: themeName,
    });
  } catch {
    if (themeName === "plddt-confidence") {
      try {
        await plugin.managers.structure.component.updateRepresentationsTheme(comps, {
          color: "chain-id",
        });
      } catch {
        /* ignore */
      }
    }
  }
}

function setSubtreeHidden(
  plugin: MolstarPlugin,
  rootRef: string | undefined,
  allComps: MolstarComponentRef[],
  hidden: boolean,
): void {
  const data = plugin.state.data;
  const visited = new Set<string>();
  const stack: string[] = [];
  if (rootRef) stack.push(rootRef);

  // Also seed all known component & representation refs as guaranteed fallback
  for (const comp of allComps) {
    const cRef = comp.cell?.transform?.ref;
    if (cRef) stack.push(cRef);
    for (const r of comp.representations ?? []) {
      const rRef = r.cell?.transform?.ref;
      if (rRef) stack.push(rRef);
    }
  }

  while (stack.length > 0) {
    const ref = stack.pop()!;
    if (!ref || visited.has(ref)) continue;
    visited.add(ref);
    try {
      data.updateCellState(ref, { isHidden: hidden });
    } catch {
      /* ignore stale cell ref */
    }
    const children = data.tree?.children?.get(ref);
    if (children) {
      if (typeof (children as { forEach?: unknown }).forEach === "function") {
        (children as { forEach: (cb: (childRef: string) => void) => void }).forEach((childRef) => {
          if (typeof childRef === "string" && !visited.has(childRef)) stack.push(childRef);
        });
      } else if (typeof (children as { toArray?: unknown }).toArray === "function") {
        for (const childRef of (children as { toArray: () => string[] }).toArray()) {
          if (typeof childRef === "string" && !visited.has(childRef)) stack.push(childRef);
        }
      } else if (Symbol.iterator in (children as object)) {
        for (const childRef of children as Iterable<string>) {
          if (typeof childRef === "string" && !visited.has(childRef)) stack.push(childRef);
        }
      }
    }
  }
}

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

const STANDARD_AA_SET = new Set([
  "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
  "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
  "MSE", "HID", "HIE", "HIP", "CYX", "ASH", "GLH",
]);

function parseMolstarHoverInfo(
  rawLabels: string[] | undefined,
  entities: DetectedEntities,
): { text: string | null; residueSeqId: number | null } {
  if (!rawLabels || rawLabels.length === 0) return { text: null, residueSeqId: null };

  const cleaned: string[] = [];
  for (const raw of rawLabels) {
    const txt = String(raw || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
    if (!txt) continue;
    // Strip noisy Mol* metadata spam (Interaction Feature / Valence Model)
    if (/^(Interaction Feature|Valence Model)\b/i.test(txt)) continue;
    cleaned.push(txt);
  }
  if (cleaned.length === 0) return { text: null, residueSeqId: null };

  // Prefer the first structural locus line (contains `|` separators)
  const locusLine = cleaned.find((l) => l.includes("|")) ?? cleaned[0];
  const segments = locusLine
    .split("|")
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length > 0 &&
        !/\.(pdb|cif|mmcif)$/i.test(s) &&
        !/^Model\s+\d+$/i.test(s) &&
        !/^Instance\s+/i.test(s) &&
        !/^Assembly\s+/i.test(s) &&
        !/^Structure\s*/i.test(s) &&
        !/^Entry\s+/i.test(s),
    );

  if (segments.length === 0) return { text: null, residueSeqId: null };

  // Detect chain, residue (e.g. "ASP 20" or "LIG 1"), and optional atom name (e.g. "OD1")
  let chain = "";
  let resPart = "";
  let atomPart = "";
  const extraParts: string[] = [];

  for (const seg of segments) {
    if (!chain && /^[A-Za-z0-9]{1,2}$/.test(seg) && !/^\d+$/.test(seg)) {
      chain = seg;
    } else if (!resPart && /^[A-Z0-9]{1,4}\s+\d+$/i.test(seg)) {
      resPart = seg;
    } else if (resPart && !atomPart && /^[A-Z0-9']{1,4}$/i.test(seg)) {
      atomPart = seg;
    } else {
      extraParts.push(seg);
    }
  }

  // Pretty-map metal ions (even when Chai-1 labels them as LIG on chain C!)
  if (resPart) {
    const resName = resPart.split(/\s+/)[0].toUpperCase();
    const resNum = Number.parseInt(resPart.split(/\s+/)[1] ?? "", 10);
    const matchedMetal = entities.metals.find(
      (m) =>
        (!chain || m.auth_asym_id === chain) &&
        (m.auth_comp_id === resName || (m.auth_seq_id !== undefined && m.auth_seq_id === resNum)),
    );
    if (matchedMetal) {
      const pretty =
        METAL_DISPLAY[matchedMetal.element ?? ""] ||
        METAL_DISPLAY[matchedMetal.auth_comp_id] ||
        matchedMetal.element ||
        resName;
      return { text: chain ? `${pretty} · Chaîne ${chain}` : pretty, residueSeqId: null };
    }
    const matchedLig = entities.ligands.find(
      (l) => (!chain || l.auth_asym_id === chain) && l.auth_comp_id === resName,
    );
    if (matchedLig) {
      const base = `Ligand (${resName})`;
      const bits = [base, chain ? `Chaîne ${chain}` : "", atomPart].filter(Boolean);
      return { text: bits.join(" · "), residueSeqId: null };
    }
    const bits = [resPart, chain ? `Chaîne ${chain}` : "", atomPart].filter(Boolean);
    const seqId = STANDARD_AA_SET.has(resName) && Number.isFinite(resNum) ? resNum : null;
    return { text: bits.join(" · "), residueSeqId: seqId };
  }

  // Fallback for distance/interaction lines or short entity tags
  const compact = [chain ? `Chaîne ${chain}` : "", ...extraParts].filter(Boolean).join(" · ");
  const text = compact.length > 64 ? `${compact.slice(0, 62)}…` : compact || null;
  return { text, residueSeqId: null };
}

export function MolstarViewport({
  pdbText = null,
  format = "pdb",
  colorMode = "plddt",
  reprMode = "cartoon",
  renderStyle = "studio",
  superposeStyle = "ghost",
  hideSuperposeLegend = false,
  surface: surfaceProp = false,
  showBonds: showBondsProp = false,
  spin: spinProp = false,
  compactToolbar = false,
  flush = false,
  topOverlay,
  bottomLeftOverlay,
  highlightedResidue = null,
  hoveredResidue = null,
  highlightedLabel = null,
  focusTarget = null,
  onSelectResidue,
  onHoverResidue,
  onPocketModeChange,
  structures,
  emptyMessage = "Aucune structure 3D disponible pour cette sélection.",
  className,
  filename,
}: MolstarViewportProps) {
  const theme = useStudioStore((s) => s.theme);
  const isPublicationBg = renderStyle === "publication";
  const bgHex = isPublicationBg ? 0xffffff : theme === "light" ? 0xf6f7f9 : 0x0a0b0e;
  const bgCss = isPublicationBg ? "#ffffff" : theme === "light" ? "#f6f7f9" : "#0a0b0e";
  const [capturing, setCapturing] = React.useState(false);
  const [capturedOk, setCapturedOk] = React.useState(false);

  const isSuperposeMode = Array.isArray(structures) && structures.length > 0;

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const canvasHostRef = React.useRef<HTMLDivElement | null>(null);
  const viewerRef = React.useRef<MolstarViewer | null>(null);
  const initPromiseRef = React.useRef<Promise<MolstarViewer | null> | null>(null);
  const loadTokenRef = React.useRef(0);
  const surfaceRefsRef = React.useRef<string[]>([]);
  const bondRefsRef = React.useRef<string[]>([]);
  const spotlightRefsRef = React.useRef<string[]>([]);
  const highlightedLabelRef = React.useRef<string | null>(highlightedLabel);
  highlightedLabelRef.current = highlightedLabel;
  const highlightedResidueRef = React.useRef<number | null>(highlightedResidue);
  highlightedResidueRef.current = highlightedResidue;
  const clearSpotlightRef = React.useRef<() => Promise<void>>(async () => {});
  const superposedMapRef = React.useRef<
    Map<string, { cellRef?: string; comps: MolstarComponentRef[]; allComps: MolstarComponentRef[] }>
  >(new Map());
  const mountedRef = React.useRef(true);
  const spinningRef = React.useRef(spinProp);

  const [loading, setLoading] = React.useState(false);
  const [sceneReady, setSceneReady] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [contextLost, setContextLost] = React.useState(false);
  const [localBonds, setLocalBonds] = React.useState(showBondsProp);
  const [localSurface, setLocalSurface] = React.useState(surfaceProp);
  const [localSpin, setLocalSpin] = React.useState(spinProp);
  const [activeFocus, setActiveFocus] = React.useState<"all" | "pocket" | "metal" | "ligand">("all");
  const [entities, setEntities] = React.useState<DetectedEntities>({
    metals: [],
    ligands: [],
    polymerCount: 0,
    hasPlddt: false,
  });
  const entitiesRef = React.useRef<DetectedEntities>(entities);
  React.useEffect(() => {
    entitiesRef.current = entities;
  }, [entities]);
  const [hoverText, setHoverText] = React.useState<string | null>(null);
  const hoverSubRef = React.useRef<{ unsubscribe: () => void } | null>(null);
  const clickSubRef = React.useRef<{ unsubscribe: () => void } | null>(null);
  const lastHoveredSeqRef = React.useRef<number | null>(null);
  const last3dClickedSeqRef = React.useRef<number | null>(null);
  const onSelectResidueRef = React.useRef(onSelectResidue);
  onSelectResidueRef.current = onSelectResidue;
  const onHoverResidueRef = React.useRef(onHoverResidue);
  onHoverResidueRef.current = onHoverResidue;
  const onPocketModeChangeRef = React.useRef(onPocketModeChange);
  onPocketModeChangeRef.current = onPocketModeChange;
  const [retryKey, setRetryKey] = React.useState(0);

  // Sync controlled props into local toolbar toggles & live Mol* scene
  const didMountPropsRef = React.useRef(false);
  React.useEffect(() => {
    setLocalBonds(showBondsProp);
    if (didMountPropsRef.current && viewerRef.current) void syncBonds(showBondsProp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showBondsProp]);
  React.useEffect(() => {
    setLocalSurface(surfaceProp);
    if (didMountPropsRef.current && viewerRef.current) void syncSurface(surfaceProp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceProp]);
  React.useEffect(() => {
    setLocalSpin(spinProp);
    spinningRef.current = spinProp;
    if (didMountPropsRef.current && viewerRef.current) setSpinInternal(spinProp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spinProp]);
  React.useEffect(() => {
    didMountPropsRef.current = true;
  }, []);

  const setSpinInternal = React.useCallback((active: boolean) => {
    spinningRef.current = active;
    setLocalSpin(active);
    const c3d = viewerRef.current?.plugin.canvas3d;
    if (c3d) {
      try {
        c3d.setProps({
          trackball: {
            animate: active
              ? { name: "spin", params: { speed: 0.08 } }
              : { name: "off", params: {} },
          },
        });
      } catch {
        /* ignore */
      }
    }
  }, []);

  const ensureViewer = React.useCallback(async (): Promise<MolstarViewer | null> => {
    if (viewerRef.current) return viewerRef.current;
    if (initPromiseRef.current) return initPromiseRef.current;

    const host = canvasHostRef.current;
    if (!host) return null;

    initPromiseRef.current = (async () => {
      const molstar = await loadMolstar();
      if (!mountedRef.current || !canvasHostRef.current) return null;

      const viewer = await molstar.Viewer.create(canvasHostRef.current, {
        layoutIsExpanded: false,
        layoutShowControls: false,
        layoutShowRemoteState: false,
        layoutShowSequence: false,
        layoutShowLog: false,
        layoutShowLeftPanel: false,
        collapseLeftPanel: true,
        collapseRightPanel: true,
        viewportShowReset: false,
        viewportShowScreenshotControls: false,
        viewportShowControls: false,
        viewportShowExpand: false,
        viewportShowToggleFullscreen: true,
        viewportShowSettings: false,
        viewportShowSelectionMode: false,
        viewportShowAnimation: false,
        viewportShowTrajectoryControls: false,
        viewportBackgroundColor: bgCss,
        transparency: "wboit",
        powerPreference: "high-performance",
        illumination: false,
      });

      if (!mountedRef.current) {
        try {
          viewer.dispose?.();
        } catch {
          /* ignore */
        }
        return null;
      }

      viewerRef.current = viewer;
      applyStudioPostProcessing(viewer.plugin, bgHex);

      // Subscribe cleanly to Mol* hover labels & click picking for true bidirectional 3D ↔ UI sync
      try {
        const behaviors = (viewer.plugin as unknown as {
          behaviors?: {
            labels?: {
              highlight?: {
                subscribe?: (cb: (ev: { labels?: string[] }) => void) => { unsubscribe: () => void };
              };
            };
            interaction?: {
              click?: {
                subscribe?: (
                  cb: (ev: { current?: { loci?: { kind?: string } } }) => void,
                ) => { unsubscribe: () => void };
              };
            };
          };
        }).behaviors;
        hoverSubRef.current?.unsubscribe();
        hoverSubRef.current =
          behaviors?.labels?.highlight?.subscribe?.((ev) => {
            if (!mountedRef.current) return;
            const info = parseMolstarHoverInfo(ev?.labels, entitiesRef.current);
            setHoverText(info.text);
            if (lastHoveredSeqRef.current !== info.residueSeqId) {
              lastHoveredSeqRef.current = info.residueSeqId;
              onHoverResidueRef.current?.(info.residueSeqId);
            }
          }) ?? null;

        clickSubRef.current?.unsubscribe();
        clickSubRef.current =
          behaviors?.interaction?.click?.subscribe?.((ev) => {
            if (!mountedRef.current) return;
            const lociKind = ev?.current?.loci?.kind;
            // Clicking empty canvas background → dismiss 3D label, golden highlight & residue focus
            if (!lociKind || lociKind === "empty-loci") {
              void clearSpotlightRef.current();
              if (highlightedResidueRef.current !== null) {
                onSelectResidueRef.current?.(null);
              }
              return;
            }
            const seqId = lastHoveredSeqRef.current;
            if (seqId !== null && Number.isFinite(seqId)) {
              // Clicked a different residue → transfer selection & label to it
              if (seqId !== highlightedResidueRef.current) {
                last3dClickedSeqRef.current = seqId;
                onSelectResidueRef.current?.(seqId);
              }
            } else {
              // Clicked outside any labeled AA (e.g. ligand / metal / non-residue) → clear stale label
              void clearSpotlightRef.current();
              if (highlightedResidueRef.current !== null) {
                onSelectResidueRef.current?.(null);
              }
            }
          }) ?? null;
      } catch {
        /* fallback gracefully if plugin lacks labels/interaction behavior */
      }

      // Listen for WebGL context loss on the underlying canvas
      const glCanvas = host.querySelector("canvas");
      if (glCanvas) {
        glCanvas.addEventListener("webglcontextlost", (ev) => {
          ev.preventDefault();
          if (mountedRef.current) setContextLost(true);
        });
        glCanvas.addEventListener("webglcontextrestored", () => {
          if (mountedRef.current) setContextLost(false);
        });
      }

      host.addEventListener("pointerdown", () => {
        if (spinningRef.current) setSpinInternal(false);
      });

      return viewer;
    })();

    try {
      return await initPromiseRef.current;
    } finally {
      initPromiseRef.current = null;
    }
  }, [bgCss, bgHex, setSpinInternal]);

  // Dispose cleanly on unmount & observe container resizes
  React.useEffect(() => {
    mountedRef.current = true;
    const el = containerRef.current;
    let ro: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        if (viewerRef.current && el.offsetWidth > 20 && el.offsetHeight > 20) {
          viewerRef.current.handleResize();
        }
      });
      ro.observe(el);
    }

    return () => {
      mountedRef.current = false;
      loadTokenRef.current += 1;
      ro?.disconnect();
      try {
        hoverSubRef.current?.unsubscribe();
      } catch {
        /* ignore */
      }
      hoverSubRef.current = null;
      try {
        clickSubRef.current?.unsubscribe();
      } catch {
        /* ignore */
      }
      clickSubRef.current = null;
      if (viewerRef.current) {
        try {
          viewerRef.current.dispose?.();
        } catch {
          /* ignore disposal error */
        }
        viewerRef.current = null;
      }
      initPromiseRef.current = null;
      superposedMapRef.current.clear();
      surfaceRefsRef.current = [];
      bondRefsRef.current = [];
      spotlightRefsRef.current = [];
    };
  }, [retryKey]);

  // Live theme background & render style (Studio / Nature Illustration / White Publication) sync
  React.useEffect(() => {
    const c3d = viewerRef.current?.plugin.canvas3d;
    if (!c3d) return;
    try {
      const wantOutline = renderStyle === "illustration" || renderStyle === "publication";
      const outlineColor = renderStyle === "publication" || theme === "light" ? 0x111216 : 0x050608;
      c3d.setProps({
        renderer: {
          backgroundColor: bgHex,
          selectColor: 0xffc83d,
          selectStrength: 0.76,
          highlightColor: 0x38bdf8,
          highlightStrength: 0.52,
        },
        postprocessing: {
          outline: wantOutline
            ? {
                name: "on",
                params: {
                  scale: 1,
                  threshold: 0.33,
                  color: outlineColor,
                  includeTransparent: true,
                },
              }
            : { name: "off", params: {} },
          occlusion:
            renderStyle === "illustration"
              ? {
                  name: "on",
                  params: {
                    samples: 32,
                    multiScale: { name: "off", params: {} },
                    radius: 5,
                    bias: 0.8,
                    blurKernelSize: 15,
                    resolutionScale: 1,
                    color: 0x000000,
                  },
                }
              : { name: "off", params: {} },
        },
      });
    } catch {
      /* ignore */
    }
  }, [bgHex, renderStyle, theme]);

  // Sync spin prop
  React.useEffect(() => {
    if (!viewerRef.current) return;
    setSpinInternal(localSpin);
  }, [localSpin, setSpinInternal]);

  // Helper to update bonds (non-covalent pocket interactions only: inter-unit Ligand/Metal ↔ Protein)
  const syncBonds = React.useCallback(async (show: boolean) => {
    const plugin = viewerRef.current?.plugin;
    if (!plugin) return;
    await deleteRefs(plugin, bondRefsRef.current);
    bondRefsRef.current = [];
    if (!show) return;

    const structs = plugin.managers.structure.hierarchy.current.structures;
    const target = structs[0];
    if (!target?.cell) return;
    const hasPocketEntities =
      entitiesRef.current.ligands.length > 0 || entitiesRef.current.metals.length > 0;
    try {
      const repr = await plugin.builders.structure.representation.addRepresentation(target.cell, {
        type: "interactions",
        typeParams: hasPocketEntities
          ? { sizeFactor: 0.28, visuals: ["inter-unit"] }
          : { sizeFactor: 0.28 },
      });
      if (repr?.ref) bondRefsRef.current.push(repr.ref);
    } catch {
      /* ignore if structure has no computable interactions */
    }
  }, []);

  // Helper to update molecular surface overlay
  const syncSurface = React.useCallback(async (show: boolean) => {
    const plugin = viewerRef.current?.plugin;
    if (!plugin) return;
    await deleteRefs(plugin, surfaceRefsRef.current);
    surfaceRefsRef.current = [];
    if (!show) return;

    const structs = plugin.managers.structure.hierarchy.current.structures;
    for (const st of structs) {
      const comps = getPolymerComponents(st);
      for (const comp of comps) {
        if (!comp.cell) continue;
        try {
          const repr = await plugin.builders.structure.representation.addRepresentation(comp.cell, {
            type: "molecular-surface",
            typeParams: { alpha: 0.3 },
          });
          if (repr?.ref) surfaceRefsRef.current.push(repr.ref);
        } catch {
          /* ignore */
        }
      }
    }
  }, []);

  // Stable key for superposition structure contents (avoids reload on visibility toggle only)
  const superposeDataKey = React.useMemo(() => {
    if (!isSuperposeMode || !structures) return "";
    return structures
      .map((s) => `${s.id}:${s.format}:${s.color ?? ""}:${s.pdbText.length}:${s.pdbText.slice(0, 40)}`)
      .join("|");
  }, [isSuperposeMode, structures]);

  // Load single or superposed structures
  React.useEffect(() => {
    const hasData = isSuperposeMode
      ? Boolean(structures && structures.some((s) => s.pdbText))
      : Boolean(pdbText);

    if (!hasData) {
      setEntities({ metals: [], ligands: [], polymerCount: 0, hasPlddt: false });
      return;
    }

    const token = ++loadTokenRef.current;
    setLoading(true);
    setSceneReady(false);
    setError(null);
    setContextLost(false);
    setActiveFocus("all");

    (async () => {
      try {
        const viewer = await ensureViewer();
        if (!viewer || token !== loadTokenRef.current || !mountedRef.current) return;

        const plugin = viewer.plugin;
        surfaceRefsRef.current = [];
        bondRefsRef.current = [];
        spotlightRefsRef.current = [];
        superposedMapRef.current.clear();

        await plugin.clear();
        if (token !== loadTokenRef.current) return;

        if (isSuperposeMode && structures) {
          const firstValid = structures.find((s) => s.pdbText);
          setEntities(
            firstValid
              ? detectEntitiesFromText(firstValid.pdbText, firstValid.format)
              : { metals: [], ligands: [], polymerCount: 0, hasPlddt: false },
          );

          for (let i = 0; i < structures.length; i++) {
            const s = structures[i];
            if (!s.pdbText) continue;
            const prevCount = plugin.managers.structure.hierarchy.current.structures.length;
            await viewer.loadStructureFromData(
              s.pdbText,
              s.format === "cif" ? "mmcif" : "pdb",
              { dataLabel: s.label },
            );
            if (token !== loadTokenRef.current) return;

            const allStructs = plugin.managers.structure.hierarchy.current.structures;
            const added = allStructs.length > prevCount ? allStructs[allStructs.length - 1] : null;
            if (!added) continue;

            const comps = getPolymerComponents(added);
            const tint = s.color ?? SUPERPOSE_PALETTE[i % SUPERPOSE_PALETTE.length];
            try {
              const replaceWithCustomCartoon =
                superposeStyle === "tube" || (superposeStyle === "ghost" && i > 0);
              if (replaceWithCustomCartoon) {
                const toDel: string[] = [];
                for (const comp of comps) {
                  for (const r of comp.representations ?? []) {
                    const name = r.cell?.transform?.params?.type?.name;
                    if (name === "cartoon" || name === "ball-and-stick") {
                      const ref = r.cell?.transform?.ref;
                      if (ref) toDel.push(ref);
                    }
                  }
                }
                await deleteRefs(plugin, toDel);
                const typeParams =
                  superposeStyle === "tube"
                    ? {
                        sizeFactor: i === 0 ? 0.15 : 0.11,
                        sizeAspectRatio: 1,
                        alpha: i === 0 ? 1.0 : 0.88,
                      }
                    : {
                        sizeFactor: 0.16,
                        alpha: 0.42,
                      };
                for (const comp of comps) {
                  if (!comp.cell) continue;
                  await plugin.builders.structure.representation.addRepresentation(comp.cell, {
                    type: "cartoon",
                    color: "uniform",
                    colorParams: { value: tint },
                    typeParams,
                  });
                }
              } else {
                await plugin.managers.structure.component.updateRepresentationsTheme(comps, {
                  color: "uniform",
                  colorParams: { value: tint },
                });
              }
            } catch {
              /* fallback silently if uniform theme param fails */
            }

            const cellRef = added.cell?.transform?.ref;
            const allComps = added.components ?? [];
            superposedMapRef.current.set(s.id, { cellRef, comps, allComps });
            if (s.visible === false) {
              setSubtreeHidden(plugin, cellRef, allComps, true);
            }
          }

          if (localSurface) await syncSurface(true);
          plugin.managers.camera.reset(undefined, 0);
        } else if (pdbText) {
          const detected = detectEntitiesFromText(pdbText, format);
          setEntities(detected);

          await viewer.loadStructureFromData(
            pdbText,
            format === "cif" ? "mmcif" : "pdb",
            { dataLabel: filename || "structure" },
          );
          if (token !== loadTokenRef.current) return;

          const st = plugin.managers.structure.hierarchy.current.structures[0] ?? null;
          const comps = getPolymerComponents(st);

          if (detected.polymerCount > 0 && detected.polymerCount <= 12) {
            for (const comp of comps) {
              if (!comp.cell) continue;
              try {
                await plugin.builders.structure.representation.addRepresentation(comp.cell, {
                  type: "ball-and-stick",
                  color: "element-symbol",
                });
              } catch {
                /* ignore */
              }
            }
          } else if (reprMode === "sticks") {
            const toDel: string[] = [];
            for (const comp of comps) {
              for (const r of comp.representations ?? []) {
                const name = r.cell?.transform?.params?.type?.name;
                if (name === "cartoon" || name === "ball-and-stick") {
                  const ref = r.cell?.transform?.ref;
                  if (ref) toDel.push(ref);
                }
              }
            }
            await deleteRefs(plugin, toDel);
            for (const comp of comps) {
              if (!comp.cell) continue;
              try {
                await plugin.builders.structure.representation.addRepresentation(comp.cell, {
                  type: "ball-and-stick",
                });
              } catch {
                /* ignore */
              }
            }
          }

          const initialTheme = colorMode === "plddt" && !detected.hasPlddt ? "chain" : colorMode;
          await applyThemeToComponents(plugin, comps, initialTheme);
          if (localSurface) await syncSurface(true);
          if (localBonds) await syncBonds(true);
        }

        try {
          plugin.canvas3d?.setProps({ renderer: { backgroundColor: bgHex } });
        } catch {
          /* ignore */
        }
        viewer.handleResize();
        window.requestAnimationFrame(() => {
          if (mountedRef.current && token === loadTokenRef.current) {
            setSceneReady(true);
          }
        });
      } catch (err) {
        if (mountedRef.current && token === loadTokenRef.current) {
          setError(err instanceof Error ? err.message : "Erreur de rendu 3D Mol*.");
        }
      } finally {
        if (mountedRef.current && token === loadTokenRef.current) {
          setLoading(false);
        }
      }
    })();
    // Intentionally exclude colorMode/reprMode/localBonds/localSurface toggles from full reload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdbText, format, isSuperposeMode, superposeDataKey, superposeStyle, retryKey, filename]);

  // Apply visibility updates in superposition mode without reloading geometries
  React.useEffect(() => {
    if (!isSuperposeMode || !structures || !viewerRef.current) return;
    const plugin = viewerRef.current.plugin;
    for (const s of structures) {
      const entry = superposedMapRef.current.get(s.id);
      if (!entry) continue;
      setSubtreeHidden(plugin, entry.cellRef, entry.allComps, s.visible === false);
    }
  }, [isSuperposeMode, structures]);

  // Dynamic colorMode updates without reloading structure
  React.useEffect(() => {
    if (isSuperposeMode || !viewerRef.current) return;
    const plugin = viewerRef.current.plugin;
    const st = plugin.managers.structure.hierarchy.current.structures[0] ?? null;
    const comps = getPolymerComponents(st);
    if (!comps.length) return;
    const resolvedMode = colorMode === "plddt" && !entities.hasPlddt ? "chain" : colorMode;
    void applyThemeToComponents(plugin, comps, resolvedMode);
  }, [colorMode, isSuperposeMode, entities.hasPlddt]);

  // Dynamic reprMode updates without reloading structure
  React.useEffect(() => {
    if (isSuperposeMode || !viewerRef.current) return;
    const plugin = viewerRef.current.plugin;
    const st = plugin.managers.structure.hierarchy.current.structures[0] ?? null;
    const comps = getPolymerComponents(st);
    if (!comps.length) return;

    const targetType = reprMode === "sticks" ? "ball-and-stick" : "cartoon";
    (async () => {
      const toDel: string[] = [];
      for (const comp of comps) {
        for (const r of comp.representations ?? []) {
          const name = r.cell?.transform?.params?.type?.name;
          if (name === "cartoon" || name === "ball-and-stick") {
            const ref = r.cell?.transform?.ref;
            if (ref) toDel.push(ref);
          }
        }
      }
      await deleteRefs(plugin, toDel);
      for (const comp of comps) {
        if (!comp.cell) continue;
        try {
          await plugin.builders.structure.representation.addRepresentation(comp.cell, {
            type: targetType,
          });
        } catch {
          /* ignore */
        }
      }
      await applyThemeToComponents(plugin, comps, colorMode);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reprMode, isSuperposeMode]);

  // Clear any 3D spotlight label & persistent selection tint
  const clearSpotlight = React.useCallback(async () => {
    const plugin = viewerRef.current?.plugin;
    if (!plugin) return;
    try {
      plugin.managers.interactivity.lociSelects.deselectAll();
    } catch {
      /* ignore */
    }
    if (spotlightRefsRef.current.length > 0) {
      await deleteRefs(plugin, spotlightRefsRef.current);
      spotlightRefsRef.current = [];
    }
  }, []);
  clearSpotlightRef.current = clearSpotlight;

  // Focus helpers with luminous amber-gold selection spotlight + 3D floating callout label
  const focusElements = React.useCallback(
    async (
      elements: Record<string, unknown>,
      opts?: { labelText?: string | null; keepSelection?: boolean; skipCamera?: boolean },
    ) => {
      const viewer = viewerRef.current;
      if (!viewer) return;
      const plugin = viewer.plugin;
      const keepSelection = opts?.keepSelection !== false;
      try {
        if (spotlightRefsRef.current.length > 0) {
          await deleteRefs(plugin, spotlightRefsRef.current);
          spotlightRefsRef.current = [];
        }
        await Promise.resolve(viewer.structureInteractivity({ elements, action: "select" }));
        let loci: unknown = null;
        for (const entry of plugin.managers.structure.selection.entries.values()) {
          if (entry.selection?.elements && entry.selection.elements.length > 0) {
            loci = entry.selection;
            break;
          }
        }
        if (!keepSelection) {
          plugin.managers.interactivity.lociSelects.deselectAll();
        }
        if (loci) {
          plugin.managers.structure.focus.setFromLoci(loci);
          if (!opts?.skipCamera) {
            plugin.managers.camera.focusLoci(loci, { durationMs: 360 });
          }

          // Attach crisp 3D floating callout label with tether pointer directly to the selected entity
          const labelText = opts?.labelText;
          if (labelText) {
            const measurement = (plugin.managers.structure as unknown as {
              measurement?: {
                addLabel?: (
                  targetLoci: unknown,
                  params?: Record<string, unknown>,
                ) => Promise<{
                  selection?: { ref?: string };
                  representation?: { ref?: string };
                } | undefined>;
              };
            }).measurement;
            if (measurement?.addLabel) {
              const isLightScene = isPublicationBg || theme === "light";
              const res = await measurement.addLabel(loci, {
                labelParams: {
                  customText: labelText,
                  textColor: isLightScene ? 0x09090b : 0xfef3c7,
                  textSize: 0.3,
                  background: true,
                  backgroundColor: isLightScene ? 0xffffff : 0x111216,
                  backgroundOpacity: 0.9,
                  backgroundMargin: 0.2,
                  borderWidth: 0.12,
                  borderColor: 0xffc83d,
                  offsetY: 1.35,
                  offsetZ: 0.5,
                  tether: true,
                  tetherLength: 0.9,
                  tetherBaseWidth: 0.16,
                },
              });
              const refs: string[] = [];
              if (res?.representation?.ref) refs.push(res.representation.ref);
              if (res?.selection?.ref) refs.push(res.selection.ref);
              spotlightRefsRef.current = refs;
            }
          }
        }
      } catch {
        /* ignore focus error on missing entity */
      }
    },
    [isPublicationBg, theme],
  );

  const handleFocusAll = React.useCallback(() => {
    const plugin = viewerRef.current?.plugin;
    if (!plugin) return;
    setActiveFocus("all");
    onPocketModeChangeRef.current?.(false);
    onSelectResidueRef.current?.(null);
    void clearSpotlight();
    if (!showBondsProp && localBonds) {
      setLocalBonds(false);
      void syncBonds(false);
    }
    try {
      plugin.managers.structure.focus.clear();
      plugin.managers.camera.reset(undefined, 360);
    } catch {
      /* ignore */
    }
  }, [clearSpotlight, localBonds, showBondsProp, syncBonds]);

  const handleFocusPocket = React.useCallback(() => {
    const items: Array<Record<string, unknown>> = [];
    const l = entities.ligands[0];
    const m = entities.metals[0];
    if (l) {
      items.push({
        auth_comp_id: l.auth_comp_id,
        auth_asym_id: l.auth_asym_id,
        ...(l.auth_seq_id !== undefined ? { auth_seq_id: l.auth_seq_id } : {}),
      });
    }
    if (m) {
      items.push({
        auth_comp_id: m.auth_comp_id,
        auth_asym_id: m.auth_asym_id,
        ...(m.auth_seq_id !== undefined ? { auth_seq_id: m.auth_seq_id } : {}),
      });
    }
    if (items.length === 0) return;
    setActiveFocus("pocket");
    onPocketModeChangeRef.current?.(true);
    if (!isSuperposeMode) {
      setLocalBonds(true);
      void syncBonds(true);
    }
    void focusElements(items.length > 1 ? { items } : items[0], {
      keepSelection: false,
      labelText: null,
    });
  }, [entities.ligands, entities.metals, focusElements, isSuperposeMode, syncBonds]);

  const handleFocusMetal = React.useCallback(() => {
    const m = entities.metals[0];
    if (!m) return;
    setActiveFocus("metal");
    onPocketModeChangeRef.current?.(false);
    const prettyMetal =
      METAL_DISPLAY[m.element ?? ""] ||
      METAL_DISPLAY[m.auth_comp_id] ||
      m.element ||
      m.auth_comp_id;
    void focusElements(
      {
        auth_comp_id: m.auth_comp_id,
        auth_asym_id: m.auth_asym_id,
        ...(m.auth_seq_id !== undefined ? { auth_seq_id: m.auth_seq_id } : {}),
      },
      { labelText: prettyMetal, keepSelection: true },
    );
  }, [entities.metals, focusElements]);

  const handleFocusLigand = React.useCallback(() => {
    const l = entities.ligands[0];
    if (!l) return;
    setActiveFocus("ligand");
    onPocketModeChangeRef.current?.(false);
    void focusElements(
      {
        auth_comp_id: l.auth_comp_id,
        auth_asym_id: l.auth_asym_id,
        ...(l.auth_seq_id !== undefined ? { auth_seq_id: l.auth_seq_id } : {}),
      },
      { labelText: `Ligand (${l.auth_comp_id})`, keepSelection: true },
    );
  }, [entities.ligands, focusElements]);

  // Sync highlightedResidue from SequenceRibbon / PocketPanel / PlddtChart / PaeHeatmap / CompareView Mutations
  React.useEffect(() => {
    if (!viewerRef.current || loading) return;
    if (highlightedResidue === null || highlightedResidue === undefined) {
      void clearSpotlight();
      return;
    }
    const shortTag =
      highlightedLabelRef.current?.split(" · ")[0]?.trim() || `Rés. ${highlightedResidue}`;
    // Skip camera jump if this residue was just clicked directly inside the 3D canvas, but still show the spotlight + label!
    const from3d = last3dClickedSeqRef.current === highlightedResidue;
    if (from3d) last3dClickedSeqRef.current = null;
    void focusElements(
      { auth_seq_id: highlightedResidue },
      { labelText: shortTag, keepSelection: true, skipCamera: from3d },
    );
  }, [highlightedResidue, loading, focusElements, clearSpotlight]);

  // Real-time hover highlight in 3D without moving camera (UI → 3D glow)
  React.useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || loading) return;
    const plugin = viewer.plugin as unknown as {
      managers?: {
        interactivity?: {
          lociHighlights?: {
            clearHighlights?: () => void;
          };
        };
      };
    };
    if (hoveredResidue === null || hoveredResidue === undefined) {
      try {
        plugin.managers?.interactivity?.lociHighlights?.clearHighlights?.();
      } catch {
        /* ignore */
      }
      return;
    }
    // Avoid echo if the hover originated inside the 3D canvas itself
    if (lastHoveredSeqRef.current === hoveredResidue) return;
    try {
      void Promise.resolve(
        viewer.structureInteractivity({
          elements: { auth_seq_id: hoveredResidue },
          action: "highlight",
        }),
      ).catch(() => {
        /* ignore missing residue in current model */
      });
    } catch {
      /* ignore synchronous interactivity error */
    }
  }, [hoveredResidue, loading]);

  // Sync explicit focusTarget (e.g. clicking a specific metal ion, ligand, pocket residue, or mutation)
  React.useEffect(() => {
    if (!viewerRef.current || loading || !focusTarget) return;
    const elements: Record<string, unknown> = {};
    if (focusTarget.auth_asym_id) elements.auth_asym_id = focusTarget.auth_asym_id;
    if (focusTarget.auth_seq_id !== undefined) elements.auth_seq_id = focusTarget.auth_seq_id;
    if (focusTarget.auth_comp_id) elements.auth_comp_id = focusTarget.auth_comp_id;
    if (Object.keys(elements).length === 0) return;
    setActiveFocus(focusTarget.auth_comp_id ? "metal" : "all");
    void focusElements(elements, {
      labelText: focusTarget.label ?? null,
      keepSelection: true,
    });
  }, [focusTarget, loading, focusElements]);

  const handleToggleBonds = () => {
    const next = !localBonds;
    setLocalBonds(next);
    void syncBonds(next);
  };

  const handleToggleSurface = () => {
    const next = !localSurface;
    setLocalSurface(next);
    void syncSurface(next);
  };

  const handleToggleSpin = () => {
    setSpinInternal(!localSpin);
  };

  const handleCaptureHd = React.useCallback(
    async (mode: "studio" | "white") => {
      const plugin = viewerRef.current?.plugin as unknown as {
        canvas3d?: {
          setProps?: (p: Record<string, unknown>) => void;
          requestDraw?: (force?: boolean) => void;
          commit?: (isSynchronous?: boolean) => void;
        };
        helpers?: {
          viewportScreenshot?: {
            getImageDataUri?: () => Promise<string>;
          };
        };
      } | undefined;
      if (!plugin) return;
      setCapturing(true);
      const waitFrame = () =>
        new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      try {
        if (mode === "white") {
          plugin.canvas3d?.setProps?.({ renderer: { backgroundColor: 0xffffff } });
          plugin.canvas3d?.requestDraw?.(true);
          await waitFrame();
          await waitFrame();
        }

        let dataUrl: string | null = null;
        if (plugin.helpers?.viewportScreenshot?.getImageDataUri) {
          try {
            dataUrl = await plugin.helpers.viewportScreenshot.getImageDataUri();
          } catch {
            dataUrl = null;
          }
        }
        if (!dataUrl) {
          const canvas = canvasHostRef.current?.querySelector("canvas") as HTMLCanvasElement | null;
          if (canvas) {
            plugin.canvas3d?.commit?.(true);
            dataUrl = canvas.toDataURL("image/png");
          }
        }
        if (dataUrl) {
          const safeBase = (filename || "optobind_structure")
            .replace(/\.[^.]+$/, "")
            .replace(/[^a-zA-Z0-9_-]+/g, "_");
          const a = document.createElement("a");
          a.href = dataUrl;
          a.download = `${safeBase}_${mode === "white" ? "publication_white" : "studio"}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setCapturedOk(true);
          window.setTimeout(() => setCapturedOk(false), 1800);
        }
      } finally {
        if (mode === "white") {
          plugin.canvas3d?.setProps?.({ renderer: { backgroundColor: bgHex } });
          plugin.canvas3d?.requestDraw?.(true);
        }
        setCapturing(false);
      }
    },
    [bgHex, filename],
  );

  const hasData = isSuperposeMode
    ? Boolean(structures && structures.some((s) => s.pdbText))
    : Boolean(pdbText);

  const metalLabel = entities.metals[0]
    ? METAL_DISPLAY[entities.metals[0].element ?? ""] ||
      METAL_DISPLAY[entities.metals[0].auth_comp_id] ||
      entities.metals[0].element ||
      entities.metals[0].auth_comp_id
    : "Métal";

  return (
    <div
      ref={containerRef}
      style={{ backgroundColor: bgCss }}
      className={cn(
        "relative w-full h-full min-h-[160px] overflow-hidden select-none",
        !flush && "rounded-[var(--radius-md)] border border-[var(--border)]",
        className,
      )}
    >
      {/* Single WebGL2 Mol* mount host — smooth fade-in on obsidian backdrop eliminates white init flash */}
      <div
        ref={canvasHostRef}
        className={cn(
          "absolute inset-0 h-full w-full transition-opacity duration-200 ease-out",
          sceneReady && !loading ? "opacity-100" : "opacity-0",
        )}
      />

      {/* Subtle Cinema optical spotlight vignette (disabled in live white Publication mode) */}
      {hasData && !isPublicationBg && !contextLost && !error && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10"
          style={{
            background:
              theme === "dark"
                ? "radial-gradient(ellipse 72% 68% at 50% 48%, rgba(255,255,255,0.035) 0%, rgba(10,11,14,0) 58%, rgba(0,0,0,0.42) 100%)"
                : "radial-gradient(ellipse 74% 70% at 50% 48%, rgba(255,255,255,0.35) 0%, rgba(246,247,249,0) 65%, rgba(15,23,42,0.05) 100%)",
          }}
        />
      )}

      {/* Empty state */}
      {!hasData && !loading && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[var(--bg-surface)] px-6 text-center">
          <Box className="h-7 w-7 text-[var(--text-muted)]" />
          <p className="text-[13px] text-[var(--text-secondary)] max-w-xs">{emptyMessage}</p>
        </div>
      )}

      {/* Loading overlay */}
      {loading && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--bg-canvas)]/70">
          <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            <span>Chargement 3D…</span>
          </div>
        </div>
      )}

      {/* WebGL context-lost or error fallback */}
      {(contextLost || error) && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[var(--bg-surface)]/95 px-6 text-center">
          <AlertTriangle className="h-7 w-7 text-[var(--status-warn)]" />
          <div className="space-y-1 max-w-sm">
            <p className="text-[13px] font-medium text-[var(--text-primary)]">
              {contextLost ? "Contexte WebGL2 perdu" : "Rendu 3D indisponible"}
            </p>
            <p className="text-[12px] text-[var(--text-secondary)]">
              {contextLost
                ? "Le GPU a réinitialisé la scène 3D (trop d’onglets ou mémoire saturée)."
                : error}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setContextLost(false);
              setError(null);
              setRetryKey((k) => k + 1);
            }}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Réinitialiser la scène
          </button>
        </div>
      )}

      {/* Floating Cinema frosted-glass toolbar — full width top edge, zero collision with Mol* controls */}
      {hasData && !contextLost && !error && (
        <div className="pointer-events-none absolute top-2.5 right-2.5 left-2.5 z-20 flex flex-wrap items-center justify-between gap-1.5">
          <div className="pointer-events-auto flex min-w-0 shrink-0 items-center gap-1.5">
          {/* Focus group */}
          <div className="seg-track cinema-glass">
            <button
              type="button"
              data-active={activeFocus === "all"}
              onClick={handleFocusAll}
              className="seg-item h-[24px] px-1.5 text-[11px]"
              title="Vue globale — recentrer la caméra sur toute la protéine"
            >
              {compactToolbar ? "Global" : "Vue globale"}
            </button>
            {(entities.ligands.length > 0 || entities.metals.length > 0) && (
              <button
                type="button"
                data-active={activeFocus === "pocket"}
                onClick={handleFocusPocket}
                className="seg-item h-[24px] px-1.5 text-[11px]"
                title="Mode Poche active — zoome la cavité et affiche les bâtonnets & liaisons non covalentes"
              >
                <Target className={cn("h-3 w-3", activeFocus === "pocket" && "text-[var(--status-pass)]")} />
                Poche
              </button>
            )}
            {entities.metals.length > 0 && (
              <button
                type="button"
                data-active={activeFocus === "metal"}
                onClick={handleFocusMetal}
                className="seg-item h-[24px] px-1.5 text-[11px]"
                title={`Centrer sur ${metalLabel}`}
              >
                <Atom className={cn("h-3 w-3", activeFocus === "metal" && "text-[var(--accent)]")} />
                {metalLabel}
              </button>
            )}
            {entities.ligands.length > 0 && (
              <button
                type="button"
                data-active={activeFocus === "ligand"}
                onClick={handleFocusLigand}
                className="seg-item h-[24px] px-1.5 text-[11px]"
                title="Centrer sur le ligand"
              >
                <Sparkles className={cn("h-3 w-3", activeFocus === "ligand" && "text-[var(--status-pass)]")} />
                Ligand
              </button>
            )}
          </div>

          {/* Representation toggles (hidden in compactToolbar when parent provides Affichage popover) */}
          {!compactToolbar && (
            <div className="seg-track cinema-glass">
              {!isSuperposeMode && (
                <button
                  type="button"
                  data-active={localBonds}
                  onClick={handleToggleBonds}
                  title="Afficher / masquer les liaisons non covalentes"
                  className="seg-item h-[24px] px-2 text-[11px]"
                >
                  <Link2 className={cn("h-3 w-3", localBonds && "text-[var(--accent)]")} />
                  <span>Liaisons</span>
                </button>
              )}
              <button
                type="button"
                data-active={localSurface}
                onClick={handleToggleSurface}
                title="Surface moléculaire translucide"
                className="seg-item h-[24px] px-2 text-[11px]"
              >
                <Layers className={cn("h-3 w-3", localSurface && "text-[var(--accent)]")} />
                <span>Surface</span>
              </button>
              <button
                type="button"
                data-active={localSpin}
                onClick={handleToggleSpin}
                title="Rotation continue"
                className="seg-item h-[24px] px-2 text-[11px]"
              >
                <RotateCw className={cn("h-3 w-3", localSpin && "animate-spin text-[var(--accent)]")} />
                <span>Spin</span>
              </button>
              <button
                type="button"
                onClick={handleFocusAll}
                title="Recentrer la caméra"
                className="seg-item h-[24px] px-2 text-[11px]"
              >
                <Crosshair className="h-3 w-3" />
                <span>Centrer</span>
              </button>
            </div>
          )}

          {/* 1-Click Publication HD PNG Snapshot Popover */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                disabled={capturing}
                title="Capture HD PNG (Studio ou Fond Blanc Publication)"
                className={cn(
                  "cinema-glass inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[11px] font-medium transition-colors",
                  capturedOk
                    ? "text-[var(--status-pass)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                )}
              >
                {capturing ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : capturedOk ? (
                  <Check className="h-3 w-3 text-[var(--status-pass)]" />
                ) : (
                  <Camera className="h-3 w-3" />
                )}
                <span>{capturedOk ? "PNG" : "HD"}</span>
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="start"
                sideOffset={6}
                className="z-50 w-[205px] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 text-[12px] text-[var(--text-primary)]"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--text-muted)]">
                  Capture 3D Haute Résolution
                </div>
                <button
                  type="button"
                  onClick={() => void handleCaptureHd("studio")}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>PNG Fond Studio</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCaptureHd("white")}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[var(--status-pass)]" />
                  <span>PNG Fond Blanc (Article)</span>
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          </div>

          {topOverlay && (
            <div className="pointer-events-auto flex min-w-0 shrink-0 items-center gap-1.5">
              {topOverlay}
            </div>
          )}
        </div>
      )}

      {/* AlphaFold pLDDT frosted-glass legend (hidden while loading so no false fallback pill flickers) */}
      {hasData && sceneReady && !loading && !isSuperposeMode && colorMode === "plddt" && !contextLost && !error && (
        entities.hasPlddt ? (
          <div className="cinema-glass absolute bottom-2.5 left-2.5 z-20 inline-flex items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[10.5px] font-medium text-[var(--text-secondary)] font-mono-num">
            <span className="text-[var(--text-muted)] font-sans">pLDDT</span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#0053d6]" />
              &gt;90
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#65cbf3]" />
              70–90
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#ffdb13]" />
              50–70
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#ff7d45]" />
              &lt;50
            </span>
          </div>
        ) : (
          <div
            title="Cette structure (MD / squelette) ne stocke pas de score pLDDT par résidu — coloration par chaîne affichée."
            className="cinema-glass absolute bottom-2.5 left-2.5 z-20 inline-flex items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-[10.5px] font-medium text-[var(--text-secondary)]"
          >
            <span className="h-2 w-2 rounded-full bg-[#1b9e77]" />
            <span>Par chaîne</span>
            <span className="text-[var(--text-muted)]">· sans pLDDT</span>
          </div>
        )
      )}

      {/* Optional custom bottom-left overlay (e.g. Comparateur Fantôme / Tubes / Solide switcher) */}
      {hasData && bottomLeftOverlay && !contextLost && !error && (
        <div className="pointer-events-auto absolute bottom-2.5 left-2.5 z-20 flex items-center gap-1.5">
          {bottomLeftOverlay}
        </div>
      )}

      {/* Superposition frosted-glass color legend (hidden when parent already shows candidates) */}
      {hasData && isSuperposeMode && !hideSuperposeLegend && !bottomLeftOverlay && structures && !contextLost && !error && (
        <div className="cinema-glass absolute bottom-2.5 left-2.5 z-20 flex flex-wrap items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
          {structures.map((s, i) => {
            const hex = s.color ?? SUPERPOSE_PALETTE[i % SUPERPOSE_PALETTE.length];
            const visible = s.visible !== false;
            return (
              <span
                key={s.id}
                className={cn(
                  "inline-flex items-center gap-1.5 font-mono-num",
                  !visible && "opacity-40 line-through",
                )}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full border border-black/15"
                  style={{ backgroundColor: hexToCss(hex) }}
                />
                {s.label}
              </span>
            );
          })}
        </div>
      )}

      {/* Sleek 1-line frosted-glass hover pill OR focused/highlighted residue indicator with 1-click clear */}
      {hasData && (hoverText || focusTarget?.label || highlightedLabel || highlightedResidue !== null) && !contextLost && !error && (
        <div
          className={cn(
            "cinema-glass absolute right-2.5 bottom-2.5 z-20 inline-flex max-w-[75%] items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[11.5px] font-mono-num text-[var(--text-primary)]",
            hoverText ? "pointer-events-none" : "pointer-events-auto",
          )}
        >
          <span className="truncate">
            {hoverText ? (
              hoverText
            ) : highlightedLabel ? (
              <>
                Focus{" "}
                <span className="font-semibold text-[var(--accent)]">{highlightedLabel}</span>
              </>
            ) : focusTarget?.label ? (
              <>
                Focus{" "}
                <span className="font-semibold text-[var(--accent)]">{focusTarget.label}</span>
              </>
            ) : (
              <>
                Résidu{" "}
                <span className="font-semibold text-[var(--accent)]">{highlightedResidue}</span>
              </>
            )}
          </span>
          {!hoverText && onSelectResidue && highlightedResidue !== null && (
            <button
              type="button"
              onClick={() => {
                onSelectResidue(null);
                handleFocusAll();
              }}
              title="Réinitialiser le focus et revenir en vue globale"
              aria-label="Effacer le focus résidu"
              className="-mr-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
