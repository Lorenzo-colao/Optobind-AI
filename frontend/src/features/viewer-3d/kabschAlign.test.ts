import { describe, expect, it } from "vitest";
import { kabschAlignStructureText } from "./kabschAlign";

function makePdbLine(serial: number, resSeq: number, x: number, y: number, z: number): string {
  const s = String(serial).padStart(5, " ");
  const r = String(resSeq).padStart(4, " ");
  const fx = x.toFixed(3).padStart(8, " ");
  const fy = y.toFixed(3).padStart(8, " ");
  const fz = z.toFixed(3).padStart(8, " ");
  return `ATOM  ${s}  CA  ALA A${r}    ${fx}${fy}${fz}  1.00 90.00           C  `;
}

describe("kabschAlignStructureText", () => {
  it("aligns a rotated and translated 3D PDB back onto reference with near-zero Cα RMSD", () => {
    const pts: Array<[number, number, number]> = [
      [0, 0, 0],
      [3.8, 0.2, 0.1],
      [5.4, 3.2, 1.4],
      [2.1, 5.1, 3.6],
      [-1.5, 4.0, 6.2],
      [0.8, 1.2, 8.9],
    ];
    const refPdb = pts.map(([x, y, z], i) => makePdbLine(i + 1, i + 1, x, y, z)).join("\n") + "\nEND\n";

    // Apply arbitrary 3D proper rotation (90 deg Z + 45 deg X) + translation (+24, -17, +9)
    const c = Math.SQRT1_2;
    const s = Math.SQRT1_2;
    const movedPdb =
      pts
        .map(([x, y, z], i) => {
          const x1 = -y;
          const y1 = x;
          const z1 = z;
          const x2 = x1 + 24.3;
          const y2 = y1 * c - z1 * s - 17.6;
          const z2 = y1 * s + z1 * c + 9.2;
          return makePdbLine(i + 1, i + 1, x2, y2, z2);
        })
        .join("\n") + "\nEND\n";

    const { alignedText, caRmsd } = kabschAlignStructureText(movedPdb, "pdb", refPdb, "pdb");
    expect(caRmsd).not.toBeNull();
    expect(caRmsd!).toBeLessThan(0.01);
    expect(alignedText).toContain("ATOM      1  CA  ALA A   1");
  });
});
