/**
 * Zero-latency client-side PDB structural & geometric analyzer for Target Builder:
 *   - Metal ion detection & coordination sphere analysis (donor atoms, distances, CN)
 *   - Target-to-reporter (metal <-> fluorophore/ligand) distance analysis
 *   - Backbone Cα–Cα continuity & linker length estimation
 *   - Curated 1-click biosensor templates
 */

export interface MetalCoordBond {
  metalLabel: string;
  metalElement: string;
  chain: string;
  resname: string;
  resseq: number;
  atomName: string;
  distanceA: number;
  status: "ideal" | "long";
}

export interface MetalSiteSummary {
  id: string;
  element: string;
  chain: string;
  resseq: number;
  x: number;
  y: number;
  z: number;
  bonds: MetalCoordBond[];
  idealCn: string;
}

export interface LigandSummary {
  id: string;
  resname: string;
  chain: string;
  resseq: number;
  nAtoms: number;
  cx: number;
  cy: number;
  cz: number;
}

export interface GapRow {
  from: string;
  to: string;
  fromResseq: number;
  toResseq: number;
  distanceA: number;
  minLinkerAa: number | null;
  status: "ok" | "warn" | "gap";
  note: string;
}

export interface PdbGeometryReport {
  nResidues: number;
  chains: Array<{ id: string; nResidues: number; minRes: number; maxRes: number }>;
  metals: MetalSiteSummary[];
  ligands: LigandSummary[];
  gaps: GapRow[];
  metalToLigandCenterA: number | null;
  metalToLigandMinA: number | null;
  couplingStatus: "optimal" | "close" | "far" | null;
  totalAtoms: number;
  embeddedContigs: string | null;
  hasBreaks: boolean;
}

export interface BiosensorTemplate {
  id: string;
  name: string;
  subtitle: string;
  sourceCode: string;
  targetHint: string;
  mode: "metal_site" | "ligand_pocket" | "domain";
  ligandHint: string;
  pubchemFallback: string;
  reporterDistance: number;
  lengthRange: [number, number];
  contigsHint: string;
  pocketCutoff: number;
  maxAnchors: number;
}

export const BIOSENSOR_TEMPLATES: BiosensorTemplate[] = [
  {
    id: "ca_1cll_dfho",
    name: "Ca²⁺ EF-hand · DFHO",
    subtitle: "Calmoduline 1CLL (6 coord.) + fluorophore DFHO",
    sourceCode: "1CLL",
    targetHint: "1cll",
    mode: "metal_site",
    ligandHint: "dfho",
    pubchemFallback: "DFHO",
    reporterDistance: 6.8,
    lengthRange: [120, 150],
    contigsHint: "38-48,A1-12,70-90",
    pocketCutoff: 4.5,
    maxAnchors: 6,
  },
  {
    id: "zn_1a1l_dfhbi",
    name: "Zn²⁺ Doigt de zinc · DFHBI-1T",
    subtitle: "Motif Cys2His2 1A1L (4 coord.) + DFHBI-1T",
    sourceCode: "1A1L",
    targetHint: "1a1l",
    mode: "metal_site",
    ligandHint: "dfhbi",
    pubchemFallback: "DFHBI-1T",
    reporterDistance: 6.8,
    lengthRange: [100, 130],
    contigsHint: "auto",
    pocketCutoff: 4.5,
    maxAnchors: 4,
  },
  {
    id: "zn_2cba_dfho",
    name: "Zn²⁺ His3 (2CBA) · DFHO",
    subtitle: "Anhydrase carbonique 2CBA (site His3) + DFHO",
    sourceCode: "2CBA",
    targetHint: "2cba",
    mode: "metal_site",
    ligandHint: "dfho",
    pubchemFallback: "DFHO",
    reporterDistance: 6.8,
    lengthRange: [110, 145],
    contigsHint: "auto",
    pocketCutoff: 4.5,
    maxAnchors: 4,
  },
  {
    id: "biotin_1stp_dfho",
    name: "Biotine (1STP) · DFHO",
    subtitle: "Poche streptavidine haute affinité + DFHO",
    sourceCode: "1STP",
    targetHint: "1stp",
    mode: "ligand_pocket",
    ligandHint: "dfho",
    pubchemFallback: "DFHO",
    reporterDistance: 7.5,
    lengthRange: [120, 155],
    contigsHint: "auto",
    pocketCutoff: 4.5,
    maxAnchors: 6,
  },
];

const METAL_ELEMENTS = new Set(["CA", "ZN", "MG", "FE", "MN", "CU", "CO", "NI", "CD", "HG", "NA", "K"]);
const WATER_NAMES = new Set(["HOH", "WAT", "TIP", "TIP3", "DOD", "SOL"]);
const IDEAL_CN: Record<string, string> = {
  CA: "6–7 (EF-hand)",
  MG: "6 (octaédrique)",
  ZN: "4 (tétraédrique)",
  FE: "4–6",
  MN: "6 (octaédrique)",
  CU: "4 (plan/tétr.)",
};
const DONOR_PREFIXES = ["O", "N", "S"];

interface AtomRec {
  record: "ATOM" | "HETATM";
  atomName: string;
  resname: string;
  chain: string;
  resseq: number;
  x: number;
  y: number;
  z: number;
  element: string;
}

export function analyzePdbGeometry(pdbText: string | null): PdbGeometryReport {
  const empty: PdbGeometryReport = {
    nResidues: 0,
    chains: [],
    metals: [],
    ligands: [],
    gaps: [],
    metalToLigandCenterA: null,
    metalToLigandMinA: null,
    couplingStatus: null,
    totalAtoms: 0,
    embeddedContigs: null,
    hasBreaks: false,
  };
  if (!pdbText) return empty;

  // Parse optional embedded REMARK OPTOBIND CONTIGS to display exact linker ranges
  let embeddedContigs: string | null = null;
  const embeddedLinkers = new Map<string, string>();
  const contigMatch = pdbText.match(/REMARK\s+OPTOBIND\s+CONTIGS\s*:\s*([^\r\n]+)/i);
  if (contigMatch) {
    embeddedContigs = contigMatch[1].trim();
    const tokens = embeddedContigs
      .split(/[,/\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (let i = 1; i < tokens.length - 1; i++) {
      const prev = tokens[i - 1].match(/^([A-Za-z])(\d+)(?:-(\d+))?$/);
      const mid = tokens[i].match(/^(\d+)(?:-(\d+))?$/);
      const next = tokens[i + 1].match(/^([A-Za-z])(\d+)(?:-(\d+))?$/);
      if (prev && mid && next && prev[1].toUpperCase() === next[1].toUpperCase()) {
        const ch = prev[1].toUpperCase();
        const prevEnd = Number(prev[3] ?? prev[2]);
        const nextStart = Number(next[2]);
        const lo = Number(mid[1]);
        const hi = Number(mid[2] ?? mid[1]);
        const label = lo === hi ? `${lo} AA` : `${lo}–${hi} AA`;
        embeddedLinkers.set(`${ch}:${prevEnd}->${nextStart}`, label);
      }
    }
  }

  const atoms: AtomRec[] = [];
  const caAtoms: AtomRec[] = [];
  const chainRes = new Map<string, Set<number>>();

  for (const line of pdbText.split(/\r?\n/)) {
    const isAtom = line.startsWith("ATOM  ");
    const isHet = line.startsWith("HETATM");
    if (!isAtom && !isHet) continue;
    if (line.length < 54) continue;

    const atomName = line.slice(12, 16).trim();
    const resname = line.slice(17, 20).trim().toUpperCase();
    const chain = line.slice(21, 22).trim() || "A";
    const resseq = parseInt(line.slice(22, 26).trim(), 10);
    const x = parseFloat(line.slice(30, 38));
    const y = parseFloat(line.slice(38, 46));
    const z = parseFloat(line.slice(46, 54));
    const rawElem = line.length >= 78 ? line.slice(76, 78).trim().toUpperCase() : "";
    const element = rawElem || atomName.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase();

    if (!Number.isFinite(resseq) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }

    const rec: AtomRec = {
      record: isAtom ? "ATOM" : "HETATM",
      atomName,
      resname,
      chain,
      resseq,
      x,
      y,
      z,
      element,
    };
    atoms.push(rec);

    if (isAtom) {
      let set = chainRes.get(chain);
      if (!set) {
        set = new Set();
        chainRes.set(chain, set);
      }
      set.add(resseq);
      if (atomName === "CA") caAtoms.push(rec);
    }
  }

  // Chain summary
  const chains = Array.from(chainRes.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, set]) => {
      const sorted = Array.from(set).sort((a, b) => a - b);
      return {
        id,
        nResidues: sorted.length,
        minRes: sorted[0] ?? 0,
        maxRes: sorted[sorted.length - 1] ?? 0,
      };
    });
  const nResidues = chains.reduce((acc, c) => acc + c.nResidues, 0);

  // Separate HETATM metals vs organic ligands
  const hetByGroup = new Map<string, AtomRec[]>();
  for (const a of atoms) {
    if (a.record !== "HETATM") continue;
    if (WATER_NAMES.has(a.resname)) continue;
    const key = `${a.chain}:${a.resname}:${a.resseq}`;
    const list = hetByGroup.get(key) ?? [];
    list.push(a);
    hetByGroup.set(key, list);
  }

  const metals: MetalSiteSummary[] = [];
  const ligands: LigandSummary[] = [];
  const ligandAtomsAll: AtomRec[] = [];

  for (const [key, grp] of hetByGroup.entries()) {
    const first = grp[0];
    const isSingleMetal =
      grp.length === 1 &&
      (METAL_ELEMENTS.has(first.resname) || METAL_ELEMENTS.has(first.element));
    if (isSingleMetal) {
      const el = METAL_ELEMENTS.has(first.resname) ? first.resname : first.element;
      const cutoff = el === "CA" || el === "NA" || el === "K" ? 3.1 : 2.85;
      const idealCut = el === "CA" ? 2.75 : 2.45;
      const bonds: MetalCoordBond[] = [];

      for (const pa of atoms) {
        if (pa.record !== "ATOM") continue;
        const eChar = (pa.element || pa.atomName[0] || "").slice(0, 1).toUpperCase();
        if (!DONOR_PREFIXES.includes(eChar)) continue;
        const dx = pa.x - first.x;
        const dy = pa.y - first.y;
        const dz = pa.z - first.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d <= cutoff) {
          bonds.push({
            metalLabel: `${el} ${first.chain}:${first.resseq}`,
            metalElement: el,
            chain: pa.chain,
            resname: pa.resname,
            resseq: pa.resseq,
            atomName: pa.atomName,
            distanceA: d,
            status: d <= idealCut ? "ideal" : "long",
          });
        }
      }
      bonds.sort((a, b) => a.distanceA - b.distanceA);
      metals.push({
        id: key,
        element: el,
        chain: first.chain,
        resseq: first.resseq,
        x: first.x,
        y: first.y,
        z: first.z,
        bonds,
        idealCn: IDEAL_CN[el] ?? "4–6",
      });
    } else if (grp.length >= 3) {
      const cx = grp.reduce((s, a) => s + a.x, 0) / grp.length;
      const cy = grp.reduce((s, a) => s + a.y, 0) / grp.length;
      const cz = grp.reduce((s, a) => s + a.z, 0) / grp.length;
      ligands.push({
        id: key,
        resname: first.resname,
        chain: first.chain,
        resseq: first.resseq,
        nAtoms: grp.length,
        cx,
        cy,
        cz,
      });
      ligandAtomsAll.push(...grp);
    }
  }

  // Target (metal) <-> Reporter (ligand) distance
  let metalToLigandCenterA: number | null = null;
  let metalToLigandMinA: number | null = null;
  let couplingStatus: "optimal" | "close" | "far" | null = null;
  if (metals.length > 0 && ligands.length > 0) {
    const m = metals[0];
    const l = ligands[0];
    metalToLigandCenterA = Math.sqrt(
      (m.x - l.cx) ** 2 + (m.y - l.cy) ** 2 + (m.z - l.cz) ** 2,
    );
    let minD = Infinity;
    for (const la of ligandAtomsAll) {
      const d = Math.sqrt((m.x - la.x) ** 2 + (m.y - la.y) ** 2 + (m.z - la.z) ** 2);
      if (d < minD) minD = d;
    }
    if (Number.isFinite(minD)) metalToLigandMinA = minD;
    couplingStatus =
      metalToLigandCenterA < 4.5
        ? "close"
        : metalToLigandCenterA <= 10.5
          ? "optimal"
          : "far";
  }

  // Cα–Cα continuity & gaps
  const gaps: GapRow[] = [];
  let hasBreaks = false;
  for (let i = 1; i < caAtoms.length; i++) {
    const a = caAtoms[i - 1];
    const b = caAtoms[i];
    if (a.chain !== b.chain) continue;
    const dist = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2);
    const seqDelta = b.resseq - a.resseq;
    if (seqDelta > 1 || dist > 4.4) {
      hasBreaks = true;
      const minLinker = dist > 4.4 ? Math.max(2, Math.ceil(dist / 3.2)) : null;
      const embeddedRange = embeddedLinkers.get(`${a.chain}:${a.resseq}->${b.resseq}`);
      gaps.push({
        from: `${a.chain}:${a.resname}${a.resseq}`,
        to: `${b.chain}:${b.resname}${b.resseq}`,
        fromResseq: a.resseq,
        toResseq: b.resseq,
        distanceA: dist,
        minLinkerAa: minLinker,
        status: dist > 11 ? "gap" : dist > 4.4 ? "warn" : "ok",
        note: embeddedRange
          ? `Linker prévu : ${embeddedRange}`
          : minLinker !== null
            ? `Linker conseillé : ${minLinker}–${minLinker + 3} AA`
            : seqDelta > 1
              ? `Saut de ${seqDelta - 1} rés.`
              : "Liaison étirée",
      });
    }
  }
  if (gaps.length === 0 && caAtoms.length > 1) {
    for (let i = 1; i < Math.min(caAtoms.length, 8); i++) {
      const a = caAtoms[i - 1];
      const b = caAtoms[i];
      if (a.chain !== b.chain) continue;
      const dist = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2);
      gaps.push({
        from: `${a.chain}:${a.resname}${a.resseq}`,
        to: `${b.chain}:${b.resname}${b.resseq}`,
        fromResseq: a.resseq,
        toResseq: b.resseq,
        distanceA: dist,
        minLinkerAa: null,
        status: dist > 4.4 ? "warn" : "ok",
        note: "Squelette continu (~3.8 Å)",
      });
    }
  }

  return {
    nResidues,
    chains,
    metals,
    ligands,
    gaps,
    metalToLigandCenterA,
    metalToLigandMinA,
    couplingStatus,
    totalAtoms: atoms.length,
    embeddedContigs,
    hasBreaks,
  };
}
