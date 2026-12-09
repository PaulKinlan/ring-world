// Sculpted procedural 3D hero landmark meshes shared by HeroLandmarksPass (`?flags=hero-landmarks`):
//   0 = Builder Obelisk Monolith (~28-44 m tall stepped plinth + tapered octagonal spire + floating crown)
//   1 = Ringworld Transit Portal Arch (~24-38 m tall twin pylons + sculpted 16-segment ring aperture)
//   2 = Trailhead Waypoint Beacon Spire (~28-48 m tall buttressed plinth + gallery deck + zenith lantern)
//
// Coordinates are Z-up metres centered at (0, 0, 0) with bases embedded -2.0 m below ground so
// monuments seat firmly into sloped ridges with zero floating edges. All triangles are oriented
// strictly outward CW (matching FaunaPass `frontFace: 'cw', cullMode: 'back'`).
import {
  HERO_LANDMARK_VERTEX_FLOATS,
  type HeroLandmarkArchetype,
  type HeroLandmarkMeshRange,
} from './placement.ts';

export interface HeroLandmarkAtlas {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly ranges: readonly HeroLandmarkMeshRange[];
}

interface MeshBuilder {
  readonly verts: number[];
  readonly inds: number[];
}

function pushTri(
  mb: MeshBuilder,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  matZone: number,
  beaconEmit: number,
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
  // Matching FaunaPass (`frontFace: 'cw', cullMode: 'back'` in camera-tangent +s/+u/+h frame),
  // outward front-facing triangles satisfy `dot(cross(AB, AC), outward) > 0`.
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) return;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = mb.verts.length / HERO_LANDMARK_VERTEX_FLOATS;
  const dot = nx * outX + ny * outY + nz * outZ;
  if (dot >= 0) {
    mb.verts.push(
      ax,
      ay,
      az,
      matZone,
      nx,
      ny,
      nz,
      beaconEmit,
      bx,
      by,
      bz,
      matZone,
      nx,
      ny,
      nz,
      beaconEmit,
      cx,
      cy,
      cz,
      matZone,
      nx,
      ny,
      nz,
      beaconEmit,
    );
    mb.inds.push(base, base + 1, base + 2);
  } else {
    mb.verts.push(
      ax,
      ay,
      az,
      matZone,
      -nx,
      -ny,
      -nz,
      beaconEmit,
      cx,
      cy,
      cz,
      matZone,
      -nx,
      -ny,
      -nz,
      beaconEmit,
      bx,
      by,
      bz,
      matZone,
      -nx,
      -ny,
      -nz,
      beaconEmit,
    );
    mb.inds.push(base, base + 1, base + 2);
  }
}

function pushQuad(
  mb: MeshBuilder,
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
  matZone: number,
  beaconEmit: number,
  outX: number,
  outY: number,
  outZ: number,
): void {
  pushTri(mb, ax, ay, az, bx, by, bz, cx, cy, cz, matZone, beaconEmit, outX, outY, outZ);
  pushTri(mb, ax, ay, az, cx, cy, cz, dx, dy, dz, matZone, beaconEmit, outX, outY, outZ);
}

/** Appends a closed N-sided vertical tapered prism/frustum centered at (cx, cy). */
function addPrismZ(
  mb: MeshBuilder,
  cx: number,
  cy: number,
  z0: number,
  z1: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number,
  sides: number,
  phaseRad: number,
  matZone: number,
  beaconEmit: number,
  capBottom = true,
  capTop = true,
): void {
  const step = (Math.PI * 2) / sides;
  const zMid = (z0 + z1) * 0.5;
  for (let i = 0; i < sides; i++) {
    const a0 = phaseRad + i * step;
    const a1 = phaseRad + (i + 1) * step;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const x00 = cx + c0 * rx0;
    const y00 = cy + s0 * ry0;
    const x10 = cx + c1 * rx0;
    const y10 = cy + s1 * ry0;
    const x11 = cx + c1 * rx1;
    const y11 = cy + s1 * ry1;
    const x01 = cx + c0 * rx1;
    const y01 = cy + s0 * ry1;

    const midX = (x00 + x10 + x11 + x01) * 0.25 - cx;
    const midY = (y00 + y10 + y11 + y01) * 0.25 - cy;
    const midZ = (z0 + z1) * 0.5 - zMid;
    pushQuad(
      mb,
      x00,
      y00,
      z0,
      x01,
      y01,
      z1,
      x11,
      y11,
      z1,
      x10,
      y10,
      z0,
      matZone,
      beaconEmit,
      midX,
      midY,
      midZ,
    );

    if (capTop && rx1 > 1e-4 && ry1 > 1e-4) {
      pushTri(mb, cx, cy, z1, x11, y11, z1, x01, y01, z1, matZone, beaconEmit, 0, 0, 1);
    }
    if (capBottom && rx0 > 1e-4 && ry0 > 1e-4) {
      pushTri(mb, cx, cy, z0, x00, y00, z0, x10, y10, z0, matZone, beaconEmit, 0, 0, -1);
    }
  }
}

/** Appends a 6-face axis-aligned box centered at (cx, cy) spanning [z0, z1]. */
function addBox(
  mb: MeshBuilder,
  cx: number,
  cy: number,
  z0: number,
  z1: number,
  hx: number,
  hy: number,
  matZone: number,
  beaconEmit: number,
): void {
  const x0 = cx - hx;
  const x1 = cx + hx;
  const y0 = cy - hy;
  const y1 = cy + hy;
  pushQuad(mb, x1, y0, z0, x1, y0, z1, x1, y1, z1, x1, y1, z0, matZone, beaconEmit, 1, 0, 0);
  pushQuad(mb, x0, y1, z0, x0, y1, z1, x0, y0, z1, x0, y0, z0, matZone, beaconEmit, -1, 0, 0);
  pushQuad(mb, x1, y1, z0, x1, y1, z1, x0, y1, z1, x0, y1, z0, matZone, beaconEmit, 0, 1, 0);
  pushQuad(mb, x0, y0, z0, x0, y0, z1, x1, y0, z1, x1, y0, z0, matZone, beaconEmit, 0, -1, 0);
  pushQuad(mb, x0, y0, z1, x0, y1, z1, x1, y1, z1, x1, y0, z1, matZone, beaconEmit, 0, 0, 1);
  pushQuad(mb, x0, y1, z0, x0, y0, z0, x1, y0, z0, x1, y1, z0, matZone, beaconEmit, 0, 0, -1);
}

/** Archetype 0: Builder Obelisk Monolith (34 m nominal height, stepped plinth + glyph band + glowing crown). */
function buildMonolith(mb: MeshBuilder): void {
  // Grounded stepped octagonal stone foundation plinth (-2.0 m embed prevents floating on ridges).
  addPrismZ(mb, 0, 0, -2.0, 2.2, 6.4, 6.4, 5.6, 5.6, 8, Math.PI / 8, 0.0, 0.0);
  addPrismZ(mb, 0, 0, 2.2, 4.4, 4.8, 4.8, 4.2, 4.2, 8, Math.PI / 8, 0.0, 0.0);
  // Lower tapered hexagonal basalt shaft.
  addPrismZ(mb, 0, 0, 4.4, 15.5, 3.3, 3.3, 2.55, 2.55, 6, 0, 0.0, 0.0);
  // Recessed glowing Builder glyph band + metallic trim collars.
  addPrismZ(mb, 0, 0, 15.5, 16.4, 2.75, 2.75, 2.75, 2.75, 6, 0, 0.65, 0.0);
  addPrismZ(mb, 0, 0, 16.4, 17.8, 2.35, 2.35, 2.35, 2.35, 6, 0, 0.85, 0.72);
  addPrismZ(mb, 0, 0, 17.8, 18.6, 2.7, 2.7, 2.5, 2.5, 6, 0, 0.65, 0.0);
  // Upper tapered monolith shaft.
  addPrismZ(mb, 0, 0, 18.6, 29.0, 2.35, 2.35, 1.35, 1.35, 6, 0, 0.0, 0.0);
  // Chamfered alloy crown collar & floating beacon crystal pinnacle.
  addPrismZ(mb, 0, 0, 29.0, 30.4, 1.85, 1.85, 1.55, 1.55, 6, Math.PI / 6, 0.72, 0.0);
  addPrismZ(mb, 0, 0, 31.2, 33.4, 0.95, 0.95, 0.02, 0.02, 6, 0, 0.92, 1.0, false, false);
  addPrismZ(mb, 0, 0, 30.0, 31.2, 0.02, 0.02, 0.95, 0.95, 6, 0, 0.92, 1.0, false, false);
}

/** Archetype 1: Ringworld Transit Portal Arch (28 m span x 30 m tall twin pylons + sculpted ring + conduit). */
function buildPortalArch(mb: MeshBuilder): void {
  // Twin grounded stone base plinths & battered monolithic pylons along +-y.
  for (const side of [-1, 1] as const) {
    const py = side * 9.5;
    addBox(mb, 0, py, -2.0, 2.6, 4.4, 4.2, 0.0, 0.0);
    addPrismZ(mb, 0, py, 2.6, 17.5, 3.4, 3.2, 2.5, 2.2, 4, Math.PI / 4, 0.0, 0.0);
    // Metallic buttress cap collars.
    addBox(mb, 0, py, 16.5, 18.4, 3.0, 2.6, 0.7, 0.0);
    // Vertical pylon accent emitter strip facing inward toward portal center.
    addBox(mb, 0, py - side * 2.15, 4.0, 15.5, 0.55, 0.35, 0.85, 0.78);
  }

  // Sculpted 16-segment overhead portal ring arch (center at z = 16.5 m, outer radius = 12.2 m).
  const ringZ = 16.5;
  const rOuter = 12.0;
  const rInner = 8.4;
  const halfDepth = 2.1;
  const segs = 14;
  const aStart = -Math.PI * 0.14;
  const aEnd = Math.PI * 1.14;

  for (let i = 0; i < segs; i++) {
    const t0 = aStart + (i / segs) * (aEnd - aStart);
    const t1 = aStart + ((i + 1) / segs) * (aEnd - aStart);
    const c0 = Math.cos(t0);
    const s0 = Math.sin(t0);
    const c1 = Math.cos(t1);
    const s1 = Math.sin(t1);
    const midC = Math.cos((t0 + t1) * 0.5);
    const midS = Math.sin((t0 + t1) * 0.5);

    const oy0 = c0 * rOuter;
    const oz0 = ringZ + s0 * rOuter;
    const oy1 = c1 * rOuter;
    const oz1 = ringZ + s1 * rOuter;
    const iy0 = c0 * rInner;
    const iz0 = ringZ + s0 * rInner;
    const iy1 = c1 * rInner;
    const iz1 = ringZ + s1 * rInner;

    // Front (+x) and back (-x) stone arch faces.
    pushQuad(
      mb,
      halfDepth,
      iy0,
      iz0,
      halfDepth,
      oy0,
      oz0,
      halfDepth,
      oy1,
      oz1,
      halfDepth,
      iy1,
      iz1,
      0.0,
      0.0,
      1,
      0,
      0,
    );
    pushQuad(
      mb,
      -halfDepth,
      oy0,
      oz0,
      -halfDepth,
      iy0,
      iz0,
      -halfDepth,
      iy1,
      iz1,
      -halfDepth,
      oy1,
      oz1,
      0.0,
      0.0,
      -1,
      0,
      0,
    );
    // Outer stone crown rim.
    pushQuad(
      mb,
      -halfDepth,
      oy0,
      oz0,
      halfDepth,
      oy0,
      oz0,
      halfDepth,
      oy1,
      oz1,
      -halfDepth,
      oy1,
      oz1,
      0.65,
      0.0,
      0,
      midC,
      midS,
    );
    // Inner luminous energy-conduit ring face (glows gently at dusk/night).
    pushQuad(
      mb,
      halfDepth * 0.72,
      iy0,
      iz0,
      -halfDepth * 0.72,
      iy0,
      iz0,
      -halfDepth * 0.72,
      iy1,
      iz1,
      halfDepth * 0.72,
      iy1,
      iz1,
      0.9,
      1.0,
      0,
      -midC,
      -midS,
    );
  }
}

/** Archetype 2: Trailhead Waypoint Beacon Spire (36 m tall buttressed stone base + gallery deck + lantern mast). */
function buildBeaconSpire(mb: MeshBuilder): void {
  // Grounded hexagonal terrace plinth.
  addPrismZ(mb, 0, 0, -2.0, 2.8, 7.2, 7.2, 6.0, 6.0, 6, 0, 0.0, 0.0);
  // Central stone core tower.
  addPrismZ(mb, 0, 0, 2.8, 15.0, 3.2, 3.2, 2.1, 2.1, 6, Math.PI / 6, 0.0, 0.0);
  // Three radial stone/alloy buttress fins spaced 120 deg apart.
  for (let b = 0; b < 3; b++) {
    const ang = (b * Math.PI * 2) / 3;
    const bx = Math.cos(ang) * 3.8;
    const by = Math.sin(ang) * 3.8;
    addPrismZ(mb, bx, by, -1.5, 11.0, 1.65, 1.65, 0.55, 0.55, 4, ang + Math.PI / 4, 0.35, 0.0);
  }
  // Elevated metallic observation gallery deck.
  addPrismZ(mb, 0, 0, 15.0, 16.8, 4.4, 4.4, 4.8, 4.8, 8, Math.PI / 8, 0.7, 0.0);
  addPrismZ(mb, 0, 0, 16.8, 17.6, 4.8, 4.8, 3.0, 3.0, 8, Math.PI / 8, 0.68, 0.0);
  // Tapered alloy beacon mast rising to 33 m.
  addPrismZ(mb, 0, 0, 17.6, 32.5, 1.15, 1.15, 0.42, 0.42, 6, 0, 0.75, 0.0);
  // Cross-ring collar & soaring luminous twilight beacon lantern (32.5..36.5 m).
  addPrismZ(mb, 0, 0, 29.8, 30.8, 2.4, 2.4, 2.2, 2.2, 6, Math.PI / 6, 0.72, 0.0);
  addPrismZ(mb, 0, 0, 32.5, 34.4, 0.5, 0.5, 1.45, 1.45, 6, 0, 0.92, 1.0, false, false);
  addPrismZ(mb, 0, 0, 34.4, 36.8, 1.45, 1.45, 0.02, 0.02, 6, 0, 0.92, 1.0, false, false);
}

/** Builds all 3 hero landmark silhouettes packed into one shared GPU vertex & index atlas. */
export function buildAllHeroLandmarkMeshes(): HeroLandmarkAtlas {
  const mb: MeshBuilder = { verts: [], inds: [] };
  const ranges: HeroLandmarkMeshRange[] = [];

  const builders: readonly [HeroLandmarkArchetype, (b: MeshBuilder) => void][] = [
    [0, buildMonolith],
    [1, buildPortalArch],
    [2, buildBeaconSpire],
  ];

  for (const [archetype, fn] of builders) {
    const firstIndex = mb.inds.length;
    fn(mb);
    ranges.push({
      archetype,
      firstIndex,
      indexCount: mb.inds.length - firstIndex,
    });
  }

  return {
    vertices: new Float32Array(mb.verts),
    indices: new Uint32Array(mb.inds),
    ranges,
  };
}
