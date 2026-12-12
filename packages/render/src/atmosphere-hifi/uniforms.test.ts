// Node tests for `packHifiAtmosUniforms` under ?flags=cylinder-light-sources: off, or on a ring without sources, the 64 floats are the scheme's byte for byte; on a closed cylinder the sun direction, visibility, the air's light and the light block follow its own sources, so the near atmosphere is dark while the lamp is off whatever the base scheme's clock says.
import { LIGHT_BLOCK_FLOATS, type RingSpec } from '@arcward/core';
import {
  createLightSample,
  cylinderSourcesLightInto,
  LIGHT_KIND_CYLINDER_SOURCES,
} from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { skyPresetById, withLightKind } from '../sky/presets.ts';
import { DEFAULT_HIFI_ART_DIALS, HIFI_ATMOS_QUALITY_SETTINGS } from './tiers.ts';
import {
  HIFI_ATMOS_UNIFORM_FLOATS,
  type PackedFrameLight,
  packHifiAtmosUniforms,
} from './uniforms.ts';

const base = skyPresetById('orbital').spec;
const banded = buildOneillCylinderRingSpec(base, 'island-three-banded');
const lamp = buildOneillCylinderRingSpec(base, 'island-three');

interface Packed {
  out: Float32Array;
  block: Float32Array;
  packed: PackedFrameLight;
}

function pack(ring: RingSpec, sNorm: number, timeS: number, cylinderSources: boolean): Packed {
  const out = new Float32Array(HIFI_ATMOS_UNIFORM_FLOATS);
  const block = new Float32Array(LIGHT_BLOCK_FLOATS);
  const packed = packHifiAtmosUniforms(
    ring,
    DEFAULT_HIFI_ART_DIALS,
    HIFI_ATMOS_QUALITY_SETTINGS.hero,
    0,
    sNorm * ring.circumferenceM,
    0,
    2,
    timeS,
    createLightSample(),
    block,
    out,
    cylinderSources,
  );
  return { out, block, packed };
}

/** Game time at which the ring's first source is at day fraction `f`. */
function timeAt(ring: RingSpec, f: number): number {
  const src = ring.lightSources?.[0];
  if (!src) throw new Error('no sources');
  return (((f - src.phase) % 1) + 1) * src.dayLengthS;
}

describe('packHifiAtmosUniforms with cylinder light sources', () => {
  it('is the scheme byte for byte with the flag off, and on any ring without sources', () => {
    const rings: RingSpec[] = [
      base,
      withLightKind(base, 'artificial'),
      skyPresetById('great').spec,
      { ...base, lightSources: [] },
    ];
    for (const ring of rings) {
      for (const t of [0, 3_000, 41_000]) {
        const on = pack(ring, 0.2, t, true);
        const off = pack(ring, 0.2, t, false);
        expect(on.out).toEqual(off.out);
        expect(on.packed).toEqual(off.packed);
      }
    }
    // A closed cylinder with the flag off keeps its base scheme's block.
    expect(pack(lamp, 0.2, timeAt(lamp, 0), false).out[48]).not.toBe(LIGHT_KIND_CYLINDER_SOURCES);
  });

  it('leaves the air of a lamp-lit cylinder dark at lamp night and lit at lamp noon', () => {
    const night = pack(lamp, 0.3, timeAt(lamp, 0), true);
    expect(night.out[48]).toBe(LIGHT_KIND_CYLINDER_SOURCES);
    expect(night.block[0]).toBe(LIGHT_KIND_CYLINDER_SOURCES);
    // sun.w: no direct light; star.w (single scattering) down to the habitat's night floor.
    expect(night.out[23]).toBe(0);
    expect(night.packed.skyVis).toBeLessThanOrEqual(0.02 + 1e-9);
    expect(night.out[19]).toBeLessThanOrEqual(0.02 + 1e-9);
    const noon = pack(lamp, 0.3, timeAt(lamp, 0.5), true);
    expect([noon.out[20], noon.out[21], noon.out[22]]).toEqual([0, 0, 1]);
    expect(noon.out[23]).toBeCloseTo(1, 6);
    expect(noon.out[19]).toBeCloseTo(1, 6);
    // The base scheme (orbital, its own clock) alone would light the air at the lamp's night.
    expect(pack(lamp, 0.3, timeAt(lamp, 0), false).packed.skyVis).toBe(1);
  });

  it('takes the sun direction and visibility of a window-lit cylinder from its sources', () => {
    const sample = createLightSample();
    for (const f of [0.3, 0.45, 0.6]) {
      for (const sNorm of [0.05, 0.3, 0.55, 0.8]) {
        const t = timeAt(banded, f);
        const { out, packed } = pack(banded, sNorm, t, true);
        cylinderSourcesLightInto(banded.lightSources ?? [], banded.radiusM, sNorm, t, sample);
        expect(packed.sunDir[0]).toBeCloseTo(sample.sunDirLocal[0], 6);
        expect(packed.sunDir[2]).toBeCloseTo(sample.sunDirLocal[2], 6);
        expect(out[23]).toBeCloseTo(Math.min(Math.max(sample.sunVisible, 0), 1), 6);
        expect(packed.skyVis).toBeCloseTo(sample.skyLight, 6);
      }
    }
  });
});
