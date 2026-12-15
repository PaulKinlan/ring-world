import { createLightSample, hasCylinderLightSources, timeForDayFraction } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { SKY_PRESETS } from '../sky/presets.ts';
import {
  deriveCloudClimate,
  parseCloudsWorkbenchQuery,
  resolveCloudsCameraOverrides,
} from './climate.ts';
import {
  CLOUDS_WORKBENCH_PRESETS,
  cloudsWorkbenchPresetById,
  GREAT_RING_PENUMBRA_T,
  GREAT_RING_UMBRA_T,
} from './climate-presets.ts';

/** Light the workbench sees at `s = 100 m` for day fraction `t` (workbench resolves time at `s = 0`). */
function sunVisibleAt(t: number): number {
  const ring = cloudsWorkbenchPresetById('great').spec;
  const sample = createLightSample();
  frameLightAtInto(ring, 100, 0, timeForDayFraction(ring, 0, t), sample, false);
  return sample.sunVisible;
}

describe('clouds workbench climate presets (#6533)', () => {
  it('keeps every open sky preset and adds a lamp-lit closed Island Three cylinder', () => {
    const ids = CLOUDS_WORKBENCH_PRESETS.map((p) => p.id);
    for (const p of SKY_PRESETS) expect(ids).toContain(p.id);
    expect(ids).toContain('island-three');
    expect(new Set(ids).size).toBe(ids.length);

    const cyl = cloudsWorkbenchPresetById('island-three').spec;
    expect(cyl.ends).toBe('caps');
    expect(hasCylinderLightSources(cyl)).toBe(true);
    expect(cyl.radiusM).toBeGreaterThan(0);

    // Open presets are passed through untouched.
    const tuned = SKY_PRESETS.find((p) => p.id === 'tuned');
    expect(cloudsWorkbenchPresetById('tuned').spec).toBe(tuned?.spec);
  });

  it('falls back to the tuned ring for unknown, empty or missing ids', () => {
    for (const id of ['nope', '', null, undefined, '__proto__']) {
      expect(cloudsWorkbenchPresetById(id).id).toBe('tuned');
    }
  });

  it('drives the source-cylinder regime on the cylinder preset with the deck under the axis', () => {
    const cyl = cloudsWorkbenchPresetById('island-three').spec;
    const out = deriveCloudClimate({
      ring: cyl,
      absSM: 100,
      uM: 0,
      timeS: 4_000,
      groundHeightM: 30,
      mode: 'auto',
    });
    expect(out.isCylinderSource).toBe(true);
    expect(out.regime).toBe('source-cylinder');
    expect(out.layer.topM).toBeLessThanOrEqual(cyl.radiusM * 0.5 + 1e-3);
    expect(out.layer.baseM).toBeLessThan(out.layer.topM);
  });

  it('names great-ring day fractions that land in plate penumbra and umbra (dawn/noon/dusk stay lit)', () => {
    for (const lit of [0.27, 0.5, 0.73]) expect(sunVisibleAt(lit)).toBeGreaterThan(0.99);
    const pen = sunVisibleAt(GREAT_RING_PENUMBRA_T);
    expect(pen).toBeGreaterThan(0.1);
    expect(pen).toBeLessThan(0.9);
    expect(sunVisibleAt(GREAT_RING_UMBRA_T)).toBeLessThan(0.05);

    expect(resolveCloudsCameraOverrides('crossing').timeFrac).toBe(GREAT_RING_PENUMBRA_T);
    expect(resolveCloudsCameraOverrides('umbra').timeFrac).toBe(GREAT_RING_UMBRA_T);
    expect(parseCloudsWorkbenchQuery(new URLSearchParams('cam=umbra')).cameraPreset).toBe('umbra');

    const ring = cloudsWorkbenchPresetById('great').spec;
    const atT = (t: number) =>
      deriveCloudClimate({
        ring,
        absSM: 100,
        uM: 0,
        timeS: timeForDayFraction(ring, 0, t),
        mode: 'plate-crossing',
      });
    const noon = atT(0.5);
    const penumbra = atT(GREAT_RING_PENUMBRA_T);
    const umbra = atT(GREAT_RING_UMBRA_T);
    expect(penumbra.regime).toBe('plate-crossing');
    expect(penumbra.skyShadeSync).toBeGreaterThan(noon.skyShadeSync);
    expect(umbra.skyShadeSync).toBeGreaterThan(0.9);
  });
});
