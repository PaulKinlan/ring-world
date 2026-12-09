// Shared Hillaire atmosphere uniform buffer packer (256 bytes = 64 floats, zero allocations).
import { absS, type RingSpec } from '@arcward/core';
import { type createLightSample, lightAtInto, lightUniforms } from '@arcward/light';
import { ringFraction } from '../frame/view.ts';
import { skyVerticalTau } from '../sky/atmosphere.ts';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { clamp, type HifiAtmosParams, hifiAtmosParams, smoothstep } from './model.ts';
import { effectiveSkyVis } from './skylight.ts';
import type { HifiArtDials, HifiAtmosTierSettings } from './tiers.ts';

type LocalLightSample = ReturnType<typeof createLightSample>;

export const HIFI_ATMOS_UNIFORM_FLOATS = 64;
export const HIFI_ATMOS_UNIFORM_BYTES = HIFI_ATMOS_UNIFORM_FLOATS * 4; // 256

export interface PackedFrameLight {
  readonly camSNorm: number;
  readonly sunDir: [number, number, number];
  readonly sunVisible: number;
  readonly sunHorizonVis: number;
  readonly params: HifiAtmosParams;
}

/**
 * Computes camera-relative sun direction + slab constants in float64 and writes all 64 floats
 * of `HifiAtmosUniforms` into `out` with zero heap allocations on steady frames.
 */
export function packHifiAtmosUniforms(
  ring: RingSpec,
  dials: HifiArtDials,
  tier: HifiAtmosTierSettings,
  ts0: number,
  s: number,
  uMetres: number,
  hMetres: number,
  timeS: number,
  lightScratch: LocalLightSample,
  lightBlockOut: Float32Array,
  out: Float32Array,
): PackedFrameLight {
  const params = hifiAtmosParams(ring, dials);
  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const camSNorm = ringFraction(ts0, s, ring.circumferenceM);
  const effH = clampSkyBasinHeightM(ring, uMetres, hMetres);
  const eh = effH / R;
  const rc = 1 - eh;
  const airOverR = params.airThicknessM / R;
  const cAir = (airOverR - eh) * (2 - airOverR - eh);
  const u0Norm = uMetres / halfW;
  const u0OverR = uMetres / R;

  const camUClamped = clamp(uMetres, -halfW, halfW);
  const absCamS = absS({ ts0, s, u: uMetres, h: effH });
  lightAtInto(ring, absCamS, camUClamped, timeS, lightScratch);

  let sunDx = 0;
  let sunDy = 0;
  let sunDz = 1;
  if (ring.light.kind === 'squares') {
    const sy = -u0OverR;
    const sz = rc;
    const hyp = Math.hypot(sy, sz);
    if (Number.isFinite(hyp) && hyp > 1e-5) {
      const inv = 1 / hyp;
      sunDy = sy * inv;
      sunDz = sz * inv;
    }
  } else if (ring.light.kind === 'orbital') {
    const sd = lightScratch.sunDirLocal;
    const hyp = Math.hypot(sd[0], sd[1], sd[2]);
    if (Number.isFinite(hyp) && hyp > 1e-5) {
      const inv = 1 / hyp;
      sunDx = sd[0] * inv;
      sunDy = sd[1] * inv;
      sunDz = sd[2] * inv;
    }
  }

  const sunVisible = Number.isFinite(lightScratch.sunVisible)
    ? clamp(lightScratch.sunVisible, 0, 1)
    : 0;
  // On orbital rings, atmospheric scattering carries twilight smoothly across the horizon even
  // after direct surface illumination sets at sunDz = 0; on square rings, shadow plates modulate sky.
  const skyVis = effectiveSkyVis(ring, sunVisible);
  const sunHorizonVis = smoothstep(-0.12, 0.06, sunDz) * skyVis;
  const farVerticalTau = params.isVacuum ? 0 : skyVerticalTau(ring) * params.hazeScale;

  out[0] = params.airThicknessM;
  out[1] = params.rayScaleHeightM;
  out[2] = params.mieScaleHeightM;
  out[3] = params.ozoneCenterM;

  out[4] = params.ozoneHalfWidthM;
  out[5] = params.mieG;
  out[6] = params.archBrightness;
  out[7] = tier.froxelMaxDistM;

  out[8] = params.rayleighBeta[0];
  out[9] = params.rayleighBeta[1];
  out[10] = params.rayleighBeta[2];
  out[11] = params.mieScattering;

  out[12] = params.ozoneExtinction[0];
  out[13] = params.ozoneExtinction[1];
  out[14] = params.ozoneExtinction[2];
  out[15] = params.mieExtinction;

  out[16] = params.starRadiance[0];
  out[17] = params.starRadiance[1];
  out[18] = params.starRadiance[2];
  out[19] = sunHorizonVis;

  out[20] = sunDx;
  out[21] = sunDy;
  out[22] = sunDz;
  out[23] = sunVisible;

  out[24] = params.tintRGB[0];
  out[25] = params.tintRGB[1];
  out[26] = params.tintRGB[2];
  out[27] = effH;

  out[28] = camSNorm;
  out[29] = uMetres;
  out[30] = R;
  out[31] = ring.widthM;

  out[32] = params.groundAlbedo[0];
  out[33] = params.groundAlbedo[1];
  out[34] = params.groundAlbedo[2];
  out[35] = tier.froxelSlices;

  out[36] = tier.transmittanceSteps;
  out[37] = tier.msRaySteps;
  out[38] = tier.skyViewSteps;
  out[39] = tier.lightShafts ? 1 : 0;

  out[40] = farVerticalTau;
  out[41] = params.isVacuum ? 1 : 0;
  out[42] = eh;
  out[43] = rc;

  out[44] = airOverR;
  out[45] = cAir;
  out[46] = u0Norm;
  out[47] = u0OverR;

  lightUniforms(ring, timeS, lightBlockOut);
  for (let i = 0; i < 16; i++) {
    out[48 + i] = lightBlockOut[i] ?? 0;
  }

  return {
    camSNorm,
    sunDir: [sunDx, sunDy, sunDz],
    sunVisible,
    sunHorizonVis,
    params,
  };
}
