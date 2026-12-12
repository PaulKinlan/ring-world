// Line-for-line TypeScript mirror of `./light-wgsl.ts` using float32 rounding (`Math.fround`)
// and `@arcward/detmath` so tests verify CPU vs WGSL agreement deterministically.

import { LIGHT_BLOCK_FLOATS, type LightSample } from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt } from '@arcward/detmath';
import { sampleArtificialLightMirror } from '../artificial/artificial-mirror.ts';
import { sampleCylinderSourcesBlock } from '../cylinder-sources/frame-light.ts';

const f32 = Math.fround;
const LIGHT_TWO_PI = f32(6.283185307179586);
const LIGHT_HALF_PI = f32(1.5707963267948966);

function fract32(x: number): number {
  const v = f32(x);
  return f32(v - Math.floor(v));
}

function smoothstep32(edge0: number, edge1: number, x: number): number {
  const span = f32(edge1 - edge0);
  if (!(span > 0)) return x >= edge1 ? 1 : 0;
  const t = f32(clamp(f32(f32(x - edge0) / span), 0, 1));
  return f32(f32(t * t) * f32(3 - f32(2 * t)));
}

function lightPlateEdgeAngleMirror(phi: number, pOverR: number): number {
  const p = f32(phi);
  if (p >= LIGHT_HALF_PI) return LIGHT_HALF_PI;
  if (p <= -LIGHT_HALF_PI) return -LIGHT_HALF_PI;
  const c = f32(dcos(p));
  if (c <= pOverR) return p >= 0 ? LIGHT_HALF_PI : -LIGHT_HALF_PI;
  return f32(datan2(f32(pOverR * f32(dsin(p))), f32(1 - f32(pOverR * c))));
}

/**
 * Mirrors `lightSampleAt(light, sNorm, uNorm)` from `lightWgsl` on the 16-float block
 * produced by `lightUniforms()`. Allocates only if `out` is omitted.
 */
export function sampleLightMirror(
  light: Float32Array,
  sNorm: number,
  uNorm: number,
  out: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 },
): LightSample {
  if (!light || light.length < LIGHT_BLOCK_FLOATS) {
    throw new RangeError(`light buffer must have at least ${LIGHT_BLOCK_FLOATS} floats`);
  }
  const target = out ?? { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
  const sn = f32(sNorm);
  const un = f32(uNorm);

  const kind = f32(light[0] ?? 0);
  const alpha = f32(Math.max(f32(light[1] ?? 0), f32(1e-6)));
  const halfWidthOverR = f32(light[2] ?? 0);
  const nightFloor = f32(light[3] ?? 0);

  // Scheme A: shadow squares (kind == 0)
  if (kind < 0.5) {
    const count = f32(light[4] ?? 0);
    const pOverR = f32(light[5] ?? 0);
    const halfLen = f32(light[6] ?? 0);
    const slotPhase0 = f32(light[7] ?? 0);
    const slotAngle = f32(light[8] ?? 0);
    const twilightHalf = f32(Math.max(f32(light[10] ?? 0), f32(1e-6)));

    const f = fract32(f32(slotPhase0 - f32(count * sn)));
    const signedSlot = f >= 0.5 ? f32(f - 1) : f;
    const delta = f32(signedSlot * slotAngle);

    const betaMinus = lightPlateEdgeAngleMirror(f32(delta - halfLen), pOverR);
    const betaPlus = lightPlateEdgeAngleMirror(f32(delta + halfLen), pOverR);

    const covered = f32(
      smoothstep32(-alpha, alpha, betaPlus) - smoothstep32(-alpha, alpha, betaMinus),
    );
    const sunVisible = f32(clamp(f32(1 - covered), 0, 1));

    const twCovered = f32(
      smoothstep32(-twilightHalf, twilightHalf, betaPlus) -
        smoothstep32(-twilightHalf, twilightHalf, betaMinus),
    );
    const twVisible = f32(clamp(f32(1 - twCovered), 0, 1));
    const skyLight = f32(
      nightFloor + f32(f32(1 - nightFloor) * f32(f32(0.7 * sunVisible) + f32(0.3 * twVisible))),
    );

    const uOverR = f32(un * halfWidthOverR);
    const invLen = f32(1 / f32(dsqrt(f32(1 + f32(uOverR * uOverR)))));
    target.sunDirLocal[0] = 0;
    target.sunDirLocal[1] = f32(-uOverR * invLen) + 0;
    target.sunDirLocal[2] = invLen;
    target.sunVisible = sunVisible;
    target.skyLight = skyLight;
    return target;
  }

  // Scheme B: orbital (kind == 1)
  if (kind < 1.5) {
    const cosTilt = f32(light[4] ?? 0);
    const sinTilt = f32(light[5] ?? 0);
    const spinPhaseRad = f32(light[6] ?? 0);
    const twilightLo = f32(light[8] ?? 0);
    const twilightHi = f32(Math.max(f32(light[9] ?? 0), f32(twilightLo + f32(1e-6))));

    const psi = f32(f32(LIGHT_TWO_PI * sn) + spinPhaseRad);
    const sx = f32(cosTilt * f32(dsin(psi)));
    const sy = sinTilt;
    const sz = f32(cosTilt * f32(dcos(psi)));

    const sunVisible = smoothstep32(-alpha, alpha, sz);
    const tw = smoothstep32(twilightLo, twilightHi, sz);
    const skyLight = f32(nightFloor + f32(f32(1 - nightFloor) * tw));

    target.sunDirLocal[0] = sx;
    target.sunDirLocal[1] = sy;
    target.sunDirLocal[2] = sz;
    target.sunVisible = sunVisible;
    target.skyLight = skyLight;
    return target;
  }

  // A closed cylinder's own sources (kind == 3): the nearest landing patch, as the WGSL branch.
  if (kind > 2.5) return sampleCylinderSourcesBlock(light, sNorm, target);

  // Scheme C: artificial light (kind == 2, axis-line and track-sun)
  return sampleArtificialLightMirror(light, sNorm, uNorm, target);
}
