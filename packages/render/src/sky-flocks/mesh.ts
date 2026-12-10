// Sculpted articulated soaring bird silhouette mesh for `SkyFlocksPass` (`?flags=sky-flocks`).
// Normalized local coordinates: +x forward (beak -> tail), +y right wingtip (-0.5..+0.5 = 1.0 m
// unit span scaled by `wingspanM`), +z up. Outward CW winding matching `FaunaPass`
// (`dot(cross(AB, AC), outward) > 0`, `frontFace: 'cw', cullMode: 'back'`).
import { SKY_BIRD_VERTEX_FLOATS } from './placement.ts';

export interface SkyBirdMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

interface Builder {
  readonly verts: number[];
  readonly inds: number[];
}

function pushTri(
  b: Builder,
  ax: number,
  ay: number,
  az: number,
  aw: number,
  bx: number,
  by: number,
  bz: number,
  bw: number,
  cx: number,
  cy: number,
  cz: number,
  cw: number,
  accent: number,
  outX: number,
  outY: number,
  outZ: number,
): void {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  // Matching FaunaPass (`frontFace: 'cw'`): outward normal aligns with cross(AB, AC).
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) return;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = b.verts.length / SKY_BIRD_VERTEX_FLOATS;
  const dot = nx * outX + ny * outY + nz * outZ;
  if (dot >= 0) {
    b.verts.push(
      ax,
      ay,
      az,
      aw,
      nx,
      ny,
      nz,
      accent,
      bx,
      by,
      bz,
      bw,
      nx,
      ny,
      nz,
      accent,
      cx,
      cy,
      cz,
      cw,
      nx,
      ny,
      nz,
      accent,
    );
    b.inds.push(base, base + 1, base + 2);
  } else {
    b.verts.push(
      ax,
      ay,
      az,
      aw,
      -nx,
      -ny,
      -nz,
      accent,
      cx,
      cy,
      cz,
      cw,
      -nx,
      -ny,
      -nz,
      accent,
      bx,
      by,
      bz,
      bw,
      -nx,
      -ny,
      -nz,
      accent,
    );
    b.inds.push(base, base + 1, base + 2);
  }
}

/**
 * Builds one compact articulated thermal glider silhouette (fuselage + 2-segment cambered
 * inner/outer swept wings with smooth `wingMask` [0..1] + forked tail fan; double-sided cambered
 * foil so soaring silhouettes read crisply from both above and below!).
 */
export function buildSkyBirdMesh(): SkyBirdMesh {
  const b: Builder = { verts: [], inds: [] };

  // 1. Sleek diamond-section aerodynamic fuselage (+x nose at +0.36, tail root at -0.26).
  const noseX = 0.36;
  const midX = 0.04;
  const tailX = -0.26;
  const bodyW = 0.055;
  const bodyH = 0.048;

  // Front upper & lower body facets.
  pushTri(b, noseX, 0, 0.005, 0, midX, 0, bodyH, 0, midX, bodyW, 0, 0, 0.15, 0.3, 0.6, 0.7);
  pushTri(b, noseX, 0, 0.005, 0, midX, -bodyW, 0, 0, midX, 0, bodyH, 0, 0.15, 0.3, -0.6, 0.7);
  pushTri(b, noseX, 0, 0.005, 0, midX, bodyW, 0, 0, midX, 0, -bodyH, 0, 0.0, 0.3, 0.6, -0.7);
  pushTri(b, noseX, 0, 0.005, 0, midX, 0, -bodyH, 0, midX, -bodyW, 0, 0, 0.0, 0.3, -0.6, -0.7);

  // Rear upper & lower body facets.
  pushTri(b, tailX, 0, 0.008, 0, midX, bodyW, 0, 0, midX, 0, bodyH, 0, 0.15, -0.3, 0.6, 0.7);
  pushTri(b, tailX, 0, 0.008, 0, midX, 0, bodyH, 0, midX, -bodyW, 0, 0, 0.15, -0.3, -0.6, 0.7);
  pushTri(b, tailX, 0, 0.008, 0, midX, 0, -bodyH, 0, midX, bodyW, 0, 0, 0.0, -0.3, 0.6, -0.7);
  pushTri(b, tailX, 0, 0.008, 0, midX, -bodyW, 0, 0, midX, 0, -bodyH, 0, 0.0, -0.3, -0.6, -0.7);

  // 2. Two-segment articulated swept wings (left & right, upper + lower airfoil skins so
  // wings are solid from both above in flight and looking up from ground level!).
  for (const side of [-1, 1] as const) {
    const rY = side * 0.04;
    const mY = side * 0.27;
    const tY = side * 0.5;

    // Leading & trailing chords with graceful gull sweep & dihedral camber.
    const rLeadX = 0.14;
    const rTrailX = -0.1;
    const mLeadX = 0.08;
    const mTrailX = -0.11;
    const tTipX = -0.12;

    const rZ = 0.015;
    const mZ = 0.032;
    const tZ = 0.022;
    const thick = 0.012;

    // Inner wing panel (wingMask 0.05 -> 0.52): upper skin + lower skin.
    pushTri(
      b,
      rLeadX,
      rY,
      rZ,
      0.05,
      mLeadX,
      mY,
      mZ,
      0.52,
      rTrailX,
      rY,
      rZ - thick,
      0.05,
      0.25,
      0,
      0,
      1,
    );
    pushTri(
      b,
      mLeadX,
      mY,
      mZ,
      0.52,
      mTrailX,
      mY,
      mZ - thick,
      0.52,
      rTrailX,
      rY,
      rZ - thick,
      0.05,
      0.25,
      0,
      0,
      1,
    );
    pushTri(
      b,
      rLeadX,
      rY,
      rZ - thick,
      0.05,
      rTrailX,
      rY,
      rZ - thick,
      0.05,
      mLeadX,
      mY,
      mZ - thick,
      0.52,
      0.05,
      0,
      0,
      -1,
    );
    pushTri(
      b,
      mLeadX,
      mY,
      mZ - thick,
      0.52,
      rTrailX,
      rY,
      rZ - thick,
      0.05,
      mTrailX,
      mY,
      mZ - thick,
      0.52,
      0.05,
      0,
      0,
      -1,
    );

    // Outer swept primary wingtip (wingMask 0.52 -> 1.0): dark primary accent tips, upper + lower.
    pushTri(
      b,
      mLeadX,
      mY,
      mZ,
      0.52,
      tTipX,
      tY,
      tZ,
      1.0,
      mTrailX,
      mY,
      mZ - thick,
      0.52,
      0.85,
      0,
      0,
      1,
    );
    pushTri(
      b,
      mLeadX,
      mY,
      mZ - thick,
      0.52,
      mTrailX,
      mY,
      mZ - thick,
      0.52,
      tTipX,
      tY,
      tZ - thick * 0.5,
      1.0,
      0.7,
      0,
      0,
      -1,
    );
  }

  // 3. Forked soaring tail fan (upper + lower skins).
  pushTri(b, -0.2, 0, 0.008, 0, -0.4, 0.11, 0.012, 0, -0.35, 0, 0.01, 0, 0.6, 0, 0, 1);
  pushTri(b, -0.2, 0, 0.008, 0, -0.35, 0, 0.01, 0, -0.4, -0.11, 0.012, 0, 0.6, 0, 0, 1);
  pushTri(b, -0.2, 0, 0.0, 0, -0.35, 0, 0.002, 0, -0.4, 0.11, 0.004, 0, 0.4, 0, 0, -1);
  pushTri(b, -0.2, 0, 0.0, 0, -0.4, -0.11, 0.004, 0, -0.35, 0, 0.002, 0, 0.4, 0, 0, -1);

  return {
    vertices: new Float32Array(b.verts),
    indices: new Uint32Array(b.inds),
  };
}
