/**
 * Pure TypeScript exact Kabsch rigid-body 3D superposition on Cα atoms.
 *
 * Used as an automatic, sub-millisecond client-side fallback whenever two
 * structures (e.g. Holo ↔ Apo, MD Holo ↔ Apo, or Compare #2..#4 vs #1) were
 * returned without server-side alignment (older server process or Mock/Demo mode).
 */

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];

interface ExtractedCA {
  byKey: Map<string, Vec3>;
  seq: Vec3[];
}

function extractCaAtoms(text: string, format: "pdb" | "cif"): ExtractedCA {
  const byKey = new Map<string, Vec3>();
  const seq: Vec3[] = [];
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
        if (seq.length > 0) break;
        inAtom = false;
        headers.length = 0;
        idx = {};
        continue;
      }
      if (inAtom && headers.length > 0 && (s.startsWith("ATOM") || s.startsWith("HETATM"))) {
        const parts = s.split(/\s+/);
        if (parts.length < headers.length) continue;
        const grpIdx = idx["_atom_site.group_PDB"] ?? 0;
        if (parts[grpIdx] !== "ATOM") continue;
        const atomIdx = idx["_atom_site.label_atom_id"] ?? idx["_atom_site.auth_atom_id"] ?? 0;
        if (parts[atomIdx] !== "CA") continue;
        const xi = idx["_atom_site.Cartn_x"];
        const yi = idx["_atom_site.Cartn_y"];
        const zi = idx["_atom_site.Cartn_z"];
        if (xi === undefined || yi === undefined || zi === undefined) continue;
        const x = Number.parseFloat(parts[xi]);
        const y = Number.parseFloat(parts[yi]);
        const z = Number.parseFloat(parts[zi]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const chIdx = idx["_atom_site.auth_asym_id"] ?? idx["_atom_site.label_asym_id"];
        const seqIdx = idx["_atom_site.auth_seq_id"] ?? idx["_atom_site.label_seq_id"];
        const ch = chIdx !== undefined ? parts[chIdx] : "A";
        const rseq = seqIdx !== undefined ? Number.parseInt(parts[seqIdx], 10) : seq.length + 1;
        const key = `${ch}:${Number.isFinite(rseq) ? rseq : seq.length + 1}`;
        if (!byKey.has(key)) {
          const pt: Vec3 = [x, y, z];
          byKey.set(key, pt);
          seq.push(pt);
        }
      }
    }
    return { byKey, seq };
  }

  for (const ln of lines) {
    if (!ln.startsWith("ATOM  ") || ln.length < 54) continue;
    if (ln.slice(12, 16).trim() !== "CA") continue;
    const ch = ln[21] || "A";
    const rseq = Number.parseInt(ln.slice(22, 26).trim(), 10);
    const x = Number.parseFloat(ln.slice(30, 38));
    const y = Number.parseFloat(ln.slice(38, 46));
    const z = Number.parseFloat(ln.slice(46, 54));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const key = `${ch}:${Number.isFinite(rseq) ? rseq : seq.length + 1}`;
    if (!byKey.has(key)) {
      const pt: Vec3 = [x, y, z];
      byKey.set(key, pt);
      seq.push(pt);
    }
  }
  return { byKey, seq };
}

function det3(m: Mat3): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}

function mul3(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
  return out;
}

function transpose3(m: Mat3): Mat3 {
  return [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ];
}

/**
 * Exact 3x3 symmetric eigendecomposition via Jacobi rotations.
 * Returns eigenvalues sorted descending and corresponding column eigenvectors.
 */
function symmetricEigen3(sym: Mat3): { values: Vec3; vectors: Mat3 } {
  const A: Mat3 = [
    [sym[0][0], sym[0][1], sym[0][2]],
    [sym[1][0], sym[1][1], sym[1][2]],
    [sym[2][0], sym[2][1], sym[2][2]],
  ];
  const V: Mat3 = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let iter = 0; iter < 50; iter++) {
    // Pick largest off-diagonal element
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > maxOff) {
      p = 0;
      q = 2;
      maxOff = Math.abs(A[0][2]);
    }
    if (Math.abs(A[1][2]) > maxOff) {
      p = 1;
      q = 2;
      maxOff = Math.abs(A[1][2]);
    }
    if (maxOff < 1e-13) break;

    const app = A[p][p];
    const aqq = A[q][q];
    const apq = A[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;

    A[p][p] = app - t * apq;
    A[q][q] = aqq + t * apq;
    A[p][q] = 0;
    A[q][p] = 0;
    const r = 3 - p - q;
    const arp = A[r][p];
    const arq = A[r][q];
    A[r][p] = c * arp - s * arq;
    A[p][r] = A[r][p];
    A[r][q] = s * arp + c * arq;
    A[q][r] = A[r][q];

    for (let i = 0; i < 3; i++) {
      const vip = V[i][p];
      const viq = V[i][q];
      V[i][p] = c * vip - s * viq;
      V[i][q] = s * vip + c * viq;
    }
  }

  const order = [0, 1, 2].sort((i, j) => A[j][j] - A[i][i]);
  const values: Vec3 = [A[order[0]][order[0]], A[order[1]][order[1]], A[order[2]][order[2]]];
  const vectors: Mat3 = [
    [V[0][order[0]], V[0][order[1]], V[0][order[2]]],
    [V[1][order[0]], V[1][order[1]], V[1][order[2]]],
    [V[2][order[0]], V[2][order[1]], V[2][order[2]]],
  ];
  return { values, vectors };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]);
  if (n < 1e-12) return [1, 0, 0];
  return [v[0] / n, v[1] / n, v[2] / n];
}

/**
 * Computes optimal proper rotation matrix R (det(R) = +1) such that
 * (p - c_p) * R + c_q ≈ q (row-vector convention matching NumPy P0 @ R + c_q).
 */
function computeKabschRotation(P: Vec3[], Q: Vec3[]): { R: Mat3; cp: Vec3; cq: Vec3; rmsd: number } {
  const n = P.length;
  const cp: Vec3 = [0, 0, 0];
  const cq: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    cp[0] += P[i][0];
    cp[1] += P[i][1];
    cp[2] += P[i][2];
    cq[0] += Q[i][0];
    cq[1] += Q[i][1];
    cq[2] += Q[i][2];
  }
  cp[0] /= n;
  cp[1] /= n;
  cp[2] /= n;
  cq[0] /= n;
  cq[1] /= n;
  cq[2] /= n;

  // Covariance H = P0^T Q0 (3x3)
  const H: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let k = 0; k < n; k++) {
    const px = P[k][0] - cp[0];
    const py = P[k][1] - cp[1];
    const pz = P[k][2] - cp[2];
    const qx = Q[k][0] - cq[0];
    const qy = Q[k][1] - cq[1];
    const qz = Q[k][2] - cq[2];
    H[0][0] += px * qx;
    H[0][1] += px * qy;
    H[0][2] += px * qz;
    H[1][0] += py * qx;
    H[1][1] += py * qy;
    H[1][2] += py * qz;
    H[2][0] += pz * qx;
    H[2][1] += pz * qy;
    H[2][2] += pz * qz;
  }

  // SVD of H = U * S * V^T via eigendecomposition of H^T H = V * S^2 * V^T
  const Ht = transpose3(H);
  const HtH = mul3(Ht, H);
  const { values: s2, vectors: V } = symmetricEigen3(HtH);

  // Ensure V is right-handed (det = +1)
  if (det3(V) < 0) {
    V[0][2] = -V[0][2];
    V[1][2] = -V[1][2];
    V[2][2] = -V[2][2];
  }

  // U columns: u_i = H v_i / sigma_i
  const uCols: Vec3[] = [];
  for (let col = 0; col < 2; col++) {
    const sigma = Math.sqrt(Math.max(0, s2[col]));
    const hv: Vec3 = [
      H[0][0] * V[0][col] + H[0][1] * V[1][col] + H[0][2] * V[2][col],
      H[1][0] * V[0][col] + H[1][1] * V[1][col] + H[1][2] * V[2][col],
      H[2][0] * V[0][col] + H[2][1] * V[1][col] + H[2][2] * V[2][col],
    ];
    if (sigma > 1e-9) {
      uCols.push(normalize(hv));
    } else {
      uCols.push(col === 0 ? [1, 0, 0] : [0, 1, 0]);
    }
  }
  // Orthogonalize u1 against u0 just in case
  const dot01 = uCols[0][0] * uCols[1][0] + uCols[0][1] * uCols[1][1] + uCols[0][2] * uCols[1][2];
  uCols[1] = normalize([
    uCols[1][0] - dot01 * uCols[0][0],
    uCols[1][1] - dot01 * uCols[0][1],
    uCols[1][2] - dot01 * uCols[0][2],
  ]);

  // 3rd column via cross product guarantees det(U) = +1 so R = U * V^T has det(R) = +1 (no reflection!)
  const u2 = normalize(cross(uCols[0], uCols[1]));
  const U: Mat3 = [
    [uCols[0][0], uCols[1][0], u2[0]],
    [uCols[0][1], uCols[1][1], u2[1]],
    [uCols[0][2], uCols[1][2], u2[2]],
  ];

  // If raw H has negative determinant, flip sign of smallest singular mode (u2) only if needed
  // Note: because det(U) = +1 and det(V) = +1, R = U * V^T ALREADY maximizes trace(R^T H) over SO(3)
  // with det(R) = +1 whenever H*v2 aligns with +u2 (or flips sign automatically when det(H) < 0)!
  const R = mul3(U, transpose3(V));

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const dx = P[i][0] - cp[0];
    const dy = P[i][1] - cp[1];
    const dz = P[i][2] - cp[2];
    const rx = dx * R[0][0] + dy * R[1][0] + dz * R[2][0] + cq[0];
    const ry = dx * R[0][1] + dy * R[1][1] + dz * R[2][1] + cq[1];
    const rz = dx * R[0][2] + dy * R[1][2] + dz * R[2][2] + cq[2];
    const ex = rx - Q[i][0];
    const ey = ry - Q[i][1];
    const ez = rz - Q[i][2];
    sumSq += ex * ex + ey * ey + ez * ez;
  }
  const rmsd = Math.sqrt(sumSq / n);
  return { R, cp, cq, rmsd };
}

function fmtPdbCoord(v: number): string {
  return v.toFixed(3).padStart(8, " ");
}

/**
 * Superposes all ATOM and HETATM coordinates of `mobileText` onto `refText`
 * by exact Kabsch Cα alignment.
 */
export function kabschAlignStructureText(
  mobileText: string,
  mobileFmt: "pdb" | "cif",
  refText: string,
  refFmt: "pdb" | "cif",
): { alignedText: string; caRmsd: number | null } {
  const mob = extractCaAtoms(mobileText, mobileFmt);
  const ref = extractCaAtoms(refText, refFmt);

  const commonKeys: string[] = [];
  for (const k of mob.byKey.keys()) {
    if (ref.byKey.has(k)) commonKeys.push(k);
  }
  commonKeys.sort();

  let P: Vec3[];
  let Q: Vec3[];
  if (commonKeys.length >= 3) {
    P = commonKeys.map((k) => mob.byKey.get(k)!);
    Q = commonKeys.map((k) => ref.byKey.get(k)!);
  } else {
    const n = Math.min(mob.seq.length, ref.seq.length);
    if (n < 3) return { alignedText: mobileText, caRmsd: null };
    P = mob.seq.slice(0, n);
    Q = ref.seq.slice(0, n);
  }

  const { R, cp, cq, rmsd } = computeKabschRotation(P, Q);
  const transform = (x: number, y: number, z: number): Vec3 => {
    const dx = x - cp[0];
    const dy = y - cp[1];
    const dz = z - cp[2];
    return [
      dx * R[0][0] + dy * R[1][0] + dz * R[2][0] + cq[0],
      dx * R[0][1] + dy * R[1][1] + dz * R[2][1] + cq[1],
      dx * R[0][2] + dy * R[1][2] + dz * R[2][2] + cq[2],
    ];
  };

  const lines = mobileText.split(/\r?\n/);
  const out: string[] = [];

  if (mobileFmt === "cif") {
    const headers: string[] = [];
    let inAtom = false;
    let idx: Record<string, number> = {};
    for (const ln of lines) {
      const s = ln.trim();
      if (s.startsWith("_atom_site.")) {
        inAtom = true;
        headers.push(s);
        idx[s] = headers.length - 1;
        out.push(ln);
        continue;
      }
      if (inAtom && (!s || s.startsWith("#") || s.startsWith("loop_"))) {
        inAtom = false;
        headers.length = 0;
        idx = {};
        out.push(ln);
        continue;
      }
      if (inAtom && headers.length > 0 && (s.startsWith("ATOM") || s.startsWith("HETATM"))) {
        const parts = s.split(/\s+/);
        const xi = idx["_atom_site.Cartn_x"];
        const yi = idx["_atom_site.Cartn_y"];
        const zi = idx["_atom_site.Cartn_z"];
        if (xi !== undefined && yi !== undefined && zi !== undefined && parts.length >= headers.length) {
          const x = Number.parseFloat(parts[xi]);
          const y = Number.parseFloat(parts[yi]);
          const z = Number.parseFloat(parts[zi]);
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            const [nx, ny, nz] = transform(x, y, z);
            parts[xi] = nx.toFixed(3);
            parts[yi] = ny.toFixed(3);
            parts[zi] = nz.toFixed(3);
            out.push(parts.join(" "));
            continue;
          }
        }
      }
      out.push(ln);
    }
    return { alignedText: out.join("\n"), caRmsd: Math.round(rmsd * 1000) / 1000 };
  }

  for (const ln of lines) {
    if ((ln.startsWith("ATOM  ") || ln.startsWith("HETATM")) && ln.length >= 54) {
      const x = Number.parseFloat(ln.slice(30, 38));
      const y = Number.parseFloat(ln.slice(38, 46));
      const z = Number.parseFloat(ln.slice(46, 54));
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        const [nx, ny, nz] = transform(x, y, z);
        out.push(`${ln.slice(0, 30)}${fmtPdbCoord(nx)}${fmtPdbCoord(ny)}${fmtPdbCoord(nz)}${ln.slice(54)}`);
        continue;
      }
    }
    out.push(ln);
  }
  return { alignedText: out.join("\n"), caRmsd: Math.round(rmsd * 1000) / 1000 };
}
