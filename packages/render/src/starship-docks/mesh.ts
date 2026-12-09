// Procedural No Man's Sky-inspired octagonal starship landing pad with embedded foundation
// pedestal, illuminated deck touchdown ring & approach chevron, 4 corner landing pylons with
// glowing beacon crowns, and 4 stacked concentric holographic approach funnel rings.
// Local coordinates (+x/+y horizontal deck scaled by `radiusM`, +z up; skirt embeds to -0.45).
// Outward CW winding matching `SkyFlocksPass` / `SkyRidersPass` (`dot(cross(AB, AC), outward) > 0`,
// `frontFace: 'cw', cullMode: 'back'`). Zero `Math.random()`, < 48 KiB total VRAM.
import { STARSHIP_DOCK_VERTEX_FLOATS } from './placement.ts';

export interface StarshipDockMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

interface Builder {
  readonly verts: number[];
  readonly inds: number[];
}

// `zoneParam` encodes vertical/animation zone:
// - 0.00       : embedded structural pedestal skirt & octagonal metallic deck floor
// - 0.15       : illuminated inner deck touchdown ring & approach chevron inlays
// - 0.30       : 4 corner armored landing pylons + pulsing beacon crown lanterns
// - 0.55..1.00 : 4 stacked concentric holographic approach funnel rings (0.55 low -> 1.00 apex)
// `matBand` encodes shading material:
// - 0.04       : dark basalt-titanium pedestal foundation skirt
// - 0.14       : brushed titanium octagonal deck plating
// - 0.35       : self-lit deck touchdown ring & directional chevron inlays
// - 0.55       : glowing corner pylon beacon crowns
// - 0.88..0.98 : luminous concentric holographic approach funnel guide rings

function pushTri(
  b: Builder,
  ax: number,
  ay: number,
  az: number,
  aZone: number,
  bx: number,
  by: number,
  bz: number,
  bZone: number,
  cx: number,
  cy: number,
  cz: number,
  cZone: number,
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

  const base = b.verts.length / STARSHIP_DOCK_VERTEX_FLOATS;
  const d = nx * outX + ny * outY + nz * outZ;
  if (d >= 0) {
    b.verts.push(
      ax,
      ay,
      az,
      aZone,
      nx,
      ny,
      nz,
      matBand,
      bx,
      by,
      bz,
      bZone,
      nx,
      ny,
      nz,
      matBand,
      cx,
      cy,
      cz,
      cZone,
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
      aZone,
      -nx,
      -ny,
      -nz,
      matBand,
      cx,
      cy,
      cz,
      cZone,
      -nx,
      -ny,
      -nz,
      matBand,
      bx,
      by,
      bz,
      bZone,
      -nx,
      -ny,
      -nz,
      matBand,
    );
    b.inds.push(base, base + 1, base + 2);
  }
}

function pushQuad(
  b: Builder,
  ax: number,
  ay: number,
  az: number,
  aZone: number,
  bx: number,
  by: number,
  bz: number,
  bZone: number,
  cx: number,
  cy: number,
  cz: number,
  cZone: number,
  dx: number,
  dy: number,
  dz: number,
  dZone: number,
  matBand: number,
  outX: number,
  outY: number,
  outZ: number,
): void {
  pushTri(b, ax, ay, az, aZone, bx, by, bz, bZone, cx, cy, cz, cZone, matBand, outX, outY, outZ);
  pushTri(b, ax, ay, az, aZone, cx, cy, cz, cZone, dx, dy, dz, dZone, matBand, outX, outY, outZ);
}

function pushOctPrismSide(
  b: Builder,
  rBot: number,
  zBot: number,
  rTop: number,
  zTop: number,
  zone: number,
  matBand: number,
  doubleSided = false,
): void {
  const sides = 8;
  const phase = Math.PI / 8;
  for (let i = 0; i < sides; i++) {
    const a0 = phase + (i * Math.PI * 2) / sides;
    const a1 = phase + ((i + 1) * Math.PI * 2) / sides;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const midA = 0.5 * (a0 + a1);
    const ox = Math.cos(midA);
    const oy = Math.sin(midA);

    pushQuad(
      b,
      rBot * c0,
      rBot * s0,
      zBot,
      zone,
      rBot * c1,
      rBot * s1,
      zBot,
      zone,
      rTop * c1,
      rTop * s1,
      zTop,
      zone,
      rTop * c0,
      rTop * s0,
      zTop,
      zone,
      matBand,
      ox,
      oy,
      0.15,
    );
    if (doubleSided) {
      pushQuad(
        b,
        rBot * c1,
        rBot * s1,
        zBot,
        zone,
        rBot * c0,
        rBot * s0,
        zBot,
        zone,
        rTop * c0,
        rTop * s0,
        zTop,
        zone,
        rTop * c1,
        rTop * s1,
        zTop,
        zone,
        matBand,
        -ox,
        -oy,
        0.15,
      );
    }
  }
}

function pushOctRingDisk(
  b: Builder,
  rInner: number,
  rOuter: number,
  z: number,
  zone: number,
  matBand: number,
  doubleSided = false,
): void {
  const sides = 8;
  const phase = Math.PI / 8;
  for (let i = 0; i < sides; i++) {
    const a0 = phase + (i * Math.PI * 2) / sides;
    const a1 = phase + ((i + 1) * Math.PI * 2) / sides;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    pushQuad(
      b,
      rInner * c0,
      rInner * s0,
      z,
      zone,
      rOuter * c0,
      rOuter * s0,
      z,
      zone,
      rOuter * c1,
      rOuter * s1,
      z,
      zone,
      rInner * c1,
      rInner * s1,
      z,
      zone,
      matBand,
      0,
      0,
      1,
    );
    if (doubleSided) {
      pushQuad(
        b,
        rInner * c1,
        rInner * s1,
        z - 0.012,
        zone,
        rOuter * c1,
        rOuter * s1,
        z - 0.012,
        zone,
        rOuter * c0,
        rOuter * s0,
        z - 0.012,
        zone,
        rInner * c0,
        rInner * s0,
        z - 0.012,
        zone,
        matBand,
        0,
        0,
        -1,
      );
    }
  }
}

function pushPylonTower(b: Builder, cx: number, cy: number): void {
  const rBase = 0.078;
  const rTop = 0.048;
  const zBase = 0.02;
  const zTop = 0.36;
  const zCrown = 0.48;

  // 4-sided armored pylon shaft
  const angles = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
  for (let i = 0; i < 4; i++) {
    const a0 = (angles[i] as number) + Math.PI * 0.25;
    const a1 = (angles[(i + 1) % 4] as number) + Math.PI * 0.25;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const mid = 0.5 * (a0 + a1);
    const ox = Math.cos(mid);
    const oy = Math.sin(mid);
    pushQuad(
      b,
      cx + rBase * c0,
      cy + rBase * s0,
      zBase,
      0.3,
      cx + rBase * c1,
      cy + rBase * s1,
      zBase,
      0.3,
      cx + rTop * c1,
      cy + rTop * s1,
      zTop,
      0.3,
      cx + rTop * c0,
      cy + rTop * s0,
      zTop,
      0.3,
      0.04,
      ox,
      oy,
      0.1,
    );
    // Glowing diamond beacon lantern crown perched atop each pylon
    pushTri(
      b,
      cx,
      cy,
      zCrown,
      0.3,
      cx + rTop * c0,
      cy + rTop * s0,
      zTop,
      0.3,
      cx + rTop * c1,
      cy + rTop * s1,
      zTop,
      0.3,
      0.55,
      ox,
      oy,
      0.65,
    );
  }
}

/**
 * Builds one procedural No Man's Sky-inspired octagonal starship landing pad with embedded
 * slope-hugging skirt, illuminated touchdown circle & directional chevron, 4 glowing corner
 * pylons, and 4 concentric animated holographic approach funnel guide rings.
 */
export function buildStarshipDockMesh(): StarshipDockMesh {
  const b: Builder = { verts: [], inds: [] };

  // 1. Embedded tapered octagonal foundation skirt (-0.45 -> +0.02) & beveled deck rim.
  pushOctPrismSide(b, 1.18, -0.45, 1.04, 0.02, 0.0, 0.04, false);
  pushOctPrismSide(b, 1.04, 0.02, 0.96, 0.06, 0.0, 0.14, false);

  // Octagonal flat brushed-titanium landing deck cap (z = 0.06).
  const sides = 8;
  const phase = Math.PI / 8;
  for (let i = 0; i < sides; i++) {
    const a0 = phase + (i * Math.PI * 2) / sides;
    const a1 = phase + ((i + 1) * Math.PI * 2) / sides;
    pushTri(
      b,
      0,
      0,
      0.06,
      0.0,
      0.96 * Math.cos(a0),
      0.96 * Math.sin(a0),
      0.06,
      0.0,
      0.96 * Math.cos(a1),
      0.96 * Math.sin(a1),
      0.06,
      0.0,
      0.14,
      0,
      0,
      1,
    );
  }

  // 2. Illuminated octagonal deck touchdown ring (r = 0.62..0.74) & forward approach chevron.
  pushOctRingDisk(b, 0.62, 0.74, 0.072, 0.15, 0.35, false);
  pushOctRingDisk(b, 0.22, 0.29, 0.072, 0.15, 0.35, false);

  // Forward-pointing glowing directional docking chevron (+x axis) on deck center
  for (const side of [-1, 1] as const) {
    pushQuad(
      b,
      0.48,
      0,
      0.075,
      0.15,
      0.24,
      side * 0.28,
      0.075,
      0.15,
      0.15,
      side * 0.28,
      0.075,
      0.15,
      0.38,
      0,
      0.075,
      0.15,
      0.35,
      0,
      0,
      1,
    );
  }

  // 3. Four corner armored landing pylons with luminous diamond beacon crowns.
  const pylonAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
  for (const ang of pylonAngles) {
    pushPylonTower(b, Math.cos(ang) * 0.9, Math.sin(ang) * 0.9);
  }

  // 4. Four stacked concentric holographic approach funnel guide rings (expanding upward!).
  const holoRings: readonly { z: number; r: number; h: number; zone: number; band: number }[] = [
    { z: 0.48, r: 0.78, h: 0.095, zone: 0.55, band: 0.88 },
    { z: 1.08, r: 1.04, h: 0.105, zone: 0.7, band: 0.91 },
    { z: 1.78, r: 1.34, h: 0.115, zone: 0.85, band: 0.95 },
    { z: 2.58, r: 1.68, h: 0.125, zone: 1.0, band: 0.98 },
  ];
  for (const hr of holoRings) {
    // Double-sided glowing vertical holographic rim band (reads crisply from side & sky)
    pushOctPrismSide(b, hr.r, hr.z, hr.r + 0.04, hr.z + hr.h, hr.zone, hr.band, true);
    // Double-sided glowing horizontal holographic ledge (reads crisply looking straight down/up!)
    pushOctRingDisk(b, hr.r - 0.09, hr.r + 0.04, hr.z + hr.h, hr.zone, hr.band, true);
  }

  return {
    vertices: new Float32Array(b.verts),
    indices: new Uint32Array(b.inds),
  };
}
