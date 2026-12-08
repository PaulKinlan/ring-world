// Pure TypeScript mirror of the screen-space contact shadow ray march (`contact.wgsl`).
// Used for small casters (grass blades, pebbles, rocks) near the camera at the hero tier
// (`docs/tasks/render-shadows.md`), filling in sub-texel occlusion under cascades.
import { linearDepthFromReversedZ, unprojectReversedZ } from '../wgsl/depth.ts';

// Core WebGPU guarantees `rgba8unorm` (unlike `r8unorm`) for write-only storage textures
// without requiring `texture-formats-tier1`; `.r` holds visibility in `[0, 1]`.
export const CONTACT_SHADOW_FORMAT: GPUTextureFormat = 'rgba8unorm';
export const CONTACT_STEPS = 12;
export const CONTACT_FADE_START_M = 30;
export const CONTACT_FADE_END_M = 45;
export const CONTACT_MIN_MARCH_M = 0.6;
export const CONTACT_MAX_MARCH_M = 1.8;
export const CONTACT_MARCH_DIST_SCALE = 0.12;

export interface ContactMarchParams {
  /** Normalized screen uv of the surface pixel, [0, 1] x [0, 1] (top-left origin). */
  uvX: number;
  uvY: number;
  /** Reversed-Z depth at `(uvX, uvY)` (1 at near plane, 0 at infinity). */
  depth: number;
  /** Unit surface normal in camera-relative local frame. */
  normalX: number;
  normalY: number;
  normalZ: number;
  /** Unit direction to the star in camera-relative local frame. */
  sunX: number;
  sunY: number;
  sunZ: number;
  /** Inverse framebuffer height (`1 / height`). */
  invHeight: number;
  /** Ray-step sub-phase in `(0, 1]` (e.g. 0.5 deterministic or interleaved gradient noise). */
  jitter: number;
  viewProj: ArrayLike<number>;
  invViewProj: ArrayLike<number>;
}

/** Samples reversed-Z depth at normalized uv in `[0, 1]^2`. */
export type DepthAtUv = (uvX: number, uvY: number) => number;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Traces a short screen-space ray towards the star over reversed-Z depth and returns direct
 * light visibility in `[0, 1]` (1 = lit, 0 = occluded). Identical to `traceContactShadow`
 * in `contact.wgsl`.
 */
export function traceContactShadow(p: ContactMarchParams, depthAtUv: DepthAtUv): number {
  if (p.depth <= 0 || p.sunZ <= 0) return 1;
  const ndotl = p.normalX * p.sunX + p.normalY * p.sunY + p.normalZ * p.sunZ;
  if (ndotl <= 0) return 1;

  const ndc0X = p.uvX * 2 - 1;
  const ndc0Y = 1 - p.uvY * 2;
  const pos = unprojectReversedZ(ndc0X, ndc0Y, p.depth, p.invViewProj);
  const dist = Math.hypot(pos[0], pos[1], pos[2]);
  if (dist >= CONTACT_FADE_END_M) return 1;

  const marchLen = clamp(dist * CONTACT_MARCH_DIST_SCALE, CONTACT_MIN_MARCH_M, CONTACT_MAX_MARCH_M);
  const normalBias = Math.max(0.015, dist * p.invHeight * 1.5);
  const thickness = Math.max(0.25, marchLen * 0.55);
  const minDepthBias = Math.max(0.012, dist * 0.002);

  const sx = pos[0] + p.normalX * normalBias;
  const sy = pos[1] + p.normalY * normalBias;
  const sz = pos[2] + p.normalZ * normalBias;
  const vp = p.viewProj;
  const distFade = 1 - smoothstep(CONTACT_FADE_START_M, CONTACT_FADE_END_M, dist);

  let occ = 0;
  for (let i = 0; i < CONTACT_STEPS; i++) {
    const tFrac = clamp((i + p.jitter) / CONTACT_STEPS, 0.02, 1);
    const t = tFrac * marchLen;
    const wx = sx + p.sunX * t;
    const wy = sy + p.sunY * t;
    const wz = sz + p.sunZ * t;

    const cx = (vp[0] ?? 0) * wx + (vp[4] ?? 0) * wy + (vp[8] ?? 0) * wz + (vp[12] ?? 0);
    const cy = (vp[1] ?? 0) * wx + (vp[5] ?? 0) * wy + (vp[9] ?? 0) * wz + (vp[13] ?? 0);
    const cz = (vp[2] ?? 0) * wx + (vp[6] ?? 0) * wy + (vp[10] ?? 0) * wz + (vp[14] ?? 0);
    const cw = (vp[3] ?? 0) * wx + (vp[7] ?? 0) * wy + (vp[11] ?? 0) * wz + (vp[15] ?? 0);
    if (cw <= 1e-5) break;

    const uvX = (cx / cw) * 0.5 + 0.5;
    const uvY = 0.5 - (cy / cw) * 0.5;
    if (uvX <= 0 || uvX >= 1 || uvY <= 0 || uvY >= 1) break;

    const sceneDepth = depthAtUv(uvX, uvY);
    if (sceneDepth <= 0) continue;

    const rayZ = linearDepthFromReversedZ(cz / cw);
    const sceneZ = linearDepthFromReversedZ(sceneDepth);
    const diff = rayZ - sceneZ;
    if (diff > minDepthBias && diff < thickness) {
      const rayFade = 1 - smoothstep(0.85, 1, tFrac);
      const edge = Math.max(Math.abs(uvX - 0.5), Math.abs(uvY - 0.5)) * 2;
      const edgeFade = 1 - smoothstep(0.85, 1, edge);
      const hit = rayFade * edgeFade * distFade;
      if (hit > occ) occ = hit;
      if (occ >= 0.999) break;
    }
  }
  return 1 - occ;
}
