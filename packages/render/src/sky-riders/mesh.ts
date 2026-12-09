// Procedural Niven-inspired cat-folk sky-rider perched on a swept-wing luminescent ring-flycycle
// with trailing plasma slipstream chevrons (`?flags=sky-riders`).
// Local coordinates (+x forward nose -> tail, +y right wingtip, +z up), scaled uniformly by
// `scaleM` per craft. Outward CW winding matching `SkyFlocksPass` / `FaunaPass`
// (`dot(cross(AB, AC), outward) > 0`, `frontFace: 'cw', cullMode: 'back'`).
// Zero `Math.random()`, deterministic geometry, compact VRAM footprint (< 48 KB total).
import { SKY_RIDER_VERTEX_FLOATS } from './placement.ts';

export interface SkyRiderMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

interface Builder {
  readonly verts: number[];
  readonly inds: number[];
}

// `partMask` encodes smooth procedural zone for vertex animation & shader material routing:
// - 0.00       : rigid metallic flycycle hull / swept wings / cowling
// - 0.22       : crouched cat-folk rider torso, feline muzzle & pointed upright cat ears
// - 0.40..0.75 : twin billowing cloak streamers (flex = (partMask - 0.40) / 0.35)
// - 0.85..1.00 : luminescent wingtip energy vanes & trailing plasma slipstream chevrons
// `matBand` encodes shading material:
// - 0.00..0.22 : metallic flycycle hull (0.00 bright hull, 0.22 dark structural trim)
// - 0.40       : warm feline ochre-bronze fur (rider head/ears/torso)
// - 0.58       : patrol livery flowing cloak fabric
// - 0.85..1.00 : self-lit luminescent plasma drive veins & wake chevrons

function pushTri(
  b: Builder,
  ax: number,
  ay: number,
  az: number,
  aPart: number,
  bx: number,
  by: number,
  bz: number,
  bPart: number,
  cx: number,
  cy: number,
  cz: number,
  cPart: number,
  matBand: number,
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
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) return;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = b.verts.length / SKY_RIDER_VERTEX_FLOATS;
  const d = nx * outX + ny * outY + nz * outZ;
  if (d >= 0) {
    b.verts.push(
      ax,
      ay,
      az,
      aPart,
      nx,
      ny,
      nz,
      matBand,
      bx,
      by,
      bz,
      bPart,
      nx,
      ny,
      nz,
      matBand,
      cx,
      cy,
      cz,
      cPart,
      nx,
      ny,
      nz,
      matBand,
    );
    b.inds.push(base, base + 1, base + 2);
  } else {
    b.verts.push(
      ax,
      ay,
      az,
      aPart,
      -nx,
      -ny,
      -nz,
      matBand,
      cx,
      cy,
      cz,
      cPart,
      -nx,
      -ny,
      -nz,
      matBand,
      bx,
      by,
      bz,
      bPart,
      -nx,
      -ny,
      -nz,
      matBand,
    );
    b.inds.push(base, base + 1, base + 2);
  }
}

function pushDoubleSidedQuad(
  b: Builder,
  ax: number,
  ay: number,
  az: number,
  aPart: number,
  bx: number,
  by: number,
  bz: number,
  bPart: number,
  cx: number,
  cy: number,
  cz: number,
  cPart: number,
  dx: number,
  dy: number,
  dz: number,
  dPart: number,
  matBand: number,
  upX: number,
  upY: number,
  upZ: number,
  thick = 0.008,
): void {
  const ox = upX * thick;
  const oy = upY * thick;
  const oz = upZ * thick;
  // Upper skin
  pushTri(
    b,
    ax + ox,
    ay + oy,
    az + oz,
    aPart,
    bx + ox,
    by + oy,
    bz + oz,
    bPart,
    cx + ox,
    cy + oy,
    cz + oz,
    cPart,
    matBand,
    upX,
    upY,
    upZ,
  );
  pushTri(
    b,
    ax + ox,
    ay + oy,
    az + oz,
    aPart,
    cx + ox,
    cy + oy,
    cz + oz,
    cPart,
    dx + ox,
    dy + oy,
    dz + oz,
    dPart,
    matBand,
    upX,
    upY,
    upZ,
  );
  // Lower skin (readable looking up from ground level)
  pushTri(
    b,
    ax - ox,
    ay - oy,
    az - oz,
    aPart,
    cx - ox,
    cy - oy,
    cz - oz,
    cPart,
    bx - ox,
    by - oy,
    bz - oz,
    bPart,
    matBand,
    -upX,
    -upY,
    -upZ,
  );
  pushTri(
    b,
    ax - ox,
    ay - oy,
    az - oz,
    aPart,
    dx - ox,
    dy - oy,
    dz - oz,
    dPart,
    cx - ox,
    cy - oy,
    cz - oz,
    cPart,
    matBand,
    -upX,
    -upY,
    -upZ,
  );
}

function pushPyramid(
  b: Builder,
  tipX: number,
  tipY: number,
  tipZ: number,
  baseX: number,
  baseY: number,
  baseZ: number,
  rx: number,
  ry: number,
  partMask: number,
  matBand: number,
): void {
  const p0x = baseX + rx;
  const p0y = baseY;
  const p1x = baseX;
  const p1y = baseY + ry;
  const p2x = baseX - rx;
  const p2y = baseY;
  const p3x = baseX;
  const p3y = baseY - ry;
  const sZ = tipZ >= baseZ ? 1 : -1;
  pushTri(
    b,
    tipX,
    tipY,
    tipZ,
    partMask,
    p0x,
    p0y,
    baseZ,
    partMask,
    p1x,
    p1y,
    baseZ,
    partMask,
    matBand,
    0.7,
    0.7,
    0.3 * sZ,
  );
  pushTri(
    b,
    tipX,
    tipY,
    tipZ,
    partMask,
    p1x,
    p1y,
    baseZ,
    partMask,
    p2x,
    p2y,
    baseZ,
    partMask,
    matBand,
    -0.7,
    0.7,
    0.3 * sZ,
  );
  pushTri(
    b,
    tipX,
    tipY,
    tipZ,
    partMask,
    p2x,
    p2y,
    baseZ,
    partMask,
    p3x,
    p3y,
    baseZ,
    partMask,
    matBand,
    -0.7,
    -0.7,
    0.3 * sZ,
  );
  pushTri(
    b,
    tipX,
    tipY,
    tipZ,
    partMask,
    p3x,
    p3y,
    baseZ,
    partMask,
    p0x,
    p0y,
    baseZ,
    partMask,
    matBand,
    0.7,
    -0.7,
    0.3 * sZ,
  );
}

/**
 * Builds one procedural Niven Ringworld Cat-Folk Sky-Rider on a swept-wing luminescent
 * ring-flycycle with twin pointed feline ears, flowing cloak ribbons, luminous wingtip
 * energy vanes, and 3 trailing plasma slipstream chevrons.
 */
export function buildSkyRiderMesh(): SkyRiderMesh {
  const b: Builder = { verts: [], inds: [] };

  // 1. Sleek needle-nosed ring-flycycle chassis (+0.56 prow -> -0.40 tail, ventral keel).
  const noseX = 0.56;
  const cowlX = 0.16;
  const tailX = -0.4;
  const hullW = 0.1;
  const hullTopZ = 0.11;
  const hullBotZ = -0.075;

  // Front prow pyramid (4 facets)
  pushTri(b, noseX, 0, 0.02, 0, cowlX, 0, hullTopZ, 0, cowlX, hullW, 0.02, 0, 0.04, 0.3, 0.65, 0.7);
  pushTri(
    b,
    noseX,
    0,
    0.02,
    0,
    cowlX,
    -hullW,
    0.02,
    0,
    cowlX,
    0,
    hullTopZ,
    0,
    0.04,
    0.3,
    -0.65,
    0.7,
  );
  pushTri(
    b,
    noseX,
    0,
    0.02,
    0,
    cowlX,
    hullW,
    0.02,
    0,
    cowlX,
    0,
    hullBotZ,
    0,
    0.18,
    0.3,
    0.65,
    -0.7,
  );
  pushTri(
    b,
    noseX,
    0,
    0.02,
    0,
    cowlX,
    0,
    hullBotZ,
    0,
    cowlX,
    -hullW,
    0.02,
    0,
    0.18,
    0.3,
    -0.65,
    -0.7,
  );

  // Rear fuselage taper (4 facets)
  pushTri(
    b,
    tailX,
    0,
    0.03,
    0,
    cowlX,
    hullW,
    0.02,
    0,
    cowlX,
    0,
    hullTopZ,
    0,
    0.06,
    -0.25,
    0.65,
    0.7,
  );
  pushTri(
    b,
    tailX,
    0,
    0.03,
    0,
    cowlX,
    0,
    hullTopZ,
    0,
    cowlX,
    -hullW,
    0.02,
    0,
    0.06,
    -0.25,
    -0.65,
    0.7,
  );
  pushTri(
    b,
    tailX,
    0,
    0.03,
    0,
    cowlX,
    0,
    hullBotZ,
    0,
    cowlX,
    hullW,
    0.02,
    0,
    0.2,
    -0.25,
    0.65,
    -0.7,
  );
  pushTri(
    b,
    tailX,
    0,
    0.03,
    0,
    cowlX,
    -hullW,
    0.02,
    0,
    cowlX,
    0,
    hullBotZ,
    0,
    0.2,
    -0.25,
    -0.65,
    -0.7,
  );

  // Glowing rear thruster exhaust ring diamond at tailX (-0.40)
  pushTri(
    b,
    tailX - 0.05,
    0,
    0.03,
    0.9,
    tailX + 0.02,
    0.05,
    0.03,
    0.9,
    tailX + 0.02,
    0,
    0.075,
    0.9,
    0.96,
    -0.7,
    0.5,
    0.5,
  );
  pushTri(
    b,
    tailX - 0.05,
    0,
    0.03,
    0.9,
    tailX + 0.02,
    0,
    0.075,
    0.9,
    tailX + 0.02,
    -0.05,
    0.03,
    0.9,
    0.96,
    -0.7,
    -0.5,
    0.5,
  );
  pushTri(
    b,
    tailX - 0.05,
    0,
    0.03,
    0.9,
    tailX + 0.02,
    0,
    -0.015,
    0.9,
    tailX + 0.02,
    0.05,
    0.03,
    0.9,
    0.96,
    -0.7,
    0.5,
    -0.5,
  );
  pushTri(
    b,
    tailX - 0.05,
    0,
    0.03,
    0.9,
    tailX + 0.02,
    -0.05,
    0.03,
    0.9,
    tailX + 0.02,
    0,
    -0.015,
    0.9,
    0.96,
    -0.7,
    -0.5,
    -0.5,
  );

  // 2. Swept-wing luminescent ring-flycycle airfoils (left & right, inner metallic + outer energy vane).
  for (const side of [-1, 1] as const) {
    // Inner structural swept wing panel (metallic hull)
    pushDoubleSidedQuad(
      b,
      0.2,
      side * 0.08,
      0.03,
      0.0,
      0.04,
      side * 0.34,
      0.06,
      0.0,
      -0.16,
      side * 0.34,
      0.055,
      0.0,
      -0.18,
      side * 0.08,
      0.025,
      0.0,
      0.08,
      0,
      0,
      1,
      0.011,
    );

    // Outer swept-back luminous plasma energy wingtip blade
    pushDoubleSidedQuad(
      b,
      0.04,
      side * 0.33,
      0.06,
      0.88,
      -0.14,
      side * 0.52,
      0.11,
      0.94,
      -0.28,
      side * 0.49,
      0.1,
      0.94,
      -0.16,
      side * 0.33,
      0.055,
      0.88,
      0.92,
      0,
      -side * 0.18,
      0.98,
      0.008,
    );

    // Forward-swept lower canard stabilizer fin
    pushDoubleSidedQuad(
      b,
      0.42,
      side * 0.04,
      0.01,
      0.0,
      0.28,
      side * 0.19,
      -0.02,
      0.0,
      0.18,
      side * 0.17,
      -0.02,
      0.0,
      0.26,
      side * 0.06,
      0.005,
      0.0,
      0.2,
      0,
      0,
      1,
      0.007,
    );
  }

  // 3. Crouched Cat-Folk Sky-Rider perched on the dorsal saddle (+0.02..+0.26 x, +0.10..+0.44 z).
  // Forward-leaning torso prism (warm feline ochre-bronze fur, matBand 0.40)
  const hipX = -0.04;
  const shoulderX = 0.12;
  const torsoBotZ = 0.11;
  const torsoTopZ = 0.27;
  const torsoW = 0.068;

  pushTri(
    b,
    shoulderX,
    0,
    torsoTopZ,
    0.22,
    hipX,
    0,
    torsoBotZ + 0.04,
    0.22,
    hipX,
    torsoW,
    torsoBotZ,
    0.22,
    0.4,
    -0.2,
    0.7,
    0.65,
  );
  pushTri(
    b,
    shoulderX,
    0,
    torsoTopZ,
    0.22,
    hipX,
    -torsoW,
    torsoBotZ,
    0.22,
    hipX,
    0,
    torsoBotZ + 0.04,
    0.22,
    0.4,
    -0.2,
    -0.7,
    0.65,
  );
  pushTri(
    b,
    shoulderX,
    torsoW * 0.85,
    torsoTopZ - 0.04,
    0.22,
    hipX,
    torsoW,
    torsoBotZ,
    0.22,
    shoulderX + 0.05,
    0,
    torsoBotZ + 0.02,
    0.22,
    0.4,
    0.4,
    0.85,
    0.1,
  );
  pushTri(
    b,
    shoulderX,
    -torsoW * 0.85,
    torsoTopZ - 0.04,
    0.22,
    shoulderX + 0.05,
    0,
    torsoBotZ + 0.02,
    0.22,
    hipX,
    -torsoW,
    torsoBotZ,
    0.22,
    0.4,
    0.4,
    -0.85,
    0.1,
  );
  pushTri(
    b,
    shoulderX,
    0,
    torsoTopZ,
    0.22,
    shoulderX,
    torsoW * 0.85,
    torsoTopZ - 0.04,
    0.22,
    shoulderX + 0.05,
    0,
    torsoBotZ + 0.02,
    0.22,
    0.4,
    0.8,
    0.4,
    0.3,
  );
  pushTri(
    b,
    shoulderX,
    0,
    torsoTopZ,
    0.22,
    shoulderX + 0.05,
    0,
    torsoBotZ + 0.02,
    0.22,
    shoulderX,
    -torsoW * 0.85,
    torsoTopZ - 0.04,
    0.22,
    0.4,
    0.8,
    -0.4,
    0.3,
  );

  // Sculpted feline head + sleek forward muzzle prow
  const headX = 0.17;
  const headZ = 0.33;
  const muzzleX = 0.26;
  const headW = 0.052;
  pushTri(
    b,
    muzzleX,
    0,
    headZ - 0.01,
    0.22,
    headX,
    0,
    headZ + 0.048,
    0.22,
    headX,
    headW,
    headZ,
    0.22,
    0.4,
    0.5,
    0.65,
    0.55,
  );
  pushTri(
    b,
    muzzleX,
    0,
    headZ - 0.01,
    0.22,
    headX,
    -headW,
    headZ,
    0.22,
    headX,
    0,
    headZ + 0.048,
    0.22,
    0.4,
    0.5,
    -0.65,
    0.55,
  );
  pushTri(
    b,
    muzzleX,
    0,
    headZ - 0.01,
    0.22,
    headX,
    headW,
    headZ,
    0.22,
    headX,
    0,
    headZ - 0.042,
    0.22,
    0.4,
    0.5,
    0.65,
    -0.55,
  );
  pushTri(
    b,
    muzzleX,
    0,
    headZ - 0.01,
    0.22,
    headX,
    0,
    headZ - 0.042,
    0.22,
    headX,
    -headW,
    headZ,
    0.22,
    0.4,
    0.5,
    -0.65,
    -0.55,
  );
  pushTri(
    b,
    headX - 0.06,
    0,
    headZ + 0.01,
    0.22,
    headX,
    headW,
    headZ,
    0.22,
    headX,
    0,
    headZ + 0.048,
    0.22,
    0.4,
    -0.6,
    0.55,
    0.55,
  );
  pushTri(
    b,
    headX - 0.06,
    0,
    headZ + 0.01,
    0.22,
    headX,
    0,
    headZ + 0.048,
    0.22,
    headX,
    -headW,
    headZ,
    0.22,
    0.4,
    -0.6,
    -0.55,
    0.55,
  );
  pushTri(
    b,
    headX - 0.06,
    0,
    headZ + 0.01,
    0.22,
    headX,
    0,
    headZ - 0.042,
    0.22,
    headX,
    headW,
    headZ,
    0.22,
    0.4,
    -0.6,
    0.55,
    -0.55,
  );
  pushTri(
    b,
    headX - 0.06,
    0,
    headZ + 0.01,
    0.22,
    headX,
    -headW,
    headZ,
    0.22,
    headX,
    0,
    headZ - 0.042,
    0.22,
    0.4,
    -0.6,
    -0.55,
    -0.55,
  );

  // Twin pointed upright feline cat ears (unmistakable cat-folk silhouette!)
  for (const side of [-1, 1] as const) {
    pushPyramid(
      b,
      headX - 0.015,
      side * 0.046,
      headZ + 0.115,
      headX - 0.005,
      side * 0.032,
      headZ + 0.034,
      0.022,
      0.018,
      0.22,
      0.4,
    );
  }

  // 4. Flowing rider cloak ribbons streaming backward in the slipstream (partMask 0.40 -> 0.75).
  for (const side of [-1, 1] as const) {
    // Upper cloak mantle segment (0.40 -> 0.58)
    pushDoubleSidedQuad(
      b,
      0.1,
      side * 0.02,
      0.27,
      0.4,
      0.08,
      side * 0.072,
      0.245,
      0.42,
      -0.16,
      side * 0.095,
      0.225,
      0.58,
      -0.16,
      side * 0.018,
      0.24,
      0.58,
      0.58,
      0,
      side * 0.2,
      0.98,
      0.006,
    );
    // Trailing fluttering cloak tail segment (0.58 -> 0.75)
    pushDoubleSidedQuad(
      b,
      -0.16,
      side * 0.018,
      0.24,
      0.58,
      -0.16,
      side * 0.095,
      0.225,
      0.58,
      -0.44,
      side * 0.07,
      0.21,
      0.75,
      -0.44,
      side * 0.012,
      0.22,
      0.75,
      0.58,
      0,
      side * 0.15,
      0.98,
      0.005,
    );
  }

  // 5. Three nested trailing luminescent plasma slipstream chevrons behind the flycycle!
  const chevronXs = [-0.54, -0.86, -1.2];
  const chevronHalfSpans = [0.22, 0.3, 0.38];
  const chevronChord = 0.068;
  for (let c = 0; c < chevronXs.length; c++) {
    const cx0 = chevronXs[c] as number;
    const span = chevronHalfSpans[c] as number;
    const partVal = 0.86 + c * 0.06; // 0.86, 0.92, 0.98
    const sweepBack = span * 0.65;
    for (const side of [-1, 1] as const) {
      pushDoubleSidedQuad(
        b,
        cx0,
        0,
        0.04,
        partVal,
        cx0 - sweepBack,
        side * span,
        0.06,
        partVal,
        cx0 - sweepBack - chevronChord,
        side * span,
        0.058,
        partVal,
        cx0 - chevronChord,
        0,
        0.038,
        partVal,
        0.96,
        0,
        0,
        1,
        0.006,
      );
    }
  }

  return {
    vertices: new Float32Array(b.verts),
    indices: new Uint32Array(b.inds),
  };
}
