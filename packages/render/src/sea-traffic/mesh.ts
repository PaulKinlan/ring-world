// Sculpted coastal sailing vessel + triangular sail + trailing V-shaped Kelvin foam wake mesh
// for `SeaTrafficPass` (`?flags=sea-traffic`, order 286).
// Local Z-up metres: +x bow (forward), +y starboard, +z up from water datum (z = 0).
// Outward CW winding matching `FaunaPass` (`dot(cross(AB, AC), outward) > 0`).
import { SEA_VESSEL_VERTEX_FLOATS } from './placement.ts';

export interface SeaVesselMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

interface Builder {
  readonly verts: number[];
  readonly inds: number[];
}

// Material codes packed in vertex location(0).w:
//   0.00 = painted timber/composite hull & deck
//   0.45 = crisp billowed triangular sail canvas
//   0.72 = V-shaped Kelvin foam wake ribbons (auxMask = wake longitudinal u in [0..1])
//   0.95 = warm mast-head dusk/night navigation lantern
function pushTri(
  b: Builder,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  matCode: number,
  auxA: number,
  auxB: number,
  auxC: number,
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

  const base = b.verts.length / SEA_VESSEL_VERTEX_FLOATS;
  const dot = nx * outX + ny * outY + nz * outZ;
  if (dot >= 0) {
    b.verts.push(
      ax,
      ay,
      az,
      matCode,
      nx,
      ny,
      nz,
      auxA,
      bx,
      by,
      bz,
      matCode,
      nx,
      ny,
      nz,
      auxB,
      cx,
      cy,
      cz,
      matCode,
      nx,
      ny,
      nz,
      auxC,
    );
    b.inds.push(base, base + 1, base + 2);
  } else {
    b.verts.push(
      ax,
      ay,
      az,
      matCode,
      -nx,
      -ny,
      -nz,
      auxA,
      cx,
      cy,
      cz,
      matCode,
      -nx,
      -ny,
      -nz,
      auxC,
      bx,
      by,
      bz,
      matCode,
      -nx,
      -ny,
      -nz,
      auxB,
    );
    b.inds.push(base, base + 1, base + 2);
  }
}

function pushQuad(
  b: Builder,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  dx: number,
  dy: number,
  dz: number,
  matCode: number,
  auxA: number,
  auxB: number,
  auxC: number,
  auxD: number,
  outX: number,
  outY: number,
  outZ: number,
): void {
  pushTri(b, ax, ay, az, bx, by, bz, cx, cy, cz, matCode, auxA, auxB, auxC, outX, outY, outZ);
  pushTri(b, ax, ay, az, cx, cy, cz, dx, dy, dz, matCode, auxA, auxC, auxD, outX, outY, outZ);
}

/**
 * Builds one compact sculpted coastal sailing craft (~14 m LOA, 12.5 m mast) + billowing
 * triangular main/jib sails + warm mast-head dusk lantern + 28 m trailing V-shaped Kelvin wake.
 */
export function buildSeaVesselMesh(): SeaVesselMesh {
  const b: Builder = { verts: [], inds: [] };

  // 1. Sleek coastal sailing hull (bow at +7.2 m, stern at -6.6 m, beam 3.6 m, deck z = 1.35 m).
  const bowX = 7.2;
  const midFwdX = 2.4;
  const midAftX = -3.4;
  const sternX = -6.6;
  const halfBeam = 1.85;
  const sternHalf = 1.15;
  const deckZ = 1.35;
  const bowZ = 1.75;
  const keelZ = -0.35;

  // Starboard & port hull sheer sides + bow/stern facets.
  for (const s of [-1, 1] as const) {
    // Bow wedge side
    pushTri(
      b,
      bowX,
      0,
      bowZ,
      midFwdX,
      s * halfBeam,
      deckZ,
      midFwdX,
      s * halfBeam * 0.72,
      keelZ,
      0.0,
      0,
      0,
      0,
      0.5,
      s * 0.85,
      0.1,
    );
    pushTri(
      b,
      bowX,
      0,
      bowZ,
      midFwdX,
      s * halfBeam * 0.72,
      keelZ,
      bowX - 0.9,
      0,
      keelZ,
      0.0,
      0,
      0,
      0,
      0.5,
      s * 0.85,
      -0.2,
    );
    // Midship hull side
    pushQuad(
      b,
      midFwdX,
      s * halfBeam,
      deckZ,
      midAftX,
      s * halfBeam,
      deckZ,
      midAftX,
      s * halfBeam * 0.75,
      keelZ,
      midFwdX,
      s * halfBeam * 0.72,
      keelZ,
      0.0,
      0,
      0,
      0,
      0,
      0,
      s,
      0.1,
    );
    // Stern quarter side
    pushQuad(
      b,
      midAftX,
      s * halfBeam,
      deckZ,
      sternX,
      s * sternHalf,
      deckZ + 0.12,
      sternX,
      s * sternHalf * 0.72,
      keelZ,
      midAftX,
      s * halfBeam * 0.75,
      keelZ,
      0.0,
      0,
      0,
      0,
      0,
      -0.35,
      s * 0.9,
      0.1,
    );
  }
  // Transom stern
  pushQuad(
    b,
    sternX,
    -sternHalf,
    deckZ + 0.12,
    sternX,
    sternHalf,
    deckZ + 0.12,
    sternX,
    sternHalf * 0.72,
    keelZ,
    sternX,
    -sternHalf * 0.72,
    keelZ,
    0.0,
    0,
    0,
    0,
    0,
    -1,
    0,
    0,
  );
  // Deck planks (aux = 0.35 for warm teak contrast)
  pushTri(
    b,
    bowX,
    0,
    bowZ,
    midFwdX,
    -halfBeam,
    deckZ,
    midFwdX,
    halfBeam,
    deckZ,
    0.0,
    0.35,
    0.35,
    0.35,
    0,
    0,
    1,
  );
  pushQuad(
    b,
    midFwdX,
    -halfBeam,
    deckZ,
    midAftX,
    -halfBeam,
    deckZ,
    midAftX,
    halfBeam,
    deckZ,
    midFwdX,
    halfBeam,
    deckZ,
    0.0,
    0.35,
    0.35,
    0.35,
    0.35,
    0,
    0,
    1,
  );
  pushQuad(
    b,
    midAftX,
    -halfBeam,
    deckZ,
    sternX,
    -sternHalf,
    deckZ + 0.12,
    sternX,
    sternHalf,
    deckZ + 0.12,
    midAftX,
    halfBeam,
    deckZ,
    0.0,
    0.35,
    0.35,
    0.35,
    0.35,
    0,
    0,
    1,
  );

  // Low deck cabin house
  const cabX0 = -2.2;
  const cabX1 = 1.4;
  const cabY = 0.95;
  const cabZ = deckZ + 0.85;
  pushQuad(
    b,
    cabX1,
    -cabY,
    deckZ,
    cabX1,
    cabY,
    deckZ,
    cabX1,
    cabY,
    cabZ,
    cabX1,
    -cabY,
    cabZ,
    0.0,
    0.5,
    0.5,
    0.5,
    0.5,
    1,
    0,
    0,
  );
  pushQuad(
    b,
    cabX0,
    cabY,
    deckZ,
    cabX0,
    -cabY,
    deckZ,
    cabX0,
    -cabY,
    cabZ,
    cabX0,
    cabY,
    cabZ,
    0.0,
    0.5,
    0.5,
    0.5,
    0.5,
    -1,
    0,
    0,
  );
  pushQuad(
    b,
    cabX0,
    cabY,
    deckZ,
    cabX1,
    cabY,
    deckZ,
    cabX1,
    cabY,
    cabZ,
    cabX0,
    cabY,
    cabZ,
    0.0,
    0.5,
    0.5,
    0.5,
    0.5,
    0,
    1,
    0,
  );
  pushQuad(
    b,
    cabX1,
    -cabY,
    deckZ,
    cabX0,
    -cabY,
    deckZ,
    cabX0,
    -cabY,
    cabZ,
    cabX1,
    -cabY,
    cabZ,
    0.0,
    0.5,
    0.5,
    0.5,
    0.5,
    0,
    -1,
    0,
  );
  pushQuad(
    b,
    cabX0,
    -cabY,
    cabZ,
    cabX1,
    -cabY,
    cabZ,
    cabX1,
    cabY,
    cabZ,
    cabX0,
    cabY,
    cabZ,
    0.0,
    0.5,
    0.5,
    0.5,
    0.5,
    0,
    0,
    1,
  );

  // 2. Tall tapered mast + crisp double-sided billowed triangular mainsail & foresail jib (matCode = 0.45).
  const mastX = 0.8;
  const mastTopZ = 12.6;
  const mastR = 0.14;
  pushQuad(
    b,
    mastX + mastR,
    -mastR,
    deckZ,
    mastX + mastR,
    mastR,
    deckZ,
    mastX + mastR * 0.5,
    mastR * 0.5,
    mastTopZ,
    mastX + mastR * 0.5,
    -mastR * 0.5,
    mastTopZ,
    0.0,
    0.25,
    0.25,
    0.25,
    0.25,
    1,
    0,
    0,
  );
  pushQuad(
    b,
    mastX - mastR,
    mastR,
    deckZ,
    mastX - mastR,
    -mastR,
    deckZ,
    mastX - mastR * 0.5,
    -mastR * 0.5,
    mastTopZ,
    mastX - mastR * 0.5,
    mastR * 0.5,
    mastTopZ,
    0.0,
    0.25,
    0.25,
    0.25,
    0.25,
    -1,
    0,
    0,
  );

  // Mainsail (mast luff at x=0.6 -> clew at x=-5.6, z=2.4 -> head at x=0.5, z=12.1; gentle billow y=+0.55)
  const mLuffX = 0.6;
  const mClewX = -5.6;
  const mFootZ = 2.4;
  const mMidX = -2.2;
  const mMidZ = 6.2;
  const billowY = 0.65;
  // Both faces of curved mainsail (2 triangles per side so wind belly reads cleanly from all bearings)
  for (const side of [-1, 1] as const) {
    const oY = side * 0.04;
    pushTri(
      b,
      mLuffX,
      oY,
      mFootZ,
      mClewX,
      oY,
      mFootZ,
      mMidX,
      billowY + oY,
      mMidZ,
      0.45,
      0.1,
      0.6,
      1.0,
      0,
      side,
      0.1,
    );
    pushTri(
      b,
      mLuffX,
      oY,
      mFootZ,
      mMidX,
      billowY + oY,
      mMidZ,
      mLuffX,
      oY,
      12.1,
      0.45,
      0.1,
      1.0,
      0.2,
      0,
      side,
      0.1,
    );
    pushTri(
      b,
      mClewX,
      oY,
      mFootZ,
      mLuffX,
      oY,
      12.1,
      mMidX,
      billowY + oY,
      mMidZ,
      0.45,
      0.6,
      0.2,
      1.0,
      0,
      side,
      0.1,
    );
    // Foresail jib (bow stay x=6.8 -> mast x=1.0, z=10.6 -> sheet x=1.2, z=2.5)
    pushTri(b, 6.8, oY, 1.9, 1.2, 0.42 + oY, 2.5, 1.0, oY, 10.6, 0.45, 0.2, 0.9, 0.1, 0, side, 0.1);
  }

  // 3. Warm mast-head dusk/night navigation lantern cube (matCode = 0.95, aux = 1.0).
  const lx = mastX;
  const lz0 = mastTopZ - 0.1;
  const lz1 = mastTopZ + 0.72;
  const lr = 0.36;
  pushQuad(
    b,
    lx + lr,
    -lr,
    lz0,
    lx + lr,
    lr,
    lz0,
    lx + lr,
    lr,
    lz1,
    lx + lr,
    -lr,
    lz1,
    0.95,
    1,
    1,
    1,
    1,
    1,
    0,
    0,
  );
  pushQuad(
    b,
    lx - lr,
    lr,
    lz0,
    lx - lr,
    -lr,
    lz0,
    lx - lr,
    -lr,
    lz1,
    lx - lr,
    lr,
    lz1,
    0.95,
    1,
    1,
    1,
    1,
    -1,
    0,
    0,
  );
  pushQuad(
    b,
    lx - lr,
    lr,
    lz0,
    lx + lr,
    lr,
    lz0,
    lx + lr,
    lr,
    lz1,
    lx - lr,
    lr,
    lz1,
    0.95,
    1,
    1,
    1,
    1,
    0,
    1,
    0,
  );
  pushQuad(
    b,
    lx + lr,
    -lr,
    lz0,
    lx - lr,
    -lr,
    lz0,
    lx - lr,
    -lr,
    lz1,
    lx + lr,
    -lr,
    lz1,
    0.95,
    1,
    1,
    1,
    1,
    0,
    -1,
    0,
  );
  pushQuad(
    b,
    lx - lr,
    -lr,
    lz1,
    lx + lr,
    -lr,
    lz1,
    lx + lr,
    lr,
    lz1,
    lx - lr,
    lr,
    lz1,
    0.95,
    1,
    1,
    1,
    1,
    0,
    0,
    1,
  );

  // 4. Trailing V-shaped Kelvin foam wake (exact ~19.5 deg Kelvin wedge half-angle, matCode = 0.72).
  // Sits cleanly at z = 0.18 m above datum so it never Z-fights the water surface; aux carries
  // longitudinal trail progress t in [0..1] for animated foam ripple breakup & tail fade.
  const wakeZ = 0.18;
  const wakeSegs = 4;
  const wakeStartX = -5.5;
  const wakeLen = 28.0;
  const kelvinTan = 0.354; // tan(19.5 deg)

  for (let i = 0; i < wakeSegs; i++) {
    const t0 = i / wakeSegs;
    const t1 = (i + 1) / wakeSegs;
    const x0 = wakeStartX - t0 * wakeLen;
    const x1 = wakeStartX - t1 * wakeLen;
    const dist0 = t0 * wakeLen;
    const dist1 = t1 * wakeLen;
    const wArm0 = 0.55 + t0 * 1.15;
    const wArm1 = 0.55 + t1 * 1.15;

    for (const side of [-1, 1] as const) {
      const yOut0 = side * (1.1 + dist0 * kelvinTan + wArm0);
      const yIn0 = side * Math.max(0.15, 1.1 + dist0 * kelvinTan - wArm0 * 0.55);
      const yOut1 = side * (1.1 + dist1 * kelvinTan + wArm1);
      const yIn1 = side * Math.max(0.15, 1.1 + dist1 * kelvinTan - wArm1 * 0.55);

      pushQuad(
        b,
        x0,
        yIn0,
        wakeZ,
        x1,
        yIn1,
        wakeZ,
        x1,
        yOut1,
        wakeZ,
        x0,
        yOut0,
        wakeZ,
        0.72,
        t0,
        t1,
        t1,
        t0,
        0,
        0,
        1,
      );
    }
  }

  return {
    vertices: new Float32Array(b.verts),
    indices: new Uint32Array(b.inds),
  };
}
