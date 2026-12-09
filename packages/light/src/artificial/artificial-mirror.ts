// Line-for-line float32 TypeScript mirror of `./artificial-wgsl.ts` using `Math.fround`
// and `@arcward/detmath`, verifying CPU vs WGSL agreement deterministically.

import { LIGHT_BLOCK_FLOATS, type LightSample } from '@arcward/core';
import { clamp, dcos, dsin, dsqrt } from '@arcward/detmath';

const f32 = Math.fround;
const ART_TWO_PI = f32(6.283185307179586);
const ART_SEG_FEATHER = f32(0.1);
const ART_AXIS_LO = f32(-0.35);
const ART_AXIS_HI = f32(0.45);
const ART_TRACK_LO = f32(-0.15);
const ART_TRACK_HI = f32(0.65);
const ART_DEAD_RAIL_EMBER = f32(0.08);

function fract32(x: number): number {
  const v = f32(x);
  return f32(v - Math.floor(v));
}

function smoothstep32(edge0: number, edge1: number, x: number): number {
  const t = f32(clamp(f32(f32(x - edge0) / f32(edge1 - edge0)), 0, 1));
  return f32(f32(t * t) * f32(3 - f32(2 * t)));
}

function artificialSegValueMirror(
  idx: number,
  deadMask: number,
  dimMask: number,
  dimGain: number,
): number {
  if (idx >= 0 && idx < 32) {
    if (((deadMask >>> idx) & 1) !== 0) return 0;
    if (((dimMask >>> idx) & 1) !== 0) return dimGain;
  }
  return 1;
}

export function artificialSegmentHealthMirror(
  sNorm: number,
  segCountF: number,
  deadMaskF: number,
  dimMaskF: number,
  dimGain: number,
): number {
  const segCount = Math.max(Math.round(segCountF), 1);
  const deadMask = Math.round(Math.max(deadMaskF, 0)) >>> 0;
  const dimMask = Math.round(Math.max(dimMaskF, 0)) >>> 0;
  const scaled = f32(fract32(sNorm) * f32(segCount));
  const idx = Math.floor(scaled) % segCount;
  const local = fract32(scaled);
  const cur = artificialSegValueMirror(idx, deadMask, dimMask, dimGain);

  if (local < ART_SEG_FEATHER) {
    const prevIdx = (idx + segCount - 1) % segCount;
    const prev = artificialSegValueMirror(prevIdx, deadMask, dimMask, dimGain);
    const t = smoothstep32(0, 1, f32(0.5 + f32(0.5 * f32(local / ART_SEG_FEATHER))));
    return f32(prev + f32(f32(cur - prev) * t));
  }
  if (local > f32(1 - ART_SEG_FEATHER)) {
    const nextIdx = (idx + 1) % segCount;
    const next = artificialSegValueMirror(nextIdx, deadMask, dimMask, dimGain);
    const t = smoothstep32(0, 1, f32(0.5 + f32(0.5 * f32(f32(1 - local) / ART_SEG_FEATHER))));
    return f32(next + f32(f32(cur - next) * t));
  }
  return cur;
}

/**
 * Mirrors `artificialLightSampleAtVec4` from `artificialLightWgsl` on the 16-float uniform
 * block packed by `artificialPackUniforms()`. Allocates only if `out` is omitted.
 */
export function sampleArtificialLightMirror(
  light: Float32Array,
  sNorm: number,
  uNorm: number,
  out: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 },
): LightSample {
  if (light.length < LIGHT_BLOCK_FLOATS) {
    throw new RangeError(`light buffer must have at least ${LIGHT_BLOCK_FLOATS} floats`);
  }
  const sn = f32(sNorm);
  const un = f32(uNorm);

  const halfWidthOverR = f32(light[2] ?? 0);
  const nightFloor = f32(light[3] ?? 0);

  const artKind = f32(light[4] ?? 0);
  const dayPhase = f32(light[5] ?? 0);
  const q = f32(light[7] ?? 0);

  const globalFlicker = f32(light[8] ?? 1);
  const segCountF = f32(Math.max(f32(light[9] ?? 1), 1));
  const deadMaskF = f32(light[10] ?? 0);
  const dimMaskF = f32(light[11] ?? 0);
  const dimGain = f32(light[12] ?? 1);

  if (artKind < 0.5) {
    const cycle = smoothstep32(
      ART_AXIS_LO,
      ART_AXIS_HI,
      f32(-f32(dcos(f32(ART_TWO_PI * dayPhase)))),
    );
    const segHealth = artificialSegmentHealthMirror(sn, segCountF, deadMaskF, dimMaskF, dimGain);
    const sunVisible = f32(clamp(f32(f32(cycle * segHealth) * globalFlicker), 0, 1));

    const invSeg = f32(1 / segCountF);
    const nLeft = artificialSegmentHealthMirror(
      fract32(f32(sn - invSeg)),
      segCountF,
      deadMaskF,
      dimMaskF,
      dimGain,
    );
    const nRight = artificialSegmentHealthMirror(
      fract32(f32(sn + invSeg)),
      segCountF,
      deadMaskF,
      dimMaskF,
      dimGain,
    );
    const spill = f32(f32(f32(f32(nLeft + nRight) * 0.5) * cycle) * globalFlicker);
    const skyLight = f32(
      nightFloor +
        f32(
          f32(1 - nightFloor) * f32(clamp(f32(f32(0.85 * sunVisible) + f32(0.15 * spill)), 0, 1)),
        ),
    );

    out.sunDirLocal[0] = 0;
    out.sunDirLocal[1] = 0;
    out.sunDirLocal[2] = 1;
    out.sunVisible = sunVisible;
    out.skyLight = skyLight;
    return out;
  }

  const localFrac = fract32(f32(dayPhase - sn));
  const delta = f32(f32(localFrac - 0.5) * ART_TWO_PI);
  const uOverR = f32(un * halfWidthOverR);
  const vx = f32(q * f32(dsin(delta)));
  const vy = f32(-uOverR);
  const vz = f32(1 - f32(q * f32(dcos(delta))));
  const vLen2 = f32(f32(vx * vx) + f32(vy * vy) + f32(vz * vz));

  const cosD = f32(dcos(delta));
  const beam = smoothstep32(ART_TRACK_LO, ART_TRACK_HI, cosD);
  const sunSNorm = fract32(f32(dayPhase + 0.5));
  const rawRailHealth = artificialSegmentHealthMirror(
    sunSNorm,
    segCountF,
    deadMaskF,
    dimMaskF,
    dimGain,
  );
  const railHealth = f32(ART_DEAD_RAIL_EMBER + f32(f32(1 - ART_DEAD_RAIL_EMBER) * rawRailHealth));
  const sunVisible = f32(clamp(f32(f32(beam * railHealth) * globalFlicker), 0, 1));

  const tw = f32(f32(smoothstep32(f32(-0.35), f32(0.35), cosD) * railHealth) * globalFlicker);
  const skyLight = f32(
    nightFloor +
      f32(f32(1 - nightFloor) * f32(clamp(f32(f32(0.75 * sunVisible) + f32(0.25 * tw)), 0, 1))),
  );

  if (vLen2 > 1e-12) {
    const invLen = f32(1 / f32(dsqrt(vLen2)));
    out.sunDirLocal[0] = f32(vx * invLen) + 0;
    out.sunDirLocal[1] = f32(vy * invLen) + 0;
    out.sunDirLocal[2] = f32(vz * invLen);
  } else {
    out.sunDirLocal[0] = 0;
    out.sunDirLocal[1] = 0;
    out.sunDirLocal[2] = 1;
  }
  out.sunVisible = sunVisible;
  out.skyLight = skyLight;
  return out;
}
