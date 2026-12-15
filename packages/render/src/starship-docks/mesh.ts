// Sculpted procedural coastal & highland starship landing pad with beveled titanium
// foundation pedestal, chamfered landing deck, smooth inlaid touchdown rings & approach chevron,
// 4 tapered corner landing pylons with turned ovoid beacon domes, and 4 stacked smooth
// toroidal holographic approach funnel guide rings (`?flags=starship-docks`, order 232).
// Local coordinates (+x/+y horizontal deck scaled by `radiusM`, +z up; skirt embeds to -0.45).
// Uses `SmoothMeshBuilder` (`../artifacts/lathe.ts`) with crease-angle smooth normals,
// strict outward CW winding (`dot(cross(B - A, C - A), outward) > 0`, matching
// `frontFace: 'cw', cullMode: 'back'`), <= 1,600 tris, < 64 KiB total static VRAM, 0 `Math.random()`.
import { addLatheSurface, SmoothMeshBuilder, sampleBezierProfile } from '../artifacts/lathe.ts';
import { STARSHIP_DOCK_VERTEX_FLOATS } from './placement.ts';

export interface StarshipDockMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

const TWO_PI = Math.PI * 2;

// `zoneParam` encodes vertical/animation zone:
// - 0.00       : embedded structural pedestal skirt & brushed-titanium landing deck
// - 0.15       : illuminated inner deck touchdown rings & forward approach chevron inlays
// - 0.30       : 4 corner tapered landing pylons + pulsing ovoid beacon crown lanterns
// - 0.55..1.00 : 4 stacked concentric holographic toroidal funnel rings (0.55 low -> 1.00 apex)
// `matBand` encodes shading material:
// - 0.04       : dark basalt-titanium pedestal foundation skirt & pylon struts
// - 0.14       : brushed titanium chamfered landing deck plating
// - 0.35       : self-lit deck touchdown rings & directional chevron inlays
// - 0.55       : glowing corner pylon beacon domes
// - 0.88..0.98 : luminous concentric holographic toroidal funnel guide rings

/** Emits a chamfered raised annular deck ring around `(0, 0)` using shared ring vertices. */
function addDeckRingInlay(
  mb: SmoothMeshBuilder,
  verts: number[],
  inds: number[],
  rIn: number,
  rOut: number,
  sides: number,
): void {
  const stations = [
    { r: rIn - 0.008, z: 0.06 },
    { r: rIn + 0.012, z: 0.074 },
    { r: rOut - 0.012, z: 0.074 },
    { r: rOut + 0.008, z: 0.06 },
  ];
  const rings: number[][] = [];
  for (const st of stations) {
    const ring: number[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TWO_PI;
      ring.push(mb.addVertex(Math.cos(a) * st.r, Math.sin(a) * st.r, st.z, 0.15, 0.35));
    }
    rings.push(ring);
  }
  const hints: readonly (readonly [number, number])[] = [
    [-0.45, 0.89],
    [0, 1],
    [0.45, 0.89],
  ];
  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    const [hr, hz] = hints[s] ?? [0, 1];
    if (!r0 || !r1) continue;
    for (let i = 0; i < sides; i++) {
      const n = (i + 1) % sides;
      const midA = ((i + 0.5) / sides) * TWO_PI;
      mb.addQuad(
        r0[i] ?? 0,
        r1[i] ?? 0,
        r1[n] ?? 0,
        r0[n] ?? 0,
        Math.cos(midA) * hr,
        Math.sin(midA) * hr,
        hz,
      );
    }
  }
  mb.flush(verts, inds, 55);
}

/** Emits sculpted forward (+x) glowing directional docking chevron inlays seated on deck. */
function addDockingChevron(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  const zBase = 0.061;
  const zTop = 0.076;
  for (const side of [-1, 1] as const) {
    const baseVerts: readonly (readonly [number, number])[] = [
      [0.495, 0],
      [0.24, side * 0.295],
      [0.135, side * 0.295],
      [0.37, 0],
    ];
    const topVerts: readonly (readonly [number, number])[] = [
      [0.465, 0],
      [0.235, side * 0.268],
      [0.165, side * 0.268],
      [0.39, 0],
    ];
    const bot = baseVerts.map(([x, y]) => mb.addVertex(x, y, zBase, 0.15, 0.35));
    const top = topVerts.map(([x, y]) => mb.addVertex(x, y, zTop, 0.15, 0.35));
    // Top beveled deck inlay quad
    mb.addQuad(top[0] ?? 0, top[1] ?? 0, top[2] ?? 0, top[3] ?? 0, 0, 0, 1);
    // Chamfered flank walls around the chevron arm
    for (let i = 0; i < 4; i++) {
      const n = (i + 1) % 4;
      const p0 = baseVerts[i] ?? [0, 0];
      const p1 = baseVerts[n] ?? [0, 0];
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const cx = (p0[0] + p1[0]) * 0.5 - 0.3;
      const cy = (p0[1] + p1[1]) * 0.5 - side * 0.15;
      const nx = dy;
      const ny = -dx;
      const sign = nx * cx + ny * cy >= 0 ? 1 : -1;
      mb.addQuad(bot[i] ?? 0, bot[n] ?? 0, top[n] ?? 0, top[i] ?? 0, nx * sign, ny * sign, 0.5);
    }
  }
  mb.flush(verts, inds, 48);
}

/** Emits one tapered sculpted cylindrical corner pylon strut + glowing ovoid beacon dome. */
function addSculptedPylon(
  mb: SmoothMeshBuilder,
  verts: number[],
  inds: number[],
  cx: number,
  cy: number,
): void {
  // Armored tapered pylon pier (`matBand = 0.04`).
  addLatheSurface(mb, {
    cx,
    cy,
    sides: 8,
    stations: sampleBezierProfile([
      {
        r0: 0.086,
        z0: 0.018,
        r1: 0.082,
        z1: 0.09,
        r2: 0.068,
        z2: 0.21,
        r3: 0.056,
        z3: 0.32,
        steps: 2,
      },
      {
        r0: 0.056,
        z0: 0.32,
        r1: 0.058,
        z1: 0.338,
        r2: 0.06,
        z2: 0.35,
        r3: 0.052,
        z3: 0.36,
        steps: 1,
      },
    ]),
    tagA: 0.3,
    tagB: 0.04,
    capBottom: false,
    capTop: false,
  });
  mb.flush(verts, inds, 55);

  // Smooth glowing ovoid beacon crown dome (`matBand = 0.55`).
  addLatheSurface(mb, {
    cx,
    cy,
    sides: 8,
    stations: sampleBezierProfile([
      {
        r0: 0.044,
        z0: 0.355,
        r1: 0.064,
        z1: 0.372,
        r2: 0.064,
        z2: 0.41,
        r3: 0.052,
        z3: 0.44,
        steps: 2,
      },
      {
        r0: 0.052,
        z0: 0.44,
        r1: 0.04,
        z1: 0.468,
        r2: 0.02,
        z2: 0.486,
        r3: 0.0,
        z3: 0.492,
        steps: 2,
      },
    ]),
    tagA: 0.3,
    tagB: 0.55,
    capBottom: false,
    capTop: false,
  });
  mb.flush(verts, inds, 65);
}

/** Emits a smooth welded toroidal holographic approach funnel guide ring (`matBand > 0.85`). */
function addHolographicTorus(
  mb: SmoothMeshBuilder,
  verts: number[],
  inds: number[],
  majorRadius: number,
  zCenter: number,
  minorRx: number,
  minorRz: number,
  zone: number,
  matBand: number,
): void {
  const majorSegs = 16;
  const minorSegs = 5;
  const grid: number[][] = [];
  for (let i = 0; i < majorSegs; i++) {
    const theta = (i / majorSegs) * TWO_PI;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const ring: number[] = [];
    for (let j = 0; j < minorSegs; j++) {
      const phi = (j / minorSegs) * TWO_PI;
      const r = majorRadius + Math.cos(phi) * minorRx;
      const z = zCenter + Math.sin(phi) * minorRz;
      ring.push(mb.addVertex(ct * r, st * r, z, zone, matBand));
    }
    grid.push(ring);
  }
  for (let i = 0; i < majorSegs; i++) {
    const r0 = grid[i];
    const r1 = grid[(i + 1) % majorSegs];
    const midTheta = ((i + 0.5) / majorSegs) * TWO_PI;
    const ct = Math.cos(midTheta);
    const st = Math.sin(midTheta);
    if (!r0 || !r1) continue;
    for (let j = 0; j < minorSegs; j++) {
      const jNext = (j + 1) % minorSegs;
      const midPhi = ((j + 0.5) / minorSegs) * TWO_PI;
      const cPhi = Math.cos(midPhi);
      const sPhi = Math.sin(midPhi);
      mb.addQuad(
        r0[j] ?? 0,
        r0[jNext] ?? 0,
        r1[jNext] ?? 0,
        r1[j] ?? 0,
        ct * cPhi,
        st * cPhi,
        sPhi,
      );
    }
  }
  mb.flush(verts, inds, 82);
}

/**
 * Builds one sculpted procedural Arcward starship landing pad with lathed slope-hugging skirt,
 * beveled landing deck, smooth inlaid touchdown rings & chevron, 4 tapered pylons with ovoid
 * beacon domes, and 4 smooth toroidal holographic approach funnel guide rings.
 */
export function buildStarshipDockMesh(): StarshipDockMesh {
  const mb = new SmoothMeshBuilder();
  const verts: number[] = [];
  const inds: number[] = [];

  // 1. Embedded curved basalt-titanium foundation pedestal (`-0.45 -> +0.02`, `matBand = 0.04`).
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      {
        r0: 1.18,
        z0: -0.45,
        r1: 1.14,
        z1: -0.28,
        r2: 1.07,
        z2: -0.1,
        r3: 1.04,
        z3: 0.02,
        steps: 3,
      },
    ]),
    tagA: 0.0,
    tagB: 0.04,
    capBottom: false,
    capTop: false,
  });
  mb.flush(verts, inds, 55);

  // 2. Sculpted brushed-titanium chamfered landing deck (`z = 0.015..0.064`, `matBand = 0.14`).
  addLatheSurface(mb, {
    sides: 20,
    stations: [
      { r: 1.04, z: 0.016 },
      { r: 1.0, z: 0.052 },
      { r: 0.945, z: 0.064 },
      { r: 0.0, z: 0.064 },
    ],
    tagA: 0.0,
    tagB: 0.14,
    capBottom: false,
    capTop: false,
  });
  mb.flush(verts, inds, 45);

  // 3. Illuminated beveled touchdown circles (`r = 0.62..0.74`, `r = 0.22..0.29`) & forward chevron.
  addDeckRingInlay(mb, verts, inds, 0.62, 0.74, 16);
  addDeckRingInlay(mb, verts, inds, 0.22, 0.29, 12);
  addDockingChevron(mb, verts, inds);

  // 4. Four corner tapered landing pylons with glowing ovoid beacon domes.
  const pylonAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
  for (const ang of pylonAngles) {
    addSculptedPylon(mb, verts, inds, Math.cos(ang) * 0.9, Math.sin(ang) * 0.9);
  }

  // 5. Four stacked smooth toroidal holographic approach funnel guide rings (expanding upward).
  const holoRings: readonly {
    z: number;
    r: number;
    rx: number;
    rz: number;
    zone: number;
    band: number;
  }[] = [
    { z: 0.53, r: 0.78, rx: 0.048, rz: 0.052, zone: 0.55, band: 0.88 },
    { z: 1.13, r: 1.04, rx: 0.054, rz: 0.056, zone: 0.7, band: 0.91 },
    { z: 1.84, r: 1.34, rx: 0.06, rz: 0.062, zone: 0.85, band: 0.95 },
    { z: 2.64, r: 1.68, rx: 0.066, rz: 0.068, zone: 1.0, band: 0.98 },
  ];
  for (const hr of holoRings) {
    addHolographicTorus(mb, verts, inds, hr.r, hr.z, hr.rx, hr.rz, hr.zone, hr.band);
  }

  const vertices = new Float32Array(new ArrayBuffer(verts.length * 4));
  vertices.set(verts);
  const indices = new Uint32Array(new ArrayBuffer(inds.length * 4));
  indices.set(inds);
  void STARSHIP_DOCK_VERTEX_FLOATS;
  return { vertices, indices };
}
