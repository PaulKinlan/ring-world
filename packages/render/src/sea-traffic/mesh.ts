// Sculpted coastal sailing vessel + cambered sails + turned mast/boom + ovoid masthead lantern
// + trailing V-shaped Kelvin foam wake mesh for `SeaTrafficPass` (`?flags=sea-traffic`, order 286).
// Local Z-up metres: +x bow (forward), +y starboard, +z up from water datum (z = 0).
// Uses shared `SmoothMeshBuilder` / `addLatheSurface` / `sampleBezierProfile` (`../artifacts/lathe.ts`,
// read-only import) with crease-angle normal welding and strict outward CW winding
// (`dot(cross(B - A, C - A), outward) > 0`, matching `frontFace: 'cw', cullMode: 'back'`).
import { addLatheSurface, SmoothMeshBuilder, sampleBezierProfile } from '../artifacts/lathe.ts';
import { SEA_VESSEL_VERTEX_FLOATS } from './placement.ts';

export interface SeaVesselMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

// Material codes packed in vertex location(0).w (`tagA`):
//   0.00 = hull, teak deck, cabin house & tapered mast/boom
//   0.45 = crisp billowed triangular sail canvas (`auxMask` = wind breath belly [0..1])
//   0.72 = V-shaped Kelvin foam wake ribbons (`auxMask` = longitudinal trail u in [0..1])
//   0.95 = warm mast-head dusk/night navigation lantern dome

interface HullStation {
  readonly x: number;
  readonly beamHalf: number;
  readonly bilgeHalf: number;
  readonly sheerZ: number;
  readonly bilgeZ: number;
  readonly keelZ: number;
}

const HULL_STATIONS: readonly HullStation[] = [
  { x: 5.5, beamHalf: 0.78, bilgeHalf: 0.4, sheerZ: 1.56, bilgeZ: 0.25, keelZ: -0.35 },
  { x: 2.6, beamHalf: 1.75, bilgeHalf: 1.24, sheerZ: 1.38, bilgeZ: 0.08, keelZ: -0.35 },
  { x: -0.4, beamHalf: 1.9, bilgeHalf: 1.42, sheerZ: 1.32, bilgeZ: 0.04, keelZ: -0.35 },
  { x: -3.5, beamHalf: 1.76, bilgeHalf: 1.28, sheerZ: 1.38, bilgeZ: 0.08, keelZ: -0.35 },
  { x: -6.6, beamHalf: 1.15, bilgeHalf: 0.82, sheerZ: 1.48, bilgeZ: 0.2, keelZ: -0.35 },
];

/** Sculpted curved flared coastal hull (`matCode = 0.0, aux = 0.0`). */
function addSculptedHull(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  // Cross section order per station (port -> keel -> starboard): [y, z]
  const rings = HULL_STATIONS.map((s) => {
    const pts: readonly (readonly [number, number])[] = [
      [-s.beamHalf, s.sheerZ],
      [-s.bilgeHalf, s.bilgeZ],
      [0, s.keelZ],
      [s.bilgeHalf, s.bilgeZ],
      [s.beamHalf, s.sheerZ],
    ];
    return pts.map(([y, z]) => mb.addVertex(s.x, y, z, 0, 0));
  });

  // Bow stem converge edge (`+7.2 m` upper stem, `+6.4 m` forefoot)
  const bowTop = mb.addVertex(7.2, 0, 1.76, 0, 0);
  const bowMid = mb.addVertex(6.85, 0, 0.55, 0, 0);
  const bowFoot = mb.addVertex(6.25, 0, -0.35, 0, 0);

  const first = rings[0];
  if (first) {
    mb.addQuad(bowTop, first[0] ?? 0, first[1] ?? 0, bowMid, 0.55, -0.82, 0.1);
    mb.addQuad(bowMid, first[1] ?? 0, first[2] ?? 0, bowFoot, 0.55, -0.78, -0.25);
    mb.addQuad(bowTop, bowMid, first[3] ?? 0, first[4] ?? 0, 0.55, 0.82, 0.1);
    mb.addQuad(bowMid, bowFoot, first[2] ?? 0, first[3] ?? 0, 0.55, 0.78, -0.25);
  }

  const colHints: readonly (readonly [number, number])[] = [
    [-0.95, -0.1],
    [-0.65, -0.75],
    [0.65, -0.75],
    [0.95, -0.1],
  ];
  for (let r = 0; r < rings.length - 1; r++) {
    const r0 = rings[r];
    const r1 = rings[r + 1];
    if (!r0 || !r1) continue;
    for (let c = 0; c < 4; c++) {
      const [hy, hz] = colHints[c] ?? [0, -1];
      mb.addQuad(r0[c] ?? 0, r1[c] ?? 0, r1[c + 1] ?? 0, r0[c + 1] ?? 0, 0, hy, hz);
    }
  }
  mb.flush(verts, inds, 60);

  // Curved closed stern transom (`matCode = 0.0, aux = 0.0`).
  const aft = HULL_STATIONS[HULL_STATIONS.length - 1];
  if (aft) {
    const tCenter = mb.addVertex(aft.x - 0.1, 0, (aft.sheerZ + aft.keelZ) * 0.45, 0, 0);
    const tRing = [
      mb.addVertex(aft.x, -aft.beamHalf, aft.sheerZ, 0, 0),
      mb.addVertex(aft.x, -aft.bilgeHalf, aft.bilgeZ, 0, 0),
      mb.addVertex(aft.x, 0, aft.keelZ, 0, 0),
      mb.addVertex(aft.x, aft.bilgeHalf, aft.bilgeZ, 0, 0),
      mb.addVertex(aft.x, aft.beamHalf, aft.sheerZ, 0, 0),
    ];
    for (let c = 0; c < tRing.length - 1; c++) {
      mb.addTri(tCenter, tRing[c] ?? 0, tRing[c + 1] ?? 0, -1, 0, 0);
    }
    mb.flush(verts, inds, 50);
  }
}

/** Cambered teak deck (`aux = 0.35`) + beveled coachroof cabin house (`aux = 0.50`). */
function addDeckAndCabin(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  // Cambered teak deck following curved gunwales.
  const deckRings = HULL_STATIONS.map((s) => [
    mb.addVertex(s.x, -s.beamHalf, s.sheerZ, 0, 0.35),
    mb.addVertex(s.x, 0, s.sheerZ + 0.06, 0, 0.35),
    mb.addVertex(s.x, s.beamHalf, s.sheerZ, 0, 0.35),
  ]);
  const bowTip = mb.addVertex(7.2, 0, 1.76, 0, 0.35);
  const first = deckRings[0];
  if (first) {
    mb.addTri(bowTip, first[0] ?? 0, first[1] ?? 0, 0, -0.1, 1);
    mb.addTri(bowTip, first[1] ?? 0, first[2] ?? 0, 0, 0.1, 1);
  }
  for (let r = 0; r < deckRings.length - 1; r++) {
    const r0 = deckRings[r];
    const r1 = deckRings[r + 1];
    if (!r0 || !r1) continue;
    mb.addQuad(r0[0] ?? 0, r1[0] ?? 0, r1[1] ?? 0, r0[1] ?? 0, 0, -0.1, 1);
    mb.addQuad(r0[1] ?? 0, r1[1] ?? 0, r1[2] ?? 0, r0[2] ?? 0, 0, 0.1, 1);
  }
  mb.flush(verts, inds, 50);

  // Chamfered coachroof cabin house (`x in [-2.2, +1.4], y in [-0.95, +0.95], aux = 0.50`).
  const basePts: readonly (readonly [number, number])[] = [
    [1.45, -0.95],
    [1.45, 0.95],
    [-2.2, 0.95],
    [-2.2, -0.95],
  ];
  const roofPts: readonly (readonly [number, number])[] = [
    [1.25, -0.78],
    [1.25, 0.78],
    [-2.02, 0.78],
    [-2.02, -0.78],
  ];
  const zDeck = 1.32;
  const zRoof = 2.18;
  const bot = basePts.map(([x, y]) => mb.addVertex(x, y, zDeck, 0, 0.5));
  const top = roofPts.map(([x, y]) => mb.addVertex(x, y, zRoof, 0, 0.5));
  const flankHints: readonly (readonly [number, number])[] = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  for (let i = 0; i < 4; i++) {
    const n = (i + 1) % 4;
    const [hx, hy] = flankHints[i] ?? [0, 0];
    mb.addQuad(bot[i] ?? 0, bot[n] ?? 0, top[n] ?? 0, top[i] ?? 0, hx, hy, 0.25);
  }
  mb.addQuad(top[0] ?? 0, top[1] ?? 0, top[2] ?? 0, top[3] ?? 0, 0, 0, 1);
  mb.flush(verts, inds, 48);
}

/** Turned cylindrical tapered mast (`z = 1.32..12.6`) + boom spar + ovoid lantern dome. */
function addMastBoomAndLantern(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  const mastX = 0.8;
  addLatheSurface(mb, {
    cx: mastX,
    cy: 0,
    sides: 8,
    stations: sampleBezierProfile([
      { r0: 0.16, z0: 1.32, r1: 0.145, z1: 4.5, r2: 0.11, z2: 9.0, r3: 0.082, z3: 12.2, steps: 3 },
      {
        r0: 0.082,
        z0: 12.2,
        r1: 0.13,
        z1: 12.3,
        r2: 0.13,
        z2: 12.46,
        r3: 0.09,
        z3: 12.56,
        steps: 2,
      },
    ]),
    tagA: 0.0,
    tagB: 0.25,
    capBottom: false,
    capTop: false,
  });
  mb.flush(verts, inds, 60);

  // Tapered main boom spar along -x (`x = 0.7..-5.8, z = 2.38`).
  const boomXs = [0.7, -2.6, -5.8];
  const boomRs = [0.095, 0.085, 0.065];
  const boomRings = boomXs.map((x, idx) => {
    const r = boomRs[idx] ?? 0.075;
    const ring: number[] = [];
    for (let j = 0; j < 6; j++) {
      const a = (j / 6) * Math.PI * 2;
      ring.push(mb.addVertex(x, Math.cos(a) * r, 2.38 + Math.sin(a) * r, 0.0, 0.25));
    }
    return ring;
  });
  for (let s = 0; s < boomRings.length - 1; s++) {
    const r0 = boomRings[s];
    const r1 = boomRings[s + 1];
    if (!r0 || !r1) continue;
    for (let j = 0; j < 6; j++) {
      const n = (j + 1) % 6;
      const midA = ((j + 0.5) / 6) * Math.PI * 2;
      mb.addQuad(r0[j] ?? 0, r0[n] ?? 0, r1[n] ?? 0, r1[j] ?? 0, 0, Math.cos(midA), Math.sin(midA));
    }
  }
  const boomEnd = mb.addVertex(-5.95, 0, 2.38, 0.0, 0.25);
  const lastBoom = boomRings[boomRings.length - 1];
  if (lastBoom) {
    for (let j = 0; j < 6; j++) {
      const n = (j + 1) % 6;
      const midA = ((j + 0.5) / 6) * Math.PI * 2;
      mb.addTri(lastBoom[j] ?? 0, lastBoom[n] ?? 0, boomEnd, -0.7, Math.cos(midA), Math.sin(midA));
    }
  }
  mb.flush(verts, inds, 60);

  // Smooth ovoid mast-head navigation lantern dome (`matCode = 0.95, aux = 1.0`).
  addLatheSurface(mb, {
    cx: mastX,
    cy: 0,
    sides: 10,
    stations: sampleBezierProfile([
      {
        r0: 0.0,
        z0: 12.48,
        r1: 0.34,
        z1: 12.54,
        r2: 0.38,
        z2: 12.84,
        r3: 0.31,
        z3: 13.06,
        steps: 2,
      },
      {
        r0: 0.31,
        z0: 13.06,
        r1: 0.24,
        z1: 13.22,
        r2: 0.12,
        z2: 13.3,
        r3: 0.0,
        z3: 13.32,
        steps: 2,
      },
    ]),
    tagA: 0.95,
    tagB: 1.0,
    capBottom: false,
    capTop: false,
  });
  mb.flush(verts, inds, 70);
}

/** Curved multi-station billowed triangular mainsail & foresail jib (`matCode = 0.45`). */
function addCurvedSails(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  const mLuffX = 0.6;
  const mClewX = -5.6;
  const mFootZ = 2.42;
  const mHeadZ = 12.1;
  const rows = 4;
  const cols = 4;

  // Flush each face separately so smooth curved sail normals never cancel across opposite sides.
  for (const side of [-1, 1] as const) {
    const oY = side * 0.035;

    // Curved triangular mainsail grid parameterized by height t in [0..1] and span u in [0..1].
    const mainRows: number[][] = [];
    for (let r = 0; r < rows; r++) {
      const t = r / rows;
      const z = mFootZ + (mHeadZ - mFootZ) * t;
      const maxX = mLuffX + (mClewX - mLuffX) * (1 - t);
      const rowVerts: number[] = [];
      for (let c = 0; c <= cols - r; c++) {
        const u = c / Math.max(1, cols - r);
        const x = mLuffX + (maxX - mLuffX) * u;
        const belly = Math.sin(u * Math.PI) * Math.sin(t * Math.PI * 0.85 + 0.22);
        const y = oY + 0.72 * belly;
        const aux = 0.1 + 0.9 * belly;
        rowVerts.push(mb.addVertex(x, y, z, 0.45, aux));
      }
      mainRows.push(rowVerts);
    }
    const mainHead = mb.addVertex(mLuffX - 0.06, oY, mHeadZ, 0.45, 0.2);

    for (let r = 0; r < rows - 1; r++) {
      const r0 = mainRows[r];
      const r1 = mainRows[r + 1];
      if (!r0 || !r1) continue;
      for (let c = 0; c < r1.length - 1; c++) {
        mb.addQuad(r0[c] ?? 0, r0[c + 1] ?? 0, r1[c + 1] ?? 0, r1[c] ?? 0, 0, side, 0.1);
      }
      mb.addTri(r0[r1.length - 1] ?? 0, r0[r1.length] ?? 0, r1[r1.length - 1] ?? 0, 0, side, 0.1);
    }
    const topMain = mainRows[mainRows.length - 1];
    if (topMain) {
      mb.addTri(topMain[0] ?? 0, topMain[1] ?? 0, mainHead, 0, side, 0.1);
    }

    // Curved 2-row foresail jib (bow stay x=6.8 -> sheet x=1.2 -> head x=1.0, z=10.6).
    const j0 = [
      mb.addVertex(6.8, oY, 1.9, 0.45, 0.15),
      mb.addVertex(3.9, oY + 0.34, 2.2, 0.45, 0.65),
      mb.addVertex(1.2, oY + 0.42, 2.5, 0.45, 0.9),
    ];
    const j1 = [
      mb.addVertex(3.9, oY + 0.18, 6.25, 0.45, 0.25),
      mb.addVertex(1.1, oY + 0.4, 6.45, 0.45, 0.6),
    ];
    const jHead = mb.addVertex(1.0, oY, 10.6, 0.45, 0.12);
    mb.addQuad(j0[0] ?? 0, j0[1] ?? 0, j1[1] ?? 0, j1[0] ?? 0, 0, side, 0.1);
    mb.addTri(j0[1] ?? 0, j0[2] ?? 0, j1[1] ?? 0, 0, side, 0.1);
    mb.addTri(j1[0] ?? 0, j1[1] ?? 0, jHead, 0, side, 0.1);

    mb.flush(verts, inds, 65);
  }
}

/** Curved 8-station trailing V-shaped Kelvin foam wake ribbons (`matCode = 0.72`). */
function addKelvinWake(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  const wakeSegs = 8;
  const wakeStartX = -5.5;
  const wakeLen = 28.0;
  const kelvinTan = 0.354;

  for (const side of [-1, 1] as const) {
    const rows: number[][] = [];
    for (let i = 0; i <= wakeSegs; i++) {
      const t = i / wakeSegs;
      const dist = t * wakeLen;
      const x = wakeStartX - dist;
      const wArm = 0.52 + t * 1.2;
      const yIn = side * Math.max(0.15, 1.05 + dist * kelvinTan - wArm * 0.55);
      const yOut = side * (1.05 + dist * kelvinTan + wArm);
      const yMid = (yIn + yOut) * 0.5;
      rows.push([
        mb.addVertex(x, yIn, 0.175, 0.72, t),
        mb.addVertex(x, yMid, 0.195, 0.72, t),
        mb.addVertex(x, yOut, 0.175, 0.72, t),
      ]);
    }
    for (let i = 0; i < wakeSegs; i++) {
      const r0 = rows[i];
      const r1 = rows[i + 1];
      if (!r0 || !r1) continue;
      mb.addQuad(r0[0] ?? 0, r1[0] ?? 0, r1[1] ?? 0, r0[1] ?? 0, 0, 0, 1);
      mb.addQuad(r0[1] ?? 0, r1[1] ?? 0, r1[2] ?? 0, r0[2] ?? 0, 0, 0, 1);
    }
  }
  mb.flush(verts, inds, 65);
}

/**
 * Builds one sculpted coastal sailing craft (~14 m LOA, 12.6 m turned mast) + curved billowed
 * triangular sails + smooth ovoid mast-head dusk lantern + 28 m trailing V-shaped Kelvin wake
 * using shared `SmoothMeshBuilder` (`< 32 KiB` total VRAM incl. `SEA_TRAFFIC_MAX_VESSELS` instances).
 */
export function buildSeaVesselMesh(): SeaVesselMesh {
  const mb = new SmoothMeshBuilder();
  const verts: number[] = [];
  const inds: number[] = [];

  addSculptedHull(mb, verts, inds);
  addDeckAndCabin(mb, verts, inds);
  addMastBoomAndLantern(mb, verts, inds);
  addCurvedSails(mb, verts, inds);
  addKelvinWake(mb, verts, inds);

  const vertices = new Float32Array(new ArrayBuffer(verts.length * 4));
  vertices.set(verts);
  const indices = new Uint32Array(new ArrayBuffer(inds.length * 4));
  indices.set(inds);
  void SEA_VESSEL_VERTEX_FLOATS;
  return { vertices, indices };
}
