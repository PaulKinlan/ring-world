import { describe, expect, it, vi } from 'vitest';
import { emptyBuildingAudioParams } from './building/types.ts';
import { BuildingVoice } from './building/voice.ts';
import { DEFAULT_CHIME_PARAMS } from './chimes/params.ts';
import { ChimeVoice } from './chimes/voice.ts';
import { DEFAULT_CRAFT_AUDIO_PARAMS } from './craft/types.ts';
import { CraftAudioVoice } from './craft/voice.ts';
import { DEFAULT_ECHO_STONE_PARAMS } from './echo-stones/types.ts';
import { EchoStoneVoice } from './echo-stones/voice.ts';
import { DEFAULT_FAUNA_AUDIO_PARAMS, type FaunaAudioParams } from './fauna/types.ts';
import { FaunaVoice } from './fauna/voice.ts';
import {
  DEFAULT_FOOTSTEP_PARAMS,
  mergeFootstepParams,
  sanitizeFootstepParams,
} from './footsteps/types.ts';
import { FootstepVoice } from './footsteps/voice.ts';
import { sanitizeStingParams } from './stings/types.ts';
import { StingVoice } from './stings/voice.ts';
import {
  emptySurvivalAudioParams,
  type SurvivalAudioParams,
  sanitizeSurvivalAudioParams,
} from './survival/types.ts';
import { SurvivalVoice } from './survival/voice.ts';
import { sanitizeSystemSpaceAudioParams } from './system-space/types.ts';
import { SystemSpaceVoice } from './system-space/voice.ts';
import {
  DEFAULT_TRANSIT_AUDIO_PARAMS,
  mergeTransitAudioParams,
  sanitizeTransitAudioParams,
} from './transit/types.ts';
import { TransitVoice } from './transit/voice.ts';
import {
  DEFAULT_WEATHER_PARAMS,
  mergeWeatherParams,
  sanitizeWeatherParams,
} from './weather/types.ts';
import { WeatherVoice } from './weather/voice.ts';

function assertFiniteSamples(buf: Float32Array): void {
  for (let i = 0; i < buf.length; i++) {
    expect(Number.isFinite(buf[i])).toBe(true);
  }
}

describe('audio voice & sanitizer runtime guards (#1644)', () => {
  it('guards nullish/non-Float32Array buffers, nullish params, and NaN/Infinity inputs across all 11 voices', () => {
    const nullBuf = null as unknown as Float32Array;
    const badObj = {} as unknown as Float32Array;
    const left = new Float32Array(128);
    const right = new Float32Array(128);

    const bldgParams = emptyBuildingAudioParams();
    const bldg = new BuildingVoice(Number.NaN, 1, null as unknown as typeof bldgParams);
    expect(() => bldg.render(nullBuf, right, 128, bldgParams)).not.toThrow();
    expect(() => bldg.render(left, badObj, 128, bldgParams)).not.toThrow();
    bldg.render(left, right, 128, null as unknown as typeof bldgParams);
    assertFiniteSamples(left);

    const chime = new ChimeVoice(0, DEFAULT_CHIME_PARAMS);
    expect(() => chime.render(nullBuf, right, 128, DEFAULT_CHIME_PARAMS)).not.toThrow();
    expect(() => chime.render(left, badObj, 128, DEFAULT_CHIME_PARAMS)).not.toThrow();
    chime.render(left, right, 128, null as unknown as typeof DEFAULT_CHIME_PARAMS);
    assertFiniteSamples(left);

    const craft = new CraftAudioVoice(-48_000, DEFAULT_CRAFT_AUDIO_PARAMS);
    expect(() => craft.render(nullBuf, right, 128, DEFAULT_CRAFT_AUDIO_PARAMS)).not.toThrow();
    expect(() => craft.render(left, badObj, 128, DEFAULT_CRAFT_AUDIO_PARAMS)).not.toThrow();
    craft.render(left, right, 128, null as unknown as typeof DEFAULT_CRAFT_AUDIO_PARAMS);
    assertFiniteSamples(left);

    const echo = new EchoStoneVoice(Number.POSITIVE_INFINITY, DEFAULT_ECHO_STONE_PARAMS);
    expect(() => echo.render(nullBuf, right, 128, DEFAULT_ECHO_STONE_PARAMS)).not.toThrow();
    expect(() => echo.render(left, badObj, 128, DEFAULT_ECHO_STONE_PARAMS)).not.toThrow();
    echo.render(left, right, 128, null as unknown as typeof DEFAULT_ECHO_STONE_PARAMS);
    assertFiniteSamples(left);

    // Partial initialParams in FaunaVoice merges cleanly onto defaults without undefined fields.
    const partialFauna = { faunaDensity: 0.7, birdActivity: 0.6 } as unknown as FaunaAudioParams;
    const fauna = new FaunaVoice(48_000, 7, partialFauna);
    expect(() => fauna.render(nullBuf, right, 128, DEFAULT_FAUNA_AUDIO_PARAMS)).not.toThrow();
    expect(() => fauna.render(left, badObj, 128, DEFAULT_FAUNA_AUDIO_PARAMS)).not.toThrow();
    fauna.render(left, right, 128, null as unknown as FaunaAudioParams);
    assertFiniteSamples(left);

    const foot = new FootstepVoice(48_000, 1, DEFAULT_FOOTSTEP_PARAMS);
    expect(() => foot.render(nullBuf, right, 128, DEFAULT_FOOTSTEP_PARAMS)).not.toThrow();
    expect(() => foot.render(left, badObj, 128, DEFAULT_FOOTSTEP_PARAMS)).not.toThrow();
    foot.render(left, right, 128, null as unknown as typeof DEFAULT_FOOTSTEP_PARAMS);
    assertFiniteSamples(left);

    const sting = new StingVoice(48_000, 3);
    sting.trigger('discovery', { intensity: 0.8 });
    expect(() => sting.render(nullBuf, right, 128)).not.toThrow();
    expect(() => sting.render(left, badObj, 128)).not.toThrow();
    sting.render(left, right, 128, null as unknown as Record<string, never>);
    assertFiniteSamples(left);
    assertFiniteSamples(right);

    const survParams = emptySurvivalAudioParams();
    const surv = new SurvivalVoice(Number.NaN, 1, {
      ...survParams,
      airDensity: Number.NaN,
    } as SurvivalAudioParams);
    surv.trigger('visor-seal', Number.NaN, Number.POSITIVE_INFINITY, false);
    expect(() => surv.render(nullBuf, right, 128, survParams)).not.toThrow();
    expect(() => surv.render(left, badObj, 128, survParams)).not.toThrow();
    surv.render(left, null, 128, { ...survParams, pressurized: true });
    assertFiniteSamples(left);
    surv.render(left, right, 128, null as unknown as SurvivalAudioParams);
    assertFiniteSamples(left);
    assertFiniteSamples(right);

    const sys = new SystemSpaceVoice(48_000, 1, { active: true, cabinPressurized: true });
    expect(() => sys.render(nullBuf, right, 128)).not.toThrow();
    expect(() => sys.render(left, badObj, 128)).not.toThrow();
    sys.render(left, right, 128, null as unknown as Record<string, never>);
    assertFiniteSamples(left);

    const transit = new TransitVoice(48_000, 1, {
      ...DEFAULT_TRANSIT_AUDIO_PARAMS,
      active: true,
      riding: true,
    });
    expect(() => transit.render(nullBuf, right, 128, DEFAULT_TRANSIT_AUDIO_PARAMS)).not.toThrow();
    expect(() => transit.render(left, badObj, 128, DEFAULT_TRANSIT_AUDIO_PARAMS)).not.toThrow();
    transit.render(left, right, 128, null as unknown as typeof DEFAULT_TRANSIT_AUDIO_PARAMS);
    assertFiniteSamples(left);

    const weather = new WeatherVoice(48_000, 1, DEFAULT_WEATHER_PARAMS);
    expect(() => weather.render(nullBuf, right, 128, DEFAULT_WEATHER_PARAMS)).not.toThrow();
    expect(() => weather.render(left, badObj, 128, DEFAULT_WEATHER_PARAMS)).not.toThrow();
    weather.render(left, right, 128, null as unknown as typeof DEFAULT_WEATHER_PARAMS);
    assertFiniteSamples(left);
  });

  it('guards nullish/non-object patches in Footsteps, Stings, Survival, SystemSpace, Transit, and Weather sanitizers', () => {
    const f = sanitizeFootstepParams(null, { ...DEFAULT_FOOTSTEP_PARAMS });
    expect(f.airDensity).toBe(DEFAULT_FOOTSTEP_PARAMS.airDensity);
    expect(() => mergeFootstepParams(f, undefined)).not.toThrow();

    const st = sanitizeStingParams(null);
    expect(Number.isFinite(st.uiGain)).toBe(true);
    expect(Number.isFinite(st.musicGain)).toBe(true);

    const sv = sanitizeSurvivalAudioParams(null);
    expect(sv.airDensity).toBe(1.2);

    const sy = sanitizeSystemSpaceAudioParams(null);
    expect(Number.isFinite(sy.masterGain)).toBe(true);

    const tr = sanitizeTransitAudioParams(null);
    expect(tr.airDensity).toBe(DEFAULT_TRANSIT_AUDIO_PARAMS.airDensity);
    expect(() => mergeTransitAudioParams(tr, null)).not.toThrow();

    const w = sanitizeWeatherParams(null, { ...DEFAULT_WEATHER_PARAMS });
    expect(w.rainGain).toBe(DEFAULT_WEATHER_PARAMS.rainGain);
    expect(() => mergeWeatherParams(w, undefined)).not.toThrow();
  });

  it('decodes Chime WASM bytes cleanly via pure-JS fallback when globalThis.atob throws', async () => {
    vi.resetModules();
    vi.stubGlobal('atob', () => {
      throw new Error('atob disabled');
    });
    try {
      const mod = await import('./chimes/wasm/index.ts');
      expect(mod.isChimeWasmActive()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
