/**
 * Real-time client-side 3D binding-pocket & non-covalent interaction analyzer.
 *
 * Parses PDB and mmCIF coordinates in sub-millisecond time to identify:
 *  - Metal coordination geometry (Ca²⁺, Mg²⁺, Zn²⁺, etc. ≤ 2.95 Å)
 *  - Hydrogen bonds (ligand polar ↔ protein N/O/S ≤ 3.50 Å)
 *  - Electrostatic / salt bridges (charged side chains ↔ ligand polar ≤ 4.20 Å)
 *  - π-stacking & cation-π contacts (aromatic rings / Arg·Lys ↔ ligand ≤ 4.50 Å)
 *  - Hydrophobic / van der Waals packing (non-polar C/S/F/Cl ≤ 4.10 Å)
 *  - Severe steric clashes (< 2.20 Å non-metal)
 *
 * Also computes Holo (ON) vs Apo (OFF) contact deltas to pinpoint the exact
 * residues driving the allosteric switch.
 */

export type InteractionType =
  | "metal"
  | "hbond"
  | "salt"
  | "pi"
  | "hydrophobic"
  | "clash";

export type SwitchDeltaStatus =
  | "gained_holo"
  | "tightened"
  | "conserved"
  | "loosened"
  | "apo_only";

export interface PocketContact {
  /** Stable unique identifier (chain:seqId:type:targetKind) */
  id: string;
  type: InteractionType;
  targetKind: "ligand" | "metal";
  targetLabel: string;
  targetAtom: string;
  chain: string;
  seqId: number;
  resName: string;
  resOne: string;
  atomName: string;
  isBackbone: boolean;
  distanceA: number;
  plddt: number | null;
  /** Populated when Apo structure is also analyzed */
  apoDistanceA?: number | null;
  /** Positive = tighter in Holo (d_apo - d_holo > 0) */
  deltaDistA?: number | null;
  switchStatus?: SwitchDeltaStatus;
}

export interface PocketAnalysis {
  contacts: PocketContact[];
  /** Distinct protein residue sequence IDs forming the pocket (sorted by closest contact) */
  pocketResidues: number[];
  /** Best (strongest/closest) contact per protein residue */
  byResidue: Map<number, PocketContact>;
  metalLabel: string | null;
  ligandLabel: string | null;
  counts: Record<InteractionType, number>;
  metalCoordCount: number;
  meanMetalDistA: number | null;
  minLigandDistA: number | null;
}

interface ParsedAtom {
  isHet: boolean;
  atomName: string;
  resName: string;
  chain: string;
  seqId: number;
  x: number;
  y: number;
  z: number;
  bfactor: number;
  element: string;
}

const STANDARD_AA = new Set([
  "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
  "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
  "MSE", "HID", "HIE", "HIP", "CYX", "ASH", "GLH",
]);

const AA3_TO_1: Record<string, string> = {
  ALA: "A", ARG: "R", ASN: "N", ASP: "D", CYS: "C",
  GLN: "Q", GLU: "E", GLY: "G", HIS: "H", HID: "H",
  HIE: "H", HIP: "H", ILE: "I", LEU: "L", LYS: "K",
  MET: "M", MSE: "M", PHE: "F", PRO: "P", SER: "S",
  THR: "T", TRP: "W", TYR: "Y", VAL: "V", CYX: "C",
  ASH: "D", GLH: "E",
};

const WATER_RES = new Set(["HOH", "WAT", "DOD", "H2O", "SOL", "TIP3"]);

const METAL_RES = new Set([
  "CA", "MG", "ZN", "MN", "FE", "CU", "CO", "NI", "NA", "K", "CD", "HG",
  "LA", "EU", "TB", "GD", "YB", "SR", "BA", "CA2", "MG2", "ZN2",
]);

const METAL_ELEMENTS = new Set([
  "CA", "MG", "ZN", "MN", "FE", "CU", "CO", "NI", "NA", "K", "CD", "HG",
  "LA", "EU", "TB", "GD", "YB", "SR", "BA",
]);

const METAL_LABEL_MAP: Record<string, string> = {
  CA: "Ca²⁺",
  CA2: "Ca²⁺",
  MG: "Mg²⁺",
  MG2: "Mg²⁺",
  ZN: "Zn²⁺",
  ZN2: "Zn²⁺",
  MN: "Mn²⁺",
  FE: "Fe",
  CU: "Cu",
  CO: "Co²⁺",
  NI: "Ni²⁺",
  NA: "Na⁺",
  K: "K⁺",
};

const BACKBONE_ATOMS = new Set(["N", "CA", "C", "O", "OXT"]);
const POLAR_ELEMENTS = new Set(["N", "O", "F", "S"]);
const HYDROPHOBIC_ELEMENTS = new Set(["C", "S", "F", "CL", "BR", "I"]);

const AROMATIC_RING_ATOMS: Record<string, Set<string>> = {
  PHE: new Set(["CG", "CD1", "CD2", "CE1", "CE2", "CZ"]),
  TYR: new Set(["CG", "CD1", "CD2", "CE1", "CE2", "CZ"]),
  TRP: new Set(["CG", "CD1", "CD2", "NE1", "CE2", "CE3", "CZ2", "CZ3", "CH2"]),
  HIS: new Set(["CG", "ND1", "CD2", "CE1", "NE2"]),
  HID: new Set(["CG", "ND1", "CD2", "CE1", "NE2"]),
  HIE: new Set(["CG", "ND1", "CD2", "CE1", "NE2"]),
  HIP: new Set(["CG", "ND1", "CD2", "CE1", "NE2"]),
};

const BASIC_RES = new Set(["ARG", "LYS", "HIS", "HIP"]);
const BASIC_ATOMS = new Set(["NH1", "NH2", "NE", "NZ", "ND1", "NE2"]);
const ACIDIC_RES = new Set(["ASP", "GLU"]);
const ACIDIC_ATOMS = new Set(["OD1", "OD2", "OE1", "OE2"]);

const INTERACTION_PRIORITY: Record<InteractionType, number> = {
  clash: 0,
  metal: 1,
  salt: 2,
  hbond: 3,
  pi: 4,
  hydrophobic: 5,
};

function inferElement(atomName: string, rawElement: string, resName: string): string {
  const clean = rawElement.replace(/[^a-zA-Z]/g, "").toUpperCase();
  if (clean && clean !== "X") return clean;
  if (METAL_RES.has(resName)) {
    return resName.replace(/[0-9+-]/g, "");
  }
  const letters = atomName.replace(/[^a-zA-Z]/g, "").toUpperCase();
  if (letters.startsWith("CL")) return "CL";
  if (letters.startsWith("BR")) return "BR";
  if (letters.startsWith("CA") && resName === "CA") return "CA";
  return letters[0] || "C";
}

function parseAtoms(text: string, format: "pdb" | "cif"): ParsedAtom[] {
  const atoms: ParsedAtom[] = [];
  if (!text) return atoms;
  const lines = text.split(/\r?\n/);

  if (format === "cif") {
    const headers: string[] = [];
    let inAtom = false;
    let idx: Record<string, number> = {};
    for (const ln of lines) {
      const s = ln.trim();
      if (s.startsWith("_atom_site.")) {
        inAtom = true;
        headers.push(s);
        idx[s] = headers.length - 1;
        continue;
      }
      if (inAtom && (!s || s.startsWith("#") || s.startsWith("loop_"))) {
        if (atoms.length > 0) break;
        inAtom = false;
        headers.length = 0;
        idx = {};
        continue;
      }
      if (inAtom && headers.length > 0 && (s.startsWith("ATOM") || s.startsWith("HETATM"))) {
        const parts = s.split(/\s+/);
        if (parts.length < headers.length) continue;
        const grp = parts[idx["_atom_site.group_PDB"] ?? 0];
        const atomName = (
          parts[idx["_atom_site.auth_atom_id"] ?? idx["_atom_site.label_atom_id"] ?? 0] ?? ""
        ).replace(/^["']|["']$/g, "");
        const resName = (
          parts[idx["_atom_site.auth_comp_id"] ?? idx["_atom_site.label_comp_id"] ?? 0] ?? ""
        )
          .replace(/^["']|["']$/g, "")
          .toUpperCase();
        const chain = parts[idx["_atom_site.auth_asym_id"] ?? idx["_atom_site.label_asym_id"] ?? 0] || "A";
        const seqStr = parts[idx["_atom_site.auth_seq_id"] ?? idx["_atom_site.label_seq_id"] ?? 0] || "0";
        const seqId = Number.parseInt(seqStr, 10);
        const xi = idx["_atom_site.Cartn_x"];
        const yi = idx["_atom_site.Cartn_y"];
        const zi = idx["_atom_site.Cartn_z"];
        if (xi === undefined || yi === undefined || zi === undefined) continue;
        const x = Number.parseFloat(parts[xi]);
        const y = Number.parseFloat(parts[yi]);
        const z = Number.parseFloat(parts[zi]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const bi = idx["_atom_site.B_iso_or_equiv"];
        const bfactor = bi !== undefined ? Number.parseFloat(parts[bi]) : Number.NaN;
        const ei = idx["_atom_site.type_symbol"];
        const rawEl = ei !== undefined ? parts[ei] : "";
        const element = inferElement(atomName, rawEl, resName);
        if (element === "H" || element === "D") continue;

        atoms.push({
          isHet: grp === "HETATM",
          atomName: atomName.toUpperCase(),
          resName,
          chain,
          seqId: Number.isFinite(seqId) ? seqId : 0,
          x,
          y,
          z,
          bfactor: Number.isFinite(bfactor) ? bfactor : Number.NaN,
          element,
        });
      }
    }
    return atoms;
  }

  for (const ln of lines) {
    const isAtom = ln.startsWith("ATOM  ");
    const isHet = ln.startsWith("HETATM");
    if ((!isAtom && !isHet) || ln.length < 54) continue;
    const atomName = ln.slice(12, 16).trim().toUpperCase();
    const resName = ln.slice(17, 20).trim().toUpperCase();
    const chain = (ln[21] || "A").trim() || "A";
    const seqId = Number.parseInt(ln.slice(22, 26).trim(), 10);
    const x = Number.parseFloat(ln.slice(30, 38));
    const y = Number.parseFloat(ln.slice(38, 46));
    const z = Number.parseFloat(ln.slice(46, 54));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const bfactor = ln.length >= 66 ? Number.parseFloat(ln.slice(60, 66)) : Number.NaN;
    const rawEl = ln.length >= 78 ? ln.slice(76, 78).trim() : "";
    const element = inferElement(atomName, rawEl, resName);
    if (element === "H" || element === "D") continue;

    atoms.push({
      isHet,
      atomName,
      resName,
      chain,
      seqId: Number.isFinite(seqId) ? seqId : 0,
      x,
      y,
      z,
      bfactor: Number.isFinite(bfactor) ? bfactor : Number.NaN,
      element,
    });
  }
  return atoms;
}

function dist3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function centroid(pts: Array<{ x: number; y: number; z: number }>): { x: number; y: number; z: number } | null {
  if (pts.length === 0) return null;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
    sz += p.z;
  }
  return { x: sx / pts.length, y: sy / pts.length, z: sz / pts.length };
}

/**
 * Analyze all non-covalent interactions between protein residues and the
 * bound fluorophore / metal ions in a PDB or mmCIF structure.
 */
export function analyzePocketInteractions(
  text: string | null | undefined,
  format: "pdb" | "cif" = "pdb",
): PocketAnalysis {
  const empty: PocketAnalysis = {
    contacts: [],
    pocketResidues: [],
    byResidue: new Map(),
    metalLabel: null,
    ligandLabel: null,
    counts: { metal: 0, hbond: 0, salt: 0, pi: 0, hydrophobic: 0, clash: 0 },
    metalCoordCount: 0,
    meanMetalDistA: null,
    minLigandDistA: null,
  };
  if (!text) return empty;

  const atoms = parseAtoms(text, format);
  if (atoms.length === 0) return empty;

  const proteinAtoms: ParsedAtom[] = [];
  const metalAtoms: ParsedAtom[] = [];
  const ligandAtoms: ParsedAtom[] = [];

  for (const a of atoms) {
    if (WATER_RES.has(a.resName)) continue;
    if (!a.isHet && STANDARD_AA.has(a.resName)) {
      proteinAtoms.push(a);
    } else if (
      METAL_RES.has(a.resName) ||
      (a.isHet && METAL_ELEMENTS.has(a.element))
    ) {
      metalAtoms.push(a);
    } else if (a.isHet && !STANDARD_AA.has(a.resName)) {
      ligandAtoms.push(a);
    } else if (!STANDARD_AA.has(a.resName)) {
      // Some pipelines write LIG as ATOM records
      ligandAtoms.push(a);
    } else {
      proteinAtoms.push(a);
    }
  }

  // Group protein atoms by residue (chain:seqId)
  const residueMap = new Map<
    string,
    {
      chain: string;
      seqId: number;
      resName: string;
      atoms: ParsedAtom[];
      plddt: number | null;
    }
  >();

  // Detect whether B-factors look like real pLDDT values (varies across protein)
  const bVals: number[] = [];
  for (const a of proteinAtoms) {
    if (a.atomName === "CA" && Number.isFinite(a.bfactor)) {
      bVals.push(a.bfactor);
    }
  }
  const hasRealPlddt =
    bVals.length >= 5 &&
    Math.max(...bVals) > 1 &&
    Math.max(...bVals) <= 100.5 &&
    Math.max(...bVals) - Math.min(...bVals) > 0.5;

  for (const a of proteinAtoms) {
    const key = `${a.chain}:${a.seqId}`;
    let grp = residueMap.get(key);
    if (!grp) {
      grp = {
        chain: a.chain,
        seqId: a.seqId,
        resName: a.resName,
        atoms: [],
        plddt: null,
      };
      residueMap.set(key, grp);
    }
    grp.atoms.push(a);
    if (hasRealPlddt && a.atomName === "CA" && Number.isFinite(a.bfactor)) {
      grp.plddt = Math.round(a.bfactor * 10) / 10;
    }
  }

  const metalLabel =
    metalAtoms.length > 0
      ? METAL_LABEL_MAP[metalAtoms[0].resName] ??
        METAL_LABEL_MAP[metalAtoms[0].element] ??
        metalAtoms[0].resName
      : null;

  const ligandLabel = ligandAtoms.length > 0 ? ligandAtoms[0].resName : null;

  const contactsMap = new Map<string, PocketContact>();

  const registerContact = (c: PocketContact) => {
    const existing = contactsMap.get(c.id);
    if (!existing || c.distanceA < existing.distanceA) {
      contactsMap.set(c.id, c);
    }
  };

  // 1. Metal coordination (≤ 2.95 Å to polar protein O/N/S donor atoms)
  const metalDists: number[] = [];
  for (const m of metalAtoms) {
    const mLabel = METAL_LABEL_MAP[m.resName] ?? METAL_LABEL_MAP[m.element] ?? m.resName;
    for (const grp of residueMap.values()) {
      let bestAtom: ParsedAtom | null = null;
      let bestDist = Infinity;
      for (const pa of grp.atoms) {
        if (!POLAR_ELEMENTS.has(pa.element)) continue;
        const d = dist3(m, pa);
        if (d <= 2.95 && d < bestDist) {
          bestDist = d;
          bestAtom = pa;
        }
      }
      if (bestAtom) {
        metalDists.push(bestDist);
        registerContact({
          id: `${grp.chain}:${grp.seqId}:metal:${mLabel}`,
          type: "metal",
          targetKind: "metal",
          targetLabel: mLabel,
          targetAtom: m.atomName,
          chain: grp.chain,
          seqId: grp.seqId,
          resName: grp.resName,
          resOne: AA3_TO_1[grp.resName] ?? "X",
          atomName: bestAtom.atomName,
          isBackbone: BACKBONE_ATOMS.has(bestAtom.atomName),
          distanceA: Math.round(bestDist * 100) / 100,
          plddt: grp.plddt,
        });
      }
    }
  }

  // 2. Ligand interactions (H-bond, Salt bridge, π-stacking / Cation-π, Hydrophobic, Clash)
  let minLigandDistA: number | null = null;
  if (ligandAtoms.length > 0) {
    const ligName = ligandLabel ?? "LIG";
    const ligPolar = ligandAtoms.filter((a) => POLAR_ELEMENTS.has(a.element));
    const ligHydrophobic = ligandAtoms.filter((a) => HYDROPHOBIC_ELEMENTS.has(a.element));
    const ligAromaticCenter = centroid(
      ligandAtoms.filter((a) => a.element === "C" || a.element === "N"),
    );

    // Quick ligand bounding box for fast residue pre-filtering (5.5 Å padding)
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const la of ligandAtoms) {
      if (la.x < minX) minX = la.x;
      if (la.x > maxX) maxX = la.x;
      if (la.y < minY) minY = la.y;
      if (la.y > maxY) maxY = la.y;
      if (la.z < minZ) minZ = la.z;
      if (la.z > maxZ) maxZ = la.z;
    }

    for (const grp of residueMap.values()) {
      // Fast bbox reject
      let inRange = false;
      for (const pa of grp.atoms) {
        if (
          pa.x >= minX - 5.5 && pa.x <= maxX + 5.5 &&
          pa.y >= minY - 5.5 && pa.y <= maxY + 5.5 &&
          pa.z >= minZ - 5.5 && pa.z <= maxZ + 5.5
        ) {
          inRange = true;
          break;
        }
      }
      if (!inRange) continue;

      // Closest heavy-atom distance + clash check
      let bestClash: { pa: ParsedAtom; la: ParsedAtom; d: number } | null = null;
      let bestHbond: { pa: ParsedAtom; la: ParsedAtom; d: number } | null = null;
      let bestSalt: { pa: ParsedAtom; la: ParsedAtom; d: number } | null = null;
      let bestHydro: { pa: ParsedAtom; la: ParsedAtom; d: number } | null = null;

      for (const pa of grp.atoms) {
        for (const la of ligandAtoms) {
          const d = dist3(pa, la);
          if (minLigandDistA === null || d < minLigandDistA) {
            minLigandDistA = d;
          }
          if (d < 2.2 && (!bestClash || d < bestClash.d)) {
            bestClash = { pa, la, d };
          }
        }
      }

      // Polar H-bond & electrostatic salt bridge (exclude steric clashes < 2.20 Å)
      for (const pa of grp.atoms) {
        if (!POLAR_ELEMENTS.has(pa.element)) continue;
        for (const la of ligPolar) {
          const d = dist3(pa, la);
          if (d < 2.2) continue;
          const isBasicSalt =
            BASIC_RES.has(grp.resName) &&
            BASIC_ATOMS.has(pa.atomName) &&
            (la.element === "O" || la.element === "N");
          const isAcidicSalt =
            ACIDIC_RES.has(grp.resName) &&
            ACIDIC_ATOMS.has(pa.atomName) &&
            la.element === "N";
          if ((isBasicSalt || isAcidicSalt) && d <= 4.2 && (!bestSalt || d < bestSalt.d)) {
            bestSalt = { pa, la, d };
          }
          if (d <= 3.5 && (!bestHbond || d < bestHbond.d)) {
            bestHbond = { pa, la, d };
          }
        }
      }

      // Hydrophobic / van der Waals packing
      for (const pa of grp.atoms) {
        if (!HYDROPHOBIC_ELEMENTS.has(pa.element) || BACKBONE_ATOMS.has(pa.atomName)) continue;
        for (const la of ligHydrophobic) {
          const d = dist3(pa, la);
          if (d <= 4.1 && (!bestHydro || d < bestHydro.d)) {
            bestHydro = { pa, la, d };
          }
        }
      }

      // Aromatic π-stacking or Cation-π
      let bestPiDist: { atomName: string; targetAtom: string; d: number } | null = null;
      const ringSet = AROMATIC_RING_ATOMS[grp.resName];
      if (ringSet) {
        const ringAtoms = grp.atoms.filter((a) => ringSet.has(a.atomName));
        const ringCenter = centroid(ringAtoms);
        if (ringCenter) {
          // Check distance from aromatic ring centroid to ligand carbon/nitrogen atoms (handles multi-ring fluorophores like DFHBI)
          let minRingDist = Infinity;
          let nearestLa: ParsedAtom | null = null;
          for (const la of ligandAtoms) {
            if (la.element !== "C" && la.element !== "N") continue;
            const d = dist3(ringCenter, la);
            if (d < minRingDist) {
              minRingDist = d;
              nearestLa = la;
            }
          }
          if (ligAromaticCenter) {
            const dc = dist3(ringCenter, ligAromaticCenter);
            if (dc < minRingDist) minRingDist = dc;
          }
          if (minRingDist <= 4.5 && nearestLa) {
            bestPiDist = {
              atomName: "Ring",
              targetAtom: nearestLa.atomName,
              d: minRingDist,
            };
          }
        }
      } else if (BASIC_RES.has(grp.resName) && ligAromaticCenter) {
        // Cation-π (Arg/Lys positively charged headgroup ↔ conjugated fluorophore)
        for (const pa of grp.atoms) {
          if (!BASIC_ATOMS.has(pa.atomName)) continue;
          const d = dist3(pa, ligAromaticCenter);
          if (d <= 4.5 && (!bestPiDist || d < bestPiDist.d)) {
            bestPiDist = { atomName: pa.atomName, targetAtom: "π", d };
          }
        }
      }

      if (bestClash) {
        registerContact({
          id: `${grp.chain}:${grp.seqId}:clash:${ligName}`,
          type: "clash",
          targetKind: "ligand",
          targetLabel: ligName,
          targetAtom: bestClash.la.atomName,
          chain: grp.chain,
          seqId: grp.seqId,
          resName: grp.resName,
          resOne: AA3_TO_1[grp.resName] ?? "X",
          atomName: bestClash.pa.atomName,
          isBackbone: BACKBONE_ATOMS.has(bestClash.pa.atomName),
          distanceA: Math.round(bestClash.d * 100) / 100,
          plddt: grp.plddt,
        });
      }
      if (bestSalt) {
        registerContact({
          id: `${grp.chain}:${grp.seqId}:salt:${ligName}`,
          type: "salt",
          targetKind: "ligand",
          targetLabel: ligName,
          targetAtom: bestSalt.la.atomName,
          chain: grp.chain,
          seqId: grp.seqId,
          resName: grp.resName,
          resOne: AA3_TO_1[grp.resName] ?? "X",
          atomName: bestSalt.pa.atomName,
          isBackbone: false,
          distanceA: Math.round(bestSalt.d * 100) / 100,
          plddt: grp.plddt,
        });
      }
      if (bestHbond) {
        registerContact({
          id: `${grp.chain}:${grp.seqId}:hbond:${ligName}`,
          type: "hbond",
          targetKind: "ligand",
          targetLabel: ligName,
          targetAtom: bestHbond.la.atomName,
          chain: grp.chain,
          seqId: grp.seqId,
          resName: grp.resName,
          resOne: AA3_TO_1[grp.resName] ?? "X",
          atomName: bestHbond.pa.atomName,
          isBackbone: BACKBONE_ATOMS.has(bestHbond.pa.atomName),
          distanceA: Math.round(bestHbond.d * 100) / 100,
          plddt: grp.plddt,
        });
      }
      if (bestPiDist) {
        registerContact({
          id: `${grp.chain}:${grp.seqId}:pi:${ligName}`,
          type: "pi",
          targetKind: "ligand",
          targetLabel: ligName,
          targetAtom: bestPiDist.targetAtom,
          chain: grp.chain,
          seqId: grp.seqId,
          resName: grp.resName,
          resOne: AA3_TO_1[grp.resName] ?? "X",
          atomName: bestPiDist.atomName,
          isBackbone: false,
          distanceA: Math.round(bestPiDist.d * 100) / 100,
          plddt: grp.plddt,
        });
      }
      // Only add hydrophobic contact if residue doesn't already have a stronger specific polar/pi/salt bond to the ligand
      if (bestHydro && !bestHbond && !bestSalt && !bestPiDist) {
        registerContact({
          id: `${grp.chain}:${grp.seqId}:hydrophobic:${ligName}`,
          type: "hydrophobic",
          targetKind: "ligand",
          targetLabel: ligName,
          targetAtom: bestHydro.la.atomName,
          chain: grp.chain,
          seqId: grp.seqId,
          resName: grp.resName,
          resOne: AA3_TO_1[grp.resName] ?? "X",
          atomName: bestHydro.pa.atomName,
          isBackbone: false,
          distanceA: Math.round(bestHydro.d * 100) / 100,
          plddt: grp.plddt,
        });
      }
    }
  }

  const contacts = Array.from(contactsMap.values()).sort((a, b) => {
    const pDiff = INTERACTION_PRIORITY[a.type] - INTERACTION_PRIORITY[b.type];
    if (pDiff !== 0) return pDiff;
    if (a.distanceA !== b.distanceA) return a.distanceA - b.distanceA;
    return a.seqId - b.seqId;
  });

  const counts: Record<InteractionType, number> = {
    metal: 0,
    hbond: 0,
    salt: 0,
    pi: 0,
    hydrophobic: 0,
    clash: 0,
  };
  const byResidue = new Map<number, PocketContact>();
  const residueOrder: number[] = [];

  for (const c of contacts) {
    counts[c.type] += 1;
    if (!byResidue.has(c.seqId)) {
      byResidue.set(c.seqId, c);
      residueOrder.push(c.seqId);
    }
  }

  const meanMetalDistA =
    metalDists.length > 0
      ? Math.round((metalDists.reduce((acc, v) => acc + v, 0) / metalDists.length) * 100) / 100
      : null;

  return {
    contacts,
    pocketResidues: residueOrder,
    byResidue,
    metalLabel,
    ligandLabel,
    counts,
    metalCoordCount: counts.metal,
    meanMetalDistA,
    minLigandDistA: minLigandDistA !== null ? Math.round(minLigandDistA * 100) / 100 : null,
  };
}

/**
 * Enrich Holo pocket contacts with Holo (ON) vs Apo (OFF) ligand contact deltas.
 * Identifies which contacts are gained, tightened, conserved, loosened, or Apo-only.
 */
export function compareHoloApoPocket(
  holo: PocketAnalysis,
  apo: PocketAnalysis | null,
): PocketContact[] {
  if (!apo || apo.contacts.length === 0) return holo.contacts;

  // Map Apo ligand contacts by (seqId:type) first, and by seqId (excluding clashes) as fallback
  const apoBySeqType = new Map<string, PocketContact>();
  const apoLigBySeq = new Map<number, PocketContact>();
  for (const c of apo.contacts) {
    if (c.targetKind !== "ligand") continue;
    const typeKey = `${c.seqId}:${c.type}`;
    const prevType = apoBySeqType.get(typeKey);
    if (!prevType || c.distanceA < prevType.distanceA) {
      apoBySeqType.set(typeKey, c);
    }
    if (c.type !== "clash") {
      const prev = apoLigBySeq.get(c.seqId);
      if (!prev || c.distanceA < prev.distanceA) {
        apoLigBySeq.set(c.seqId, c);
      }
    }
  }

  const holoLigSeqs = new Set<number>();
  const merged: PocketContact[] = holo.contacts.map((c) => {
    if (c.targetKind !== "ligand") {
      return {
        ...c,
        switchStatus: "gained_holo" as SwitchDeltaStatus,
      };
    }
    holoLigSeqs.add(c.seqId);
    const apoMatch = apoBySeqType.get(`${c.seqId}:${c.type}`) ?? apoLigBySeq.get(c.seqId);
    if (!apoMatch) {
      return {
        ...c,
        apoDistanceA: null,
        deltaDistA: null,
        switchStatus: "gained_holo" as SwitchDeltaStatus,
      };
    }
    const delta = Math.round((apoMatch.distanceA - c.distanceA) * 100) / 100;
    const status: SwitchDeltaStatus =
      delta >= 0.35 ? "tightened" : delta <= -0.35 ? "loosened" : "conserved";
    return {
      ...c,
      apoDistanceA: apoMatch.distanceA,
      deltaDistA: delta,
      switchStatus: status,
    };
  });

  // Append strong Apo-only ligand contacts (present in OFF state but released in ON)
  for (const c of apo.contacts) {
    if (c.targetKind !== "ligand") continue;
    if (holoLigSeqs.has(c.seqId)) continue;
    if (c.type === "hydrophobic" && c.distanceA > 3.7) continue;
    merged.push({
      ...c,
      id: `${c.id}:apo_only`,
      apoDistanceA: c.distanceA,
      deltaDistA: null,
      switchStatus: "apo_only",
    });
  }

  return merged;
}

export const INTERACTION_META: Record<
  InteractionType,
  { label: string; shortLabel: string; color: string; bg: string; border: string }
> = {
  metal: {
    label: "Coordination métal",
    shortLabel: "Métal",
    color: "var(--accent)",
    bg: "var(--accent-soft)",
    border: "color-mix(in srgb, var(--accent) 32%, transparent)",
  },
  hbond: {
    label: "Liaison H",
    shortLabel: "H-Bond",
    color: "var(--status-pass)",
    bg: "var(--status-pass-soft)",
    border: "color-mix(in srgb, var(--status-pass) 32%, transparent)",
  },
  salt: {
    label: "Électrostatique / Phénolate",
    shortLabel: "Électr.",
    color: "#a855f7",
    bg: "rgba(168, 85, 247, 0.14)",
    border: "rgba(168, 85, 247, 0.34)",
  },
  pi: {
    label: "π-Stacking / Cation-π",
    shortLabel: "π-Stack",
    color: "var(--status-warn)",
    bg: "var(--status-warn-soft)",
    border: "color-mix(in srgb, var(--status-warn) 34%, transparent)",
  },
  hydrophobic: {
    label: "Hydrophobe",
    shortLabel: "Hydroph.",
    color: "var(--text-secondary)",
    bg: "var(--bg-subtle)",
    border: "var(--border-strong)",
  },
  clash: {
    label: "Clash stérique",
    shortLabel: "Clash",
    color: "var(--status-fail)",
    bg: "var(--status-fail-soft)",
    border: "color-mix(in srgb, var(--status-fail) 35%, transparent)",
  },
};
