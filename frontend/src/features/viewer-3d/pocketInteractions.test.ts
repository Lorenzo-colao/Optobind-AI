import { describe, expect, it } from "vitest";
import { analyzePocketInteractions, compareHoloApoPocket } from "./pocketInteractions";

function pad(v: string, w: number, left = false): string {
  return left ? v.padEnd(w, " ").slice(0, w) : v.padStart(w, " ").slice(0, w);
}

function pdbLine(
  rec: "ATOM" | "HETATM",
  serial: number,
  atom: string,
  res: string,
  chain: string,
  seq: number,
  x: number,
  y: number,
  z: number,
  bfac: number,
  el: string,
): string {
  return (
    pad(rec, 6, true) +
    pad(String(serial), 5) +
    " " +
    pad(atom.length < 4 ? ` ${atom}` : atom, 4, true) +
    " " +
    pad(res, 3) +
    " " +
    chain +
    pad(String(seq), 4) +
    "    " +
    pad(x.toFixed(3), 8) +
    pad(y.toFixed(3), 8) +
    pad(z.toFixed(3), 8) +
    "  1.00" +
    pad(bfac.toFixed(2), 6) +
    "          " +
    pad(el, 2)
  );
}

const SAMPLE_HOLO_PDB = [
  // ASP 20 coordinating Ca²⁺ at 2.35 Å
  pdbLine("ATOM", 1, "CA", "ASP", "A", 20, 0.0, 0.0, 0.0, 92.4, "C"),
  pdbLine("ATOM", 2, "OD1", "ASP", "A", 20, 2.35, 0.0, 0.0, 92.4, "O"),
  // ARG 42 forming electrostatic / H-bond to LIG O1 at 2.80 Å
  pdbLine("ATOM", 3, "CA", "ARG", "A", 42, 13.5, 4.5, 0.0, 88.1, "C"),
  pdbLine("ATOM", 4, "NH2", "ARG", "A", 42, 10.0, 2.8, 0.0, 88.1, "N"),
  // TYR 65 π-stacking over LIG ring at 3.80 Å
  pdbLine("ATOM", 5, "CA", "TYR", "A", 65, 10.0, 0.0, 5.8, 91.0, "C"),
  pdbLine("ATOM", 6, "CG", "TYR", "A", 65, 9.5, 0.0, 3.8, 91.0, "C"),
  pdbLine("ATOM", 7, "CD1", "TYR", "A", 65, 10.5, 0.0, 3.8, 91.0, "C"),
  pdbLine("ATOM", 8, "CD2", "TYR", "A", 65, 9.5, 0.8, 3.8, 91.0, "C"),
  pdbLine("ATOM", 9, "CE1", "TYR", "A", 65, 10.5, 0.8, 3.8, 91.0, "C"),
  pdbLine("ATOM", 10, "CE2", "TYR", "A", 65, 10.0, 0.4, 3.8, 91.0, "C"),
  pdbLine("ATOM", 11, "CZ", "TYR", "A", 65, 10.0, 0.4, 3.8, 91.0, "C"),
  // LEU 88 hydrophobic packing at 3.70 Å
  pdbLine("ATOM", 12, "CA", "LEU", "A", 88, 14.5, -2.5, 0.0, 84.5, "C"),
  pdbLine("ATOM", 13, "CD1", "LEU", "A", 88, 13.7, 0.0, 0.0, 84.5, "C"),
  // Distant ALA 120 (should be ignored)
  pdbLine("ATOM", 14, "CA", "ALA", "A", 120, 40.0, 40.0, 40.0, 79.0, "C"),
  // Ca²⁺ ion at (0, 0, 0) + offset
  pdbLine("HETATM", 15, "CA", "CA", "B", 1, 4.7, 0.0, 0.0, 0.0, "CA"),
  // Fluorophore LIG around (10, 0, 0)
  pdbLine("HETATM", 16, "O1", "LIG", "C", 1, 10.0, 0.0, 0.0, 0.0, "O"),
  pdbLine("HETATM", 17, "C1", "LIG", "C", 1, 10.0, 0.4, 0.0, 0.0, "C"),
  pdbLine("HETATM", 18, "C2", "LIG", "C", 1, 10.2, 0.0, 0.0, 0.0, "C"),
].join("\n");

const SAMPLE_APO_PDB = [
  // ARG 42 moved away in Apo (3.45 Å instead of 2.80 Å → tightened in Holo by +0.65 Å)
  pdbLine("ATOM", 1, "CA", "ARG", "A", 42, 13.5, 5.2, 0.0, 85.0, "C"),
  pdbLine("ATOM", 2, "NH2", "ARG", "A", 42, 10.0, 3.45, 0.0, 85.0, "N"),
  // LEU 88 completely gone from pocket in Apo → gained_holo
  pdbLine("ATOM", 3, "CA", "LEU", "A", 88, 25.0, 0.0, 0.0, 80.0, "C"),
  pdbLine("ATOM", 4, "CD1", "LEU", "A", 88, 24.0, 0.0, 0.0, 80.0, "C"),
  // Fluorophore LIG
  pdbLine("HETATM", 5, "O1", "LIG", "C", 1, 10.0, 0.0, 0.0, 0.0, "O"),
  pdbLine("HETATM", 6, "C1", "LIG", "C", 1, 10.0, 0.4, 0.0, 0.0, "C"),
].join("\n");

describe("analyzePocketInteractions", () => {
  it("detects metal coordination, salt/hbond, pi-stacking, and hydrophobic contacts accurately", () => {
    const res = analyzePocketInteractions(SAMPLE_HOLO_PDB, "pdb");

    expect(res.metalLabel).toBe("Ca²⁺");
    expect(res.ligandLabel).toBe("LIG");
    expect(res.metalCoordCount).toBe(1);
    expect(res.meanMetalDistA).toBeCloseTo(2.35, 2);

    const types = new Set(res.contacts.map((c) => c.type));
    expect(types.has("metal")).toBe(true);
    expect(types.has("salt")).toBe(true);
    expect(types.has("hbond")).toBe(true);
    expect(types.has("pi")).toBe(true);
    expect(types.has("hydrophobic")).toBe(true);

    // Distant residue 120 must not appear
    expect(res.pocketResidues).not.toContain(120);
    // ASP20, ARG42, TYR65, LEU88 must appear
    expect(res.pocketResidues).toEqual(expect.arrayContaining([20, 42, 65, 88]));
    expect(res.byResidue.get(20)?.plddt).toBeCloseTo(92.4, 1);
  });

  it("computes Holo vs Apo contact tightening and gained contacts", () => {
    const holo = analyzePocketInteractions(SAMPLE_HOLO_PDB, "pdb");
    const apo = analyzePocketInteractions(SAMPLE_APO_PDB, "pdb");
    const diff = compareHoloApoPocket(holo, apo);

    const argHbond = diff.find((c) => c.seqId === 42 && c.type === "hbond");
    expect(argHbond?.switchStatus).toBe("tightened");
    expect(argHbond?.deltaDistA).toBeCloseTo(0.65, 2);

    const leuHydro = diff.find((c) => c.seqId === 88 && c.type === "hydrophobic");
    expect(leuHydro?.switchStatus).toBe("gained_holo");
  });

  it("detects Chai-1 mmCIF Ca2+ ions labeled as LIG3 / CA1_1", () => {
    const chaiCif = [
      "loop_",
      "_atom_site.group_PDB",
      "_atom_site.id",
      "_atom_site.type_symbol",
      "_atom_site.label_atom_id",
      "_atom_site.label_comp_id",
      "_atom_site.auth_seq_id",
      "_atom_site.auth_asym_id",
      "_atom_site.Cartn_x",
      "_atom_site.Cartn_y",
      "_atom_site.Cartn_z",
      "_atom_site.auth_comp_id",
      "_atom_site.B_iso_or_equiv",
      "ATOM 1 O OD1 ASP 20 A 0.000 0.000 0.000 ASP 94.2",
      "HETATM 2 Ca CA1_1 LIG3 1 C 2.400 0.000 0.000 LIG3 85.0",
    ].join("\n");

    const res = analyzePocketInteractions(chaiCif, "cif");
    expect(res.metalLabel).toBe("Ca²⁺");
    expect(res.metalCoordCount).toBe(1);
    expect(res.meanMetalDistA).toBeCloseTo(2.4, 2);
    expect(res.contacts[0]?.type).toBe("metal");
    expect(res.contacts[0]?.seqId).toBe(20);
  });
});
