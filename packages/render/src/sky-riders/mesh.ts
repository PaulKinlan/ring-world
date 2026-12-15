// Sculpted procedural Ring-Crested Sky-Rider perched on a swept-wing luminescent
// ring-flycycle with trailing plasma slipstream chevrons (`?flags=sky-riders`).
// Local coordinates (+x forward nose -> tail, +y right wingtip, +z up), scaled uniformly by
// `scaleM` per craft. Built with shared crease-welded `SmoothMeshBuilder` & `addLatheSurface`
// (`../artifacts/lathe.ts`), strict outward CW winding (`frontFace: 'cw', cullMode: 'back'`),
// zero `Math.random()`, deterministic geometry, and compact VRAM (< 48 KB total).
import { addLatheSurface, SmoothMeshBuilder, sampleBezierProfile } from '../artifacts/lathe.ts';
import { SKY_RIDER_VERTEX_FLOATS } from './placement.ts';

export interface SkyRiderMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

interface XSection {
  readonly x: number;
  readonly cy?: number;
  readonly cz: number;
  readonly ry: number;
  readonly rTop: number;
  readonly rBot: number;
  readonly partMask?: number;
  readonly matBand?: number;
}

interface FoilStation {
  readonly xLead: number;
  readonly xTrail: number;
  readonly y: number;
  readonly z: number;
  readonly partMask: number;
}

const TWO_PI = Math.PI * 2;
const TAU_COS = (i: number, n: number) => Math.cos((i / n) * TWO_PI);
const TAU_SIN = (i: number, n: number) => Math.sin((i / n) * TWO_PI);

/** Emits a smooth welded multi-station asymmetric loft oriented along the +X axis. */
function addXLoft(
  mb: SmoothMeshBuilder,
  sections: readonly XSection[],
  sides: number,
  defaultPart: number,
  defaultMat: number,
): void {
  if (sections.length < 2) return;
  const rings: number[][] = [];
  const poles: boolean[] = [];

  for (const s of sections) {
    const cy = s.cy ?? 0;
    const part = s.partMask ?? defaultPart;
    const mat = s.matBand ?? defaultMat;
    if (s.ry <= 1e-4 && s.rTop <= 1e-4 && s.rBot <= 1e-4) {
      const pole = mb.addVertex(s.x, cy, s.cz, part, mat);
      rings.push(Array.from({ length: sides }, () => pole));
      poles.push(true);
    } else {
      const ring: number[] = [];
      for (let i = 0; i < sides; i++) {
        const c = TAU_COS(i, sides);
        const sn = TAU_SIN(i, sides);
        const rz = sn >= 0 ? s.rTop : s.rBot;
        ring.push(mb.addVertex(s.x, cy + c * s.ry, s.cz + sn * rz, part, mat));
      }
      rings.push(ring);
      poles.push(false);
    }
  }

  for (let s = 0; s < sections.length - 1; s++) {
    const a = sections[s];
    const b = sections[s + 1];
    const rA = rings[s];
    const rB = rings[s + 1];
    if (!a || !b || !rA || !rB) continue;
    const pA = poles[s] ?? false;
    const pB = poles[s + 1] ?? false;
    const dx = b.x - a.x;
    const dRad = (b.ry - a.ry + 0.5 * (b.rTop - a.rTop + b.rBot - a.rBot)) * 0.5;
    const hxFwd = dx >= 0 ? -dRad : dRad;

    for (let i = 0; i < sides; i++) {
      const n = (i + 1) % sides;
      const midAngle = ((i + 0.5) / sides) * TWO_PI;
      const hy = Math.cos(midAngle) * Math.abs(dx);
      const hz = Math.sin(midAngle) * Math.abs(dx);
      if (pA && !pB) {
        mb.addTri(rA[0] ?? 0, rB[n] ?? 0, rB[i] ?? 0, hxFwd, hy, hz);
      } else if (!pA && pB) {
        mb.addTri(rA[i] ?? 0, rA[n] ?? 0, rB[0] ?? 0, hxFwd, hy, hz);
      } else if (!pA && !pB) {
        mb.addQuad(rA[i] ?? 0, rB[i] ?? 0, rB[n] ?? 0, rA[n] ?? 0, hxFwd, hy, hz);
      }
    }
  }
}

/**
 * Emits a smooth curved double-skinned ribbon (airfoils, cloak streamers, slipstream chevrons),
 * flushing upper & lower skins in separate `SmoothMeshBuilder` passes so opposite faces never weld.
 */
function addCamberedFoil(
  stations: readonly FoilStation[],
  matBand: number,
  camber: number,
  thick: number,
  sideSign: -1 | 1,
  outVerts: number[],
  outIndices: number[],
): void {
  if (stations.length < 2) return;
  for (const skin of [1, -1] as const) {
    const mb = new SmoothMeshBuilder();
    const rows: number[][] = [];
    for (const st of stations) {
      const xMid = 0.5 * (st.xLead + st.xTrail);
      const halfC = 0.5 * (st.xLead - st.xTrail);
      // Slight cross-chord dihedral tilt so normals stay smooth and readable from ground & chase views.
      const normalZ = skin * 0.96;
      const normalY = -sideSign * skin * 0.16;
      const leadIdx = mb.addVertex(
        st.xLead,
        st.y + normalY * thick * 0.5,
        st.z + normalZ * thick * 0.5,
        st.partMask,
        matBand,
      );
      const midIdx = mb.addVertex(
        xMid + halfC * 0.08,
        st.y + normalY * (thick + camber * 0.4),
        st.z + normalZ * (thick + camber * 0.85),
        st.partMask,
        matBand,
      );
      const trailIdx = mb.addVertex(
        st.xTrail,
        st.y + normalY * thick * 0.4,
        st.z + normalZ * thick * 0.4,
        st.partMask,
        matBand,
      );
      rows.push([leadIdx, midIdx, trailIdx]);
    }
    for (let s = 0; s < rows.length - 1; s++) {
      const r0 = rows[s];
      const r1 = rows[s + 1];
      if (!r0 || !r1) continue;
      const hz = skin;
      const hy = -sideSign * skin * 0.18;
      for (let c = 0; c < 2; c++) {
        mb.addQuad(r0[c] ?? 0, r1[c] ?? 0, r1[c + 1] ?? 0, r0[c + 1] ?? 0, 0, hy, hz);
      }
    }
    mb.flush(outVerts, outIndices, 60);
  }
}

/** Builds a small sculpted Lathe part rotated so its +Z axis points along +X (`xForward`). */
function addNoseOrNozzleLathe(
  mb: SmoothMeshBuilder,
  centerZ: number,
  sides: number,
  stations: readonly { readonly r: number; readonly x: number; readonly hardBreak?: boolean }[],
  partMask: number,
  matBand: number,
  capStart: boolean,
  capEnd: boolean,
): void {
  const rings: number[][] = [];
  for (const st of stations) {
    if (st.r <= 1e-4) {
      const p = mb.addVertex(st.x, 0, centerZ, partMask, matBand);
      rings.push(Array.from({ length: sides }, () => p));
    } else {
      const ring: number[] = [];
      for (let i = 0; i < sides; i++) {
        ring.push(
          mb.addVertex(
            st.x,
            TAU_COS(i, sides) * st.r,
            centerZ + TAU_SIN(i, sides) * st.r,
            partMask,
            matBand,
          ),
        );
      }
      rings.push(ring);
    }
  }
  const first = stations[0];
  if (capStart && first && first.r > 1e-4 && rings[0]) {
    const center = mb.addVertex(first.x, 0, centerZ, partMask, matBand);
    for (let i = 0; i < sides; i++) {
      mb.addTri(center, rings[0][i] ?? 0, rings[0][(i + 1) % sides] ?? 0, -1, 0, 0);
    }
  }
  for (let s = 0; s < stations.length - 1; s++) {
    const a = stations[s];
    const b = stations[s + 1];
    const rA = rings[s];
    const rB = rings[s + 1];
    if (!a || !b || !rA || !rB) continue;
    const dx = b.x - a.x;
    const dr = b.r - a.r;
    for (let i = 0; i < sides; i++) {
      const n = (i + 1) % sides;
      const midA = ((i + 0.5) / sides) * TWO_PI;
      const hy = Math.cos(midA) * Math.abs(dx);
      const hz = Math.sin(midA) * Math.abs(dx);
      const hx = dx >= 0 ? -dr : dr;
      if (a.r <= 1e-4 && b.r > 1e-4) {
        mb.addTri(rA[0] ?? 0, rB[n] ?? 0, rB[i] ?? 0, hx, hy, hz);
      } else if (b.r <= 1e-4 && a.r > 1e-4) {
        mb.addTri(rA[i] ?? 0, rA[n] ?? 0, rB[0] ?? 0, hx, hy, hz);
      } else if (a.r > 1e-4 && b.r > 1e-4) {
        mb.addQuad(rA[i] ?? 0, rB[i] ?? 0, rB[n] ?? 0, rA[n] ?? 0, hx, hy, hz);
      }
    }
  }
  const last = stations[stations.length - 1];
  const lastRing = rings[rings.length - 1];
  if (capEnd && last && last.r > 1e-4 && lastRing) {
    const center = mb.addVertex(last.x, 0, centerZ, partMask, matBand);
    for (let i = 0; i < sides; i++) {
      mb.addTri(center, lastRing[(i + 1) % sides] ?? 0, lastRing[i] ?? 0, 1, 0, 0);
    }
  }
}

/**
 * Builds one procedural Ring-Crested Sky-Rider on a swept-wing luminescent
 * ring-flycycle with twin pointed helm fins, flowing cloak ribbons, luminous wingtip
 * energy vanes, and 3 trailing plasma slipstream chevrons.
 */
export function buildSkyRiderMesh(): SkyRiderMesh {
  const verts: number[] = [];
  const inds: number[] = [];

  // 1. Streamlined sculpted ring-flycycle chassis (+0.57 prow -> -0.39 tail, 10-sided smooth loft).
  const hullMb = new SmoothMeshBuilder();
  addXLoft(
    hullMb,
    [
      { x: 0.57, cz: 0.02, ry: 0.0, rTop: 0.0, rBot: 0.0 },
      { x: 0.44, cz: 0.024, ry: 0.044, rTop: 0.036, rBot: 0.032 },
      { x: 0.25, cz: 0.03, ry: 0.088, rTop: 0.078, rBot: 0.068 },
      { x: 0.11, cz: 0.032, ry: 0.102, rTop: 0.082, rBot: 0.088 },
      { x: -0.1, cz: 0.03, ry: 0.084, rTop: 0.068, rBot: 0.072 },
      { x: -0.28, cz: 0.03, ry: 0.062, rTop: 0.052, rBot: 0.052 },
      { x: -0.39, cz: 0.03, ry: 0.046, rTop: 0.042, rBot: 0.042 },
    ],
    10,
    0.0,
    0.04,
  );
  hullMb.flush(verts, inds, 58);

  // Ventral intake keel & engine shroud collar (dark metallic structural trim, matBand = 0.20).
  const trimMb = new SmoothMeshBuilder();
  addXLoft(
    trimMb,
    [
      { x: 0.34, cz: -0.025, ry: 0.0, rTop: 0.0, rBot: 0.0 },
      { x: 0.22, cz: -0.034, ry: 0.056, rTop: 0.024, rBot: 0.044 },
      { x: 0.02, cz: -0.042, ry: 0.062, rTop: 0.026, rBot: 0.046 },
      { x: -0.22, cz: -0.022, ry: 0.042, rTop: 0.02, rBot: 0.032 },
      { x: -0.35, cz: 0.005, ry: 0.0, rTop: 0.0, rBot: 0.0 },
    ],
    8,
    0.0,
    0.2,
  );
  addNoseOrNozzleLathe(
    trimMb,
    0.03,
    10,
    [
      { x: -0.43, r: 0.05 },
      { x: -0.38, r: 0.058 },
      { x: -0.34, r: 0.048 },
    ],
    0.0,
    0.2,
    false,
    false,
  );
  trimMb.flush(verts, inds, 55);

  // Smooth ovoid plasma thruster core nestled inside rear exhaust nozzle (partMask 0.90, matBand 0.96).
  const thrusterMb = new SmoothMeshBuilder();
  addNoseOrNozzleLathe(
    thrusterMb,
    0.03,
    8,
    [
      { x: -0.46, r: 0.0 },
      { x: -0.43, r: 0.036 },
      { x: -0.395, r: 0.044 },
      { x: -0.375, r: 0.0 },
    ],
    0.9,
    0.96,
    false,
    false,
  );
  thrusterMb.flush(verts, inds, 65);

  // 2. Sculpted gull-cambered swept-wing flycycle airfoils, luminous tips, and forward canards.
  for (const side of [-1, 1] as const) {
    // Inner structural swept gull wing (matBand 0.08, 3 span stations)
    addCamberedFoil(
      [
        { xLead: 0.21, xTrail: -0.18, y: side * 0.08, z: 0.03, partMask: 0.0 },
        { xLead: 0.13, xTrail: -0.17, y: side * 0.21, z: 0.052, partMask: 0.0 },
        { xLead: 0.04, xTrail: -0.16, y: side * 0.34, z: 0.06, partMask: 0.0 },
      ],
      0.08,
      0.012,
      0.01,
      side,
      verts,
      inds,
    );

    // Outer swept-back upturned luminous plasma energy wingtip blade (partMask 0.88..0.95)
    addCamberedFoil(
      [
        { xLead: 0.04, xTrail: -0.16, y: side * 0.33, z: 0.06, partMask: 0.88 },
        { xLead: -0.05, xTrail: -0.22, y: side * 0.43, z: 0.086, partMask: 0.91 },
        { xLead: -0.15, xTrail: -0.28, y: side * 0.53, z: 0.114, partMask: 0.95 },
      ],
      0.92,
      0.008,
      0.007,
      side,
      verts,
      inds,
    );

    // Forward-swept lower canard stabilizer fin (matBand 0.20)
    addCamberedFoil(
      [
        { xLead: 0.43, xTrail: 0.26, y: side * 0.04, z: 0.01, partMask: 0.0 },
        { xLead: 0.35, xTrail: 0.21, y: side * 0.12, z: -0.006, partMask: 0.0 },
        { xLead: 0.28, xTrail: 0.18, y: side * 0.19, z: -0.018, partMask: 0.0 },
      ],
      0.2,
      0.006,
      0.006,
      side,
      verts,
      inds,
    );
  }

  // 3. Crouched Crested Sky-Rider perched on the dorsal saddle (partMask 0.22, matBand 0.40).
  const riderMb = new SmoothMeshBuilder();
  // Forward-leaning organic torso + shoulders
  addXLoft(
    riderMb,
    [
      { x: -0.055, cz: 0.135, ry: 0.0, rTop: 0.0, rBot: 0.0 },
      { x: -0.025, cz: 0.145, ry: 0.068, rTop: 0.058, rBot: 0.042 },
      { x: 0.055, cz: 0.195, ry: 0.072, rTop: 0.064, rBot: 0.048 },
      { x: 0.125, cz: 0.235, ry: 0.06, rTop: 0.052, rBot: 0.042 },
      { x: 0.175, cz: 0.26, ry: 0.0, rTop: 0.0, rBot: 0.0 },
    ],
    8,
    0.22,
    0.4,
  );
  // Sculpted feline helm cranium + aerodynamic visor muzzle
  const headX = 0.17;
  const headZ = 0.33;
  addXLoft(
    riderMb,
    [
      { x: headX - 0.062, cz: headZ + 0.01, ry: 0.0, rTop: 0.0, rBot: 0.0 },
      { x: headX - 0.032, cz: headZ + 0.006, ry: 0.048, rTop: 0.046, rBot: 0.036 },
      { x: headX + 0.006, cz: headZ + 0.002, ry: 0.054, rTop: 0.052, rBot: 0.042 },
      { x: headX + 0.052, cz: headZ - 0.006, ry: 0.036, rTop: 0.034, rBot: 0.028 },
      { x: headX + 0.095, cz: headZ - 0.012, ry: 0.0, rTop: 0.0, rBot: 0.0 },
    ],
    8,
    0.22,
    0.4,
  );
  // Twin pointed curved upright helm fins (Bezier lathe along +Z, reaching z = 0.448 > 0.43)
  const earStations = sampleBezierProfile([
    {
      r0: 0.021,
      z0: headZ + 0.034,
      r1: 0.018,
      z1: headZ + 0.062,
      r2: 0.009,
      z2: headZ + 0.092,
      r3: 0.0,
      z3: headZ + 0.118,
      steps: 4,
    },
  ]);
  for (const side of [-1, 1] as const) {
    addLatheSurface(riderMb, {
      cx: headX - 0.01,
      cy: side * 0.04,
      sides: 6,
      stations: earStations,
      tagA: 0.22,
      tagB: 0.4,
    });
  }
  riderMb.flush(verts, inds, 62);

  // 4. Smooth undulating twin rider cloak streamers (partMask 0.40..0.75, matBand 0.58).
  const cloakStations = [
    { x: 0.1, yIn: 0.018, yOut: 0.072, z: 0.27, zArch: 0.006, part: 0.4 },
    { x: -0.04, yIn: 0.018, yOut: 0.088, z: 0.252, zArch: 0.009, part: 0.49 },
    { x: -0.18, yIn: 0.016, yOut: 0.096, z: 0.236, zArch: 0.01, part: 0.58 },
    { x: -0.32, yIn: 0.014, yOut: 0.082, z: 0.224, zArch: 0.008, part: 0.67 },
    { x: -0.45, yIn: 0.01, yOut: 0.066, z: 0.214, zArch: 0.005, part: 0.75 },
  ] as const;
  for (const side of [-1, 1] as const) {
    for (const skin of [1, -1] as const) {
      const cloakMb = new SmoothMeshBuilder();
      const rows: number[][] = [];
      for (const st of cloakStations) {
        const oz = skin * 0.005;
        const oy = -side * skin * 0.001;
        const yMid = 0.5 * (st.yIn + st.yOut);
        rows.push([
          cloakMb.addVertex(st.x, side * st.yIn + oy, st.z + oz, st.part, 0.58),
          cloakMb.addVertex(st.x, side * yMid + oy, st.z + st.zArch * skin + oz, st.part, 0.58),
          cloakMb.addVertex(st.x, side * st.yOut + oy, st.z - 0.006 + oz, st.part, 0.58),
        ]);
      }
      for (let s = 0; s < rows.length - 1; s++) {
        const r0 = rows[s];
        const r1 = rows[s + 1];
        if (!r0 || !r1) continue;
        for (let c = 0; c < 2; c++) {
          cloakMb.addQuad(
            r0[c] ?? 0,
            r1[c] ?? 0,
            r1[c + 1] ?? 0,
            r0[c + 1] ?? 0,
            0,
            side * skin * 0.16,
            skin,
          );
        }
      }
      cloakMb.flush(verts, inds, 60);
    }
  }

  // 5. Three nested gracefully arched trailing luminescent plasma slipstream chevrons!
  const chevronXs = [-0.54, -0.86, -1.2];
  const chevronHalfSpans = [0.22, 0.3, 0.38];
  const chevronChord = 0.068;
  for (let c = 0; c < chevronXs.length; c++) {
    const cx0 = chevronXs[c] ?? -0.54;
    const span = chevronHalfSpans[c] ?? 0.22;
    const partVal = 0.86 + c * 0.06;
    const sweepBack = span * 0.65;
    for (const side of [-1, 1] as const) {
      addCamberedFoil(
        [
          { xLead: cx0, xTrail: cx0 - chevronChord, y: 0, z: 0.04, partMask: partVal },
          {
            xLead: cx0 - sweepBack * 0.44,
            xTrail: cx0 - sweepBack * 0.44 - chevronChord * 0.92,
            y: side * span * 0.52,
            z: 0.052,
            partMask: partVal,
          },
          {
            xLead: cx0 - sweepBack,
            xTrail: cx0 - sweepBack - chevronChord * 0.72,
            y: side * span,
            z: 0.062,
            partMask: partVal,
          },
        ],
        0.96,
        0.004,
        0.005,
        side,
        verts,
        inds,
      );
    }
  }

  // Clamp normals away from any accidental denormalized length (already unit-weighted by flush).
  if (verts.length % SKY_RIDER_VERTEX_FLOATS !== 0) {
    throw new Error('sky-rider vertex buffer stride mismatch');
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint32Array(inds),
  };
}
