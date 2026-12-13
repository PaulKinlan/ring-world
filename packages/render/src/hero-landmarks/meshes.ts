// Sculpted procedural 3D hero landmark meshes shared by HeroLandmarksPass (`?flags=hero-landmarks`):
//   0 = Builder Obelisk Monolith (~34 m stepped chamfered plinth + fluted beveled shaft + floating crown)
//   1 = Ringworld Transit Portal Arch (~28 m span x 30 m tall chamfered twin piers + smooth 24-seg arch)
//   2 = Trailhead Waypoint Beacon Spire (~37 m tall beveled plinth + curved tower + gallery + lantern dome)
//
// Coordinates are Z-up metres centered at (0, 0, 0) with bases embedded -2.0 m below ground so
// monuments seat firmly into sloped ridges with zero floating edges. Uses indexed vertex welding,
// crease-angle smooth normals, and strict outward CW winding (`dot(cross(AB, AC), outward) > 0`).
import {
  addChamferedPrismZ,
  addLatheSurface,
  SmoothMeshBuilder,
  sampleBezierProfile,
} from '../artifacts/lathe.ts';
import type { HeroLandmarkArchetype, HeroLandmarkMeshRange } from './placement.ts';

export interface HeroLandmarkAtlas {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly ranges: readonly HeroLandmarkMeshRange[];
}

function addBeveledBox(
  mb: SmoothMeshBuilder,
  cx: number,
  cy: number,
  z0: number,
  z1: number,
  hx: number,
  hy: number,
  matZone: number,
  beaconEmit: number,
  bevelFrac = 0.1,
): void {
  addChamferedPrismZ(mb, {
    cx,
    cy,
    z0,
    z1,
    rx0: hx * Math.SQRT2,
    ry0: hy * Math.SQRT2,
    rx1: hx * Math.SQRT2,
    ry1: hy * Math.SQRT2,
    sides: 4,
    phaseRad: Math.PI / 4,
    bevelZ: Math.min(0.28, (z1 - z0) * 0.14),
    bevelFrac,
    tagA: matZone,
    tagB: beaconEmit,
  });
}

/** Archetype 0: Builder Obelisk Monolith (steeped chamfered plinth + fluted beveled shaft + beacon crystal). */
function buildMonolith(verts: number[], inds: number[]): void {
  const mb = new SmoothMeshBuilder();

  // Grounded stepped octagonal stone plinths (-2.0 m embed prevents floating on sloped ridges).
  addChamferedPrismZ(mb, {
    z0: -2.0,
    z1: 2.2,
    rx0: 6.4,
    ry0: 6.4,
    rx1: 5.6,
    ry1: 5.6,
    sides: 8,
    phaseRad: Math.PI / 8,
    bevelZ: 0.42,
    bevelFrac: 0.07,
    tagA: 0.0,
    tagB: 0.0,
  });
  addChamferedPrismZ(mb, {
    z0: 2.2,
    z1: 4.4,
    rx0: 4.85,
    ry0: 4.85,
    rx1: 4.2,
    ry1: 4.2,
    sides: 8,
    phaseRad: Math.PI / 8,
    bevelZ: 0.32,
    bevelFrac: 0.07,
    tagA: 0.0,
    tagB: 0.0,
  });

  // Lower tapered fluted octagonal basalt shaft.
  addChamferedPrismZ(mb, {
    z0: 4.4,
    z1: 15.5,
    rx0: 3.35,
    ry0: 3.35,
    rx1: 2.55,
    ry1: 2.55,
    sides: 8,
    phaseRad: Math.PI / 8,
    bevelZ: 0.35,
    bevelFrac: 0.05,
    fluteDepth: 0.09,
    tagA: 0.0,
    tagB: 0.0,
  });

  // Recessed glowing Builder glyph band + turned alloy trim collars.
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      {
        r0: 2.6,
        z0: 15.5,
        r1: 2.86,
        z1: 15.65,
        r2: 2.86,
        z2: 16.25,
        r3: 2.65,
        z3: 16.4,
        steps: 2,
      },
    ]),
    tagA: 0.65,
    tagB: 0.0,
    capBottom: true,
    capTop: true,
  });
  addLatheSurface(mb, {
    sides: 16,
    stations: [
      { r: 2.38, z: 16.4 },
      { r: 2.32, z: 17.1 },
      { r: 2.38, z: 17.8 },
    ],
    tagA: 0.85,
    tagB: 0.72,
    capBottom: true,
    capTop: true,
  });
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      {
        r0: 2.68,
        z0: 17.8,
        r1: 2.82,
        z1: 17.95,
        r2: 2.68,
        z2: 18.45,
        r3: 2.45,
        z3: 18.6,
        steps: 2,
      },
    ]),
    tagA: 0.65,
    tagB: 0.0,
    capBottom: true,
    capTop: true,
  });

  // Upper fluted beveled monolith shaft.
  addChamferedPrismZ(mb, {
    z0: 18.6,
    z1: 29.0,
    rx0: 2.4,
    ry0: 2.4,
    rx1: 1.38,
    ry1: 1.38,
    sides: 8,
    phaseRad: Math.PI / 8,
    bevelZ: 0.32,
    bevelFrac: 0.05,
    fluteDepth: 0.09,
    tagA: 0.0,
    tagB: 0.0,
  });

  // Curved alloy crown collar & floating luminous teardrop crystal pinnacle.
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      {
        r0: 1.48,
        z0: 29.0,
        r1: 1.92,
        z1: 29.25,
        r2: 1.88,
        z2: 30.15,
        r3: 1.52,
        z3: 30.4,
        steps: 2,
      },
    ]),
    tagA: 0.72,
    tagB: 0.0,
    capBottom: true,
    capTop: true,
  });
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      {
        r0: 0.0,
        z0: 30.0,
        r1: 0.52,
        z1: 30.35,
        r2: 0.96,
        z2: 30.85,
        r3: 0.95,
        z3: 31.25,
        steps: 2,
      },
      { r0: 0.95, z0: 31.25, r1: 0.92, z1: 32.0, r2: 0.42, z2: 32.85, r3: 0.0, z3: 33.4, steps: 3 },
    ]),
    tagA: 0.92,
    tagB: 1.0,
    capBottom: false,
    capTop: false,
  });

  mb.flush(verts, inds, 48);
}

/** Sweeps an 8-point chamfered-bevel portal arch ring smoothly across 24 curved segments. */
function buildPortalArchAperture(mb: SmoothMeshBuilder): void {
  const ringZ = 16.5;
  const rOuter = 12.0;
  const rInner = 8.4;
  const halfDepth = 2.1;
  const chamferR = 0.46;
  const chamferX = 0.42;
  const segs = 24;
  const aStart = -Math.PI * 0.14;
  const aEnd = Math.PI * 1.14;

  // 8-point closed cross-section in (radialOffsetFromMid, depthX): beveled front/back/outer/inner faces.
  const secPts: readonly (readonly [number, number, number])[] = [
    [rOuter - chamferR, halfDepth, 0.0],
    [rOuter, halfDepth - chamferX, 0.65],
    [rOuter, -halfDepth + chamferX, 0.65],
    [rOuter - chamferR, -halfDepth, 0.0],
    [rInner + chamferR, -halfDepth, 0.0],
    [rInner, -halfDepth + chamferX, 0.65],
    [rInner, halfDepth - chamferX, 0.65],
    [rInner + chamferR, halfDepth, 0.0],
  ];

  const rings: number[][] = [];
  const conduitRings: number[][] = [];
  for (let s = 0; s <= segs; s++) {
    const theta = aStart + (s / segs) * (aEnd - aStart);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    const ring: number[] = [];
    for (let p = 0; p < secPts.length; p++) {
      const pt = secPts[p];
      if (!pt) continue;
      ring.push(mb.addVertex(pt[1], cosT * pt[0], ringZ + sinT * pt[0], pt[2], 0.0));
    }
    rings.push(ring);

    const rConduit = rInner - 0.04;
    const cFront = mb.addVertex(
      halfDepth * 0.7,
      cosT * rConduit,
      ringZ + sinT * rConduit,
      0.9,
      1.0,
    );
    const cBack = mb.addVertex(
      -halfDepth * 0.7,
      cosT * rConduit,
      ringZ + sinT * rConduit,
      0.9,
      1.0,
    );
    conduitRings.push([cFront, cBack]);
  }

  const rMid = (rOuter + rInner) * 0.5;
  for (let s = 0; s < segs; s++) {
    const theta = aStart + ((s + 0.5) / segs) * (aEnd - aStart);
    const cMid = Math.cos(theta);
    const sMid = Math.sin(theta);
    const r0 = rings[s];
    const r1 = rings[s + 1];
    if (!r0 || !r1) continue;

    for (let p = 0; p < secPts.length; p++) {
      const np = (p + 1) % secPts.length;
      const p0 = secPts[p];
      const p1 = secPts[np];
      if (!p0 || !p1) continue;
      const midR = (p0[0] + p1[0]) * 0.5 - rMid;
      const midX = (p0[1] + p1[1]) * 0.5;
      mb.addQuad(r0[p] ?? 0, r1[p] ?? 0, r1[np] ?? 0, r0[np] ?? 0, midX, cMid * midR, sMid * midR);
    }

    const cr0 = conduitRings[s];
    const cr1 = conduitRings[s + 1];
    if (cr0 && cr1) {
      mb.addQuad(cr0[0] ?? 0, cr0[1] ?? 0, cr1[1] ?? 0, cr1[0] ?? 0, 0, -cMid, -sMid);
    }
  }

  // Cap start and end cross-sections inside pylons.
  const capRing = (ring: number[], tangentDir: number, theta: number) => {
    const center = mb.addVertex(
      0,
      Math.cos(theta) * rMid,
      ringZ + Math.sin(theta) * rMid,
      0.0,
      0.0,
    );
    const hx = 0;
    const hy = -Math.sin(theta) * tangentDir;
    const hz = Math.cos(theta) * tangentDir;
    for (let p = 0; p < ring.length; p++) {
      const np = (p + 1) % ring.length;
      mb.addTri(center, ring[p] ?? 0, ring[np] ?? 0, hx, hy, hz);
    }
  };
  const firstRing = rings[0];
  const lastRing = rings[rings.length - 1];
  if (firstRing) capRing(firstRing, -1, aStart);
  if (lastRing) capRing(lastRing, 1, aEnd);
}

/** Archetype 1: Ringworld Transit Portal Arch (twin beveled piers + smooth 24-seg chamfered ring). */
function buildPortalArch(verts: number[], inds: number[]): void {
  const mb = new SmoothMeshBuilder();

  for (const side of [-1, 1] as const) {
    const py = side * 9.5;
    addBeveledBox(mb, 0, py, -2.0, 2.6, 4.4, 4.2, 0.0, 0.0, 0.08);
    addChamferedPrismZ(mb, {
      cx: 0,
      cy: py,
      z0: 2.6,
      z1: 17.5,
      rx0: 3.45,
      ry0: 3.25,
      rx1: 2.55,
      ry1: 2.25,
      sides: 8,
      phaseRad: Math.PI / 8,
      bevelZ: 0.35,
      bevelFrac: 0.06,
      tagA: 0.0,
      tagB: 0.0,
    });
    addBeveledBox(mb, 0, py, 16.5, 18.4, 3.0, 2.6, 0.7, 0.0, 0.12);
    addBeveledBox(mb, 0, py - side * 2.15, 4.0, 15.5, 0.55, 0.35, 0.85, 0.78, 0.15);
  }

  buildPortalArchAperture(mb);
  mb.flush(verts, inds, 46);
}

/** Archetype 2: Trailhead Waypoint Beacon Spire (beveled plinth + Bezier tower + lantern dome). */
function buildBeaconSpire(verts: number[], inds: number[]): void {
  const mb = new SmoothMeshBuilder();

  // Grounded 12-sided beveled stone terrace plinth (-2.0 m embed).
  addChamferedPrismZ(mb, {
    z0: -2.0,
    z1: 2.8,
    rx0: 7.2,
    ry0: 7.2,
    rx1: 6.0,
    ry1: 6.0,
    sides: 12,
    bevelZ: 0.45,
    bevelFrac: 0.07,
    tagA: 0.0,
    tagB: 0.0,
  });

  // Smooth 16-segment Bezier concave central stone core tower.
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      { r0: 3.35, z0: 2.8, r1: 2.75, z1: 6.2, r2: 2.28, z2: 11.2, r3: 2.1, z3: 15.0, steps: 4 },
    ]),
    tagA: 0.0,
    tagB: 0.0,
    capBottom: true,
    capTop: true,
  });

  // Three beveled stone/alloy buttress fins spaced 120 deg apart.
  for (let b = 0; b < 3; b++) {
    const ang = (b * Math.PI * 2) / 3;
    addChamferedPrismZ(mb, {
      cx: Math.cos(ang) * 3.8,
      cy: Math.sin(ang) * 3.8,
      z0: -1.5,
      z1: 11.0,
      rx0: 1.65,
      ry0: 1.65,
      rx1: 0.58,
      ry1: 0.58,
      sides: 6,
      phaseRad: ang,
      bevelZ: 0.35,
      bevelFrac: 0.08,
      tagA: 0.35,
      tagB: 0.0,
    });
  }

  // Smooth 16-segment turned alloy observation gallery deck.
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      {
        r0: 2.35,
        z0: 14.9,
        r1: 3.45,
        z1: 15.1,
        r2: 4.65,
        z2: 15.6,
        r3: 4.8,
        z3: 16.5,
        steps: 2,
        creaseEnd: true,
      },
      {
        r0: 4.8,
        z0: 16.5,
        r1: 4.82,
        z1: 16.95,
        r2: 4.0,
        z2: 17.45,
        r3: 2.95,
        z3: 17.65,
        steps: 2,
      },
    ]),
    tagA: 0.7,
    tagB: 0.0,
    capBottom: true,
    capTop: true,
  });

  // Smooth 16-segment curved tapered alloy mast & cross-ring collar.
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      { r0: 1.18, z0: 17.6, r1: 0.88, z1: 21.8, r2: 0.58, z2: 27.6, r3: 0.44, z3: 32.5, steps: 3 },
    ]),
    tagA: 0.75,
    tagB: 0.0,
    capBottom: true,
    capTop: true,
  });
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      {
        r0: 1.35,
        z0: 29.75,
        r1: 2.48,
        z1: 29.85,
        r2: 2.42,
        z2: 30.7,
        r3: 1.3,
        z3: 30.85,
        steps: 2,
      },
    ]),
    tagA: 0.72,
    tagB: 0.0,
    capBottom: true,
    capTop: true,
  });

  // Curved 16-segment luminous twilight beacon lantern dome (32.5..36.8 m).
  addLatheSurface(mb, {
    sides: 16,
    stations: sampleBezierProfile([
      { r0: 0.52, z0: 32.5, r1: 1.28, z1: 33.1, r2: 1.56, z2: 33.9, r3: 1.48, z3: 34.6, steps: 2 },
      { r0: 1.48, z0: 34.6, r1: 1.35, z1: 35.45, r2: 0.65, z2: 36.4, r3: 0.0, z3: 36.8, steps: 3 },
    ]),
    tagA: 0.92,
    tagB: 1.0,
    capBottom: true,
    capTop: false,
  });

  mb.flush(verts, inds, 50);
}

/** Builds all 3 hero landmark silhouettes packed into one shared GPU vertex & index atlas. */
export function buildAllHeroLandmarkMeshes(): HeroLandmarkAtlas {
  const verts: number[] = [];
  const inds: number[] = [];
  const ranges: HeroLandmarkMeshRange[] = [];

  const builders: readonly [HeroLandmarkArchetype, (v: number[], i: number[]) => void][] = [
    [0, buildMonolith],
    [1, buildPortalArch],
    [2, buildBeaconSpire],
  ];

  for (const [archetype, fn] of builders) {
    const firstIndex = inds.length;
    fn(verts, inds);
    ranges.push({
      archetype,
      firstIndex,
      indexCount: inds.length - firstIndex,
    });
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint32Array(inds),
    ranges,
  };
}
