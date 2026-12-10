import { describe, expect, it } from 'vitest';
import {
  emptyAmbienceParams,
  mergeAmbienceParams,
  sanitizeAmbienceParams,
} from './ambience/params.ts';
import {
  computeFaunaActivityWeights,
  emptyFaunaAudioParams,
  faunaParamsFromWorldState,
  isFaunaAudioActive,
  mergeFaunaAudioParams,
  sanitizeFaunaAudioParams,
} from './fauna/types.ts';
import {
  advanceFootstepCadence,
  createFootstepCadence,
  emptyFootstepParams,
  mergeFootstepParams,
  sanitizeFootstepParams,
} from './footsteps/types.ts';
import {
  emptySoundscapeParams,
  mergeSoundscapeParams,
  sanitizeSoundscapeParams,
} from './soundscape/params.ts';
import { emptyStingParams, sanitizeStingParams } from './stings/types.ts';
import { emptyWeatherParams, mergeWeatherParams, sanitizeWeatherParams } from './weather/types.ts';

describe('@arcward/audio parameter sanitizers prototype & array safety', () => {
  it('ignores prototype-inherited fields and arrays across soundscape, ambience, footsteps, weather, and stings', () => {
    const sOut = sanitizeSoundscapeParams(
      Object.create({ windGain: 2, mono: true, rimProximity: 1 }),
      emptySoundscapeParams(),
    );
    expect(sOut.windGain).toBe(1);
    expect(sOut.mono).toBe(false);
    expect(sOut.rimProximity).toBe(0);
    mergeSoundscapeParams(sOut, Object.create({ mono: true, caveGain: 2 }));
    mergeSoundscapeParams(sOut, [] as never);
    expect(sOut.mono).toBe(false);
    expect(sOut.caveGain).toBe(1);

    const aOut = sanitizeAmbienceParams(
      Object.create({ waterGain: 2, mono: true }),
      emptyAmbienceParams(),
    );
    expect(aOut.waterGain).toBe(1);
    expect(aOut.mono).toBe(false);
    mergeAmbienceParams(aOut, Object.create({ shelter: 1, mono: true }));
    mergeAmbienceParams(aOut, [] as never);
    expect(aOut.shelter).toBe(0);
    expect(aOut.mono).toBe(false);

    const fOut = sanitizeFootstepParams(
      Object.create({ gain: 2, mono: true }),
      emptyFootstepParams(),
    );
    expect(fOut.gain).toBe(1);
    expect(fOut.mono).toBe(false);
    mergeFootstepParams(fOut, Object.create({ gain: 0, mono: true }));
    expect(fOut.gain).toBe(1);
    expect(
      advanceFootstepCadence([] as never, {
        dtS: 0.1,
        horizontalSpeedMps: 4,
        heightM: 0,
        grounded: true,
        material: 'grass',
      }),
    ).toBeNull();
    expect(advanceFootstepCadence(createFootstepCadence(), [] as never)).toBeNull();

    const wOut = sanitizeWeatherParams(
      Object.create({ rainIntensity: 1, mono: true }),
      emptyWeatherParams(),
    );
    expect(wOut.rainIntensity).toBe(0);
    expect(wOut.mono).toBe(false);
    mergeWeatherParams(wOut, Object.create({ rainGain: 2, mono: true }));
    expect(wOut.rainGain).toBe(1);

    const stOut = sanitizeStingParams(
      Object.create({ uiGain: 2, musicGain: 2, mono: true }),
      emptyStingParams(),
    );
    expect(stOut.uiGain).toBe(0.7);
    expect(stOut.musicGain).toBe(0.65);
    expect(stOut.mono).toBe(false);
    expect(sanitizeStingParams([] as never, stOut)).toBe(stOut);
  });

  it('guards fauna isFaunaAudioActive against Infinity/NaN, clamps non-finite world counts, and blocks prototype keys', () => {
    const fOut = sanitizeFaunaAudioParams(
      Object.create({ birdActivity: 1, mono: true }),
      emptyFaunaAudioParams(),
    );
    expect(fOut.birdActivity).toBe(0);
    expect(fOut.mono).toBe(false);
    mergeFaunaAudioParams(fOut, Object.create({ gliderActivity: 1, mono: true }));
    expect(fOut.gliderActivity).toBe(0);

    // Non-finite airDensity / heightM / submerged / array fail closed in isFaunaAudioActive.
    expect(
      isFaunaAudioActive({
        ...emptyFaunaAudioParams(),
        birdActivity: 0.9,
        airDensity: Number.POSITIVE_INFINITY,
      }),
    ).toBe(false);
    expect(
      isFaunaAudioActive({
        ...emptyFaunaAudioParams(),
        birdActivity: 0.9,
        heightM: Number.NaN,
      }),
    ).toBe(false);
    expect(
      isFaunaAudioActive({
        ...emptyFaunaAudioParams(),
        birdActivity: 0.9,
        submerged: Number.NaN,
      }),
    ).toBe(false);
    expect(isFaunaAudioActive([] as never)).toBe(false);
    expect(computeFaunaActivityWeights([] as never).envScale).toBe(0);

    // Non-finite gliderCount/grazerCount/burrowerCount and prototype keys do not spike activity.
    const fromWorld = faunaParamsFromWorldState({
      gliderCount: Number.POSITIVE_INFINITY,
      grazerCount: Number.POSITIVE_INFINITY,
      burrowerCount: Number.NaN,
    });
    expect(fromWorld.gliderActivity).toBe(0);
    expect(fromWorld.herdProximity).toBe(0);

    const fromProto = faunaParamsFromWorldState(Object.create({ gliderCount: 5, mono: true }));
    expect(fromProto.gliderActivity).toBe(0);
    expect(fromProto.mono).toBe(false);
  });
});
