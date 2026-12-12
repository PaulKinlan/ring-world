import { clamp, lerp } from '@arcward/detmath';
import {
  type Frame3,
  norm3,
  orthonormalFrame,
  type TubeRing,
  TWO_PI,
  type Vec3,
  v3,
} from './geom.ts';

/** Compute deterministic azimuth phase for trunk root buttress flutes without consuming RNG draws. */
export function rootFlutePhase(r0: number, dir: Vec3, id: number): number {
  return (((r0 * 97.13 + dir.x * 53.7 + dir.z * 31.1 + id * 2.3999632) % TWO_PI) + TWO_PI) % TWO_PI;
}

/**
 * Build a rigid horizontal subterranean root-collar skirt ring below `y = 0` so `flareBase`
 * trunks remain embedded on steep slopes, convex ridges, and coarser clipmap LODs (#5432).
 */
export function buildSubterraneanRootSkirt(
  start: Vec3,
  frame: Frame3,
  r0: number,
  slope: number,
  flutePhase: number,
): TubeRing {
  const skirtDepth = Math.max(1.35, r0 * 2.85);
  const skirtFrame = orthonormalFrame(v3(0, 1, 0), frame.u);
  return {
    pos: v3(
      start.x - frame.dir.x * skirtDepth * 0.35,
      start.y - skirtDepth,
      start.z - frame.dir.z * skirtDepth * 0.35,
    ),
    dir: frame.dir,
    u: skirtFrame.u,
    v: skirtFrame.v,
    radius: Math.max(0.012, r0 * 1.48),
    slope,
    sway: 0,
    lockGround: false,
    fluteLobes: 4,
    fluteAmp: 0.26,
    flutePhase,
  };
}

/** Sample interpolated position and frame along branch rings, skipping any subterranean skirt ring. */
export function sampleRingsAboveGround(
  rings: readonly TubeRing[],
  t: number,
): { pos: Vec3; dir: Vec3; u: Vec3; v: Vec3; radius: number; sway: number } {
  const baseIdx = rings[0] && rings[0].pos.y < -1e-4 ? 1 : 0;
  const span = Math.max(1, rings.length - 1 - baseIdx);
  const scaled = clamp(t, 0, 1) * span;
  const i0 = baseIdx + Math.min(span - 1, Math.floor(scaled));
  const frac = scaled - (i0 - baseIdx);
  const a = rings[i0] as TubeRing;
  const b = rings[i0 + 1] as TubeRing;
  const pos = v3(
    lerp(a.pos.x, b.pos.x, frac),
    lerp(a.pos.y, b.pos.y, frac),
    lerp(a.pos.z, b.pos.z, frac),
  );
  const dir = norm3(
    v3(lerp(a.dir.x, b.dir.x, frac), lerp(a.dir.y, b.dir.y, frac), lerp(a.dir.z, b.dir.z, frac)),
  );
  const frame = orthonormalFrame(dir, a.u);
  return {
    pos,
    dir: frame.dir,
    u: frame.u,
    v: frame.v,
    radius: lerp(a.radius, b.radius, frac),
    sway: lerp(a.sway, b.sway, frac),
  };
}

/** Reduce rings cleanly for LOD 1 while retaining any subterranean root skirt and ground collar. */
export function thinRingsForLod1WithSkirt(rings: readonly TubeRing[]): TubeRing[] {
  if (rings[0] && rings[0].pos.y < -1e-4) {
    if (rings.length <= 4) return [...rings];
    const midIdx = 1 + Math.floor((rings.length - 2) / 2);
    return [
      rings[0] as TubeRing,
      rings[1] as TubeRing,
      rings[midIdx] as TubeRing,
      rings[rings.length - 1] as TubeRing,
    ];
  }
  if (rings.length <= 3) return [...rings];
  const midIdx = Math.floor((rings.length - 1) / 2);
  return [rings[0] as TubeRing, rings[midIdx] as TubeRing, rings[rings.length - 1] as TubeRing];
}
