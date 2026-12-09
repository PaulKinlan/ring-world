import { type LightSample, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, dcos, floorMod } from '@arcward/detmath';
import {
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
} from '@arcward/light';

export type SundialPresetId = 'live' | 'great' | 'small' | 'bishop';

export type SolarPhase = 'UMBRA' | 'DAWN' | 'DAYLIGHT' | 'DUSK';

export interface SundialInput {
  readonly spec?: RingSpec;
  readonly pos?: RingPos;
  readonly timeS?: number;
  readonly scrubOffsetS?: number;
  readonly presetId?: SundialPresetId;
}

export interface SundialSample {
  readonly presetId: SundialPresetId;
  readonly presetLabel: string;
  readonly lightKind: RingSpec['light']['kind'];
  readonly dayLengthS: number;
  readonly duskDurationS: number;
  readonly dayFraction: number;
  readonly simTimeS: number;
  readonly localClockLabel: string;
  readonly phase: SolarPhase;
  readonly sunVisible: number;
  readonly skyLight: number;
  readonly plateIndex: number | null;
  readonly plateCount: number;
  readonly transitAngleDeg: number;
  readonly nextTransitionLabel: 'Dawn' | 'Dusk' | 'Umbra';
  readonly nextTransitionS: number;
  readonly irradianceWm2: number;
  readonly archTwilightLux: number;
}

export interface SundialPrefs {
  readonly presetId: SundialPresetId;
  readonly scrubOffsetS: number;
}

export const SHADOW_SUNDIAL_STORAGE_KEY = 'arcward.shadow-sundial.v1';
const SOLAR_CONSTANT_WM2 = 1361;
const TWO_PI = 2 * Math.PI;

function makePresetSpec(id: 'great' | 'small' | 'bishop'): RingSpec {
  if (id === 'great') {
    return {
      gen: 'preset',
      name: 'Great Ring',
      seed: 1n,
      ringClass: 'great',
      radiusM: 153_000_000_000,
      widthM: 1_600_000_000,
      circumferenceM: TWO_PI * 153_000_000_000,
      gravityG: 1,
      spinMps: 1_225_000,
      rotationS: 784_757,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 0.98, 0.94],
        angularRadiusRad: 0.0046,
      },
      light: {
        kind: 'squares',
        plates: {
          count: 20,
          plateRadiusM: 32_130_000_000,
          angularLength: Math.PI / 20,
          periodS: 20 * 108_000,
          phase: 0,
        },
      },
      oceanFraction: 0.5,
      atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
      condition: 'pristine',
      rimWallHeightM: 102_000,
    };
  }
  if (id === 'small') {
    return {
      gen: 'preset',
      name: 'Small Ring',
      seed: 2n,
      ringClass: 'small',
      radiusM: 5_000_000,
      widthM: 320_000,
      circumferenceM: TWO_PI * 5_000_000,
      gravityG: 1,
      spinMps: 7_000,
      rotationS: 4_500,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 0.98, 0.94],
        angularRadiusRad: 0.0046,
      },
      light: {
        kind: 'orbital',
        orbit: { tiltRad: 0.35, dayLengthS: 4_500, phase: 0 },
      },
      oceanFraction: 0.45,
      atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
      condition: 'pristine',
      rimWallHeightM: 102_000,
    };
  }
  return {
    gen: 'preset',
    name: 'Bishop Ring',
    seed: 3n,
    ringClass: 'bishop',
    radiusM: 1_000_000,
    widthM: 500_000,
    circumferenceM: TWO_PI * 1_000_000,
    gravityG: 1,
    spinMps: 3_130,
    rotationS: 2_004,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: {
      kind: 'orbital',
      orbit: { tiltRad: 0.4, dayLengthS: 2_004, phase: 0 },
    },
    oceanFraction: 0.35,
    atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.22 },
    condition: 'pristine',
    rimWallHeightM: 102_000,
  };
}

const PRESET_SPECS: Record<Exclude<SundialPresetId, 'live'>, RingSpec> = {
  great: makePresetSpec('great'),
  small: makePresetSpec('small'),
  bishop: makePresetSpec('bishop'),
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function resolveSundialSpec(presetId: SundialPresetId, liveSpec?: RingSpec): RingSpec {
  if (presetId !== 'live') {
    return PRESET_SPECS[presetId];
  }
  return liveSpec ?? PRESET_SPECS.great;
}

function formatSolarClock(dayFraction: number): string {
  const totalMinutes = Math.trunc(clamp(dayFraction, 0, 0.99999) * 1440);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Samples local Ringworld solar clock, Shadow-Square transit angle, countdown to
 * next twilight/umbra transition, direct solar W/m², and Arch-reflected twilight lux.
 */
export function sampleShadowSundial(input: SundialInput, reusableOut?: LightSample): SundialSample {
  const presetId: SundialPresetId = input.presetId ?? 'live';
  const spec = resolveSundialSpec(presetId, input.spec);
  const circM =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : PRESET_SPECS.great.circumferenceM;

  const pos = input.pos
    ? normalisePos(
        {
          ts0: Number.isFinite(input.pos.ts0) ? Number.parseInt(String(input.pos.ts0), 10) || 0 : 0,
          s: finiteOr(input.pos.s, 0),
          u: finiteOr(input.pos.u, 0),
          h: finiteOr(input.pos.h, 0),
        },
        circM,
      )
    : { ts0: 0, s: 0, u: 0, h: 0 };

  const absS = normZero(pos.ts0 * 262_144 + pos.s);
  const simTimeS = normZero(finiteOr(input.timeS, 0) + finiteOr(input.scrubOffsetS, 0));

  const dayS = normZero(dayLengthS(spec));
  const duskS = normZero(duskDurationS(spec));
  const dayFraction = normZero(clamp(dayFractionAt(spec, absS, simTimeS), 0, 1));

  const out = reusableOut ?? createLightSample();
  lightAtInto(spec, absS, pos.u, simTimeS, out);
  const sunVisible = normZero(clamp(out.sunVisible, 0, 1));
  const skyLight = normZero(clamp(out.skyLight, 0, 1));

  // Transition boundaries around Dawn (0.25) and Dusk (0.75) for Phase classification & countdowns.
  const halfNightFrac =
    spec.light.kind === 'squares' && spec.light.plates.count > 0
      ? clamp(
          (spec.light.plates.angularLength * spec.light.plates.count) / (4 * Math.PI),
          0.05,
          0.45,
        )
      : 0.25;
  const duskHalfFrac = dayS > 0 ? clamp((duskS * 0.5) / dayS, 0.005, 0.1) : 0.02;
  const dawnStart = clamp(halfNightFrac - duskHalfFrac, 0, 0.48);
  const dawnEnd = clamp(halfNightFrac + duskHalfFrac, dawnStart, 0.5);
  const duskStart = clamp(1 - halfNightFrac - duskHalfFrac, 0.5, 1);
  const duskEnd = clamp(1 - halfNightFrac + duskHalfFrac, duskStart, 1);

  let phase: SolarPhase = 'DAYLIGHT';
  let nextTransitionLabel: 'Dawn' | 'Dusk' | 'Umbra' = 'Dusk';
  let targetFrac = duskStart;

  if (dayFraction < dawnStart || dayFraction >= duskEnd) {
    phase = 'UMBRA';
    nextTransitionLabel = 'Dawn';
    targetFrac = dawnStart;
  } else if (dayFraction < dawnEnd) {
    phase = 'DAWN';
    nextTransitionLabel = 'Dusk';
    targetFrac = duskStart;
  } else if (dayFraction < duskStart) {
    phase = 'DAYLIGHT';
    nextTransitionLabel = 'Dusk';
    targetFrac = duskStart;
  } else {
    phase = 'DUSK';
    nextTransitionLabel = 'Umbra';
    targetFrac = duskEnd;
  }

  const fracUntil = floorMod(targetFrac - dayFraction, 1);
  const nextTransitionS = normZero(fracUntil * dayS);

  let plateIndex: number | null = null;
  let plateCount = 0;
  let transitAngleDeg = normZero((dayFraction - 0.5) * 360);
  if (spec.light.kind === 'squares' && spec.light.plates.count > 0 && dayS > 0) {
    plateCount = Math.max(1, Math.trunc(spec.light.plates.count));
    const sNorm = clamp(floorMod(absS, circM) / circM, 0, 1);
    const totalSlots =
      (plateCount * spec.light.plates.phase) / TWO_PI + simTimeS / dayS - plateCount * sNorm;
    plateIndex = Math.trunc(floorMod(totalSlots, plateCount));
    const localCentered = dayFraction <= 0.5 ? dayFraction : dayFraction - 1;
    transitAngleDeg = normZero((localCentered * 360) / plateCount);
  }

  const lum = finiteOr(spec.star?.luminositySun, 1);
  const elevationCos = clamp(-dcos(dayFraction * TWO_PI), 0, 1);
  const irradianceWm2 = normZero(
    SOLAR_CONSTANT_WM2 * lum * sunVisible * (sunVisible > 0 ? clamp(elevationCos + 0.15, 0, 1) : 0),
  );

  // Reflected arch-light illuminates night side proportional to angular arch width (W / 2R).
  const archAngleScale = clamp(spec.widthM / Math.max(1, 2 * spec.radiusM), 0.002, 0.35);
  const archTwilightLux = normZero(
    clamp(archAngleScale * 1800 * lum * (0.35 + 0.65 * (1 - elevationCos)), 1, 800),
  );

  const presetLabel = presetId === 'live' ? `Live (${spec.name || spec.ringClass})` : spec.name;

  return {
    presetId,
    presetLabel,
    lightKind: spec.light.kind,
    dayLengthS: dayS,
    duskDurationS: duskS,
    dayFraction,
    simTimeS,
    localClockLabel: formatSolarClock(dayFraction),
    phase,
    sunVisible,
    skyLight,
    plateIndex,
    plateCount,
    transitAngleDeg,
    nextTransitionLabel,
    nextTransitionS,
    irradianceWm2,
    archTwilightLux,
  };
}

function isValidPresetId(v: unknown): v is SundialPresetId {
  return v === 'live' || v === 'great' || v === 'small' || v === 'bishop';
}

export function loadSundialPrefs(storage?: Pick<Storage, 'getItem'> | null): SundialPrefs {
  const defaults: SundialPrefs = { presetId: 'live', scrubOffsetS: 0 };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(SHADOW_SUNDIAL_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    const presetId =
      Object.hasOwn(rec, 'presetId') && isValidPresetId(rec.presetId)
        ? rec.presetId
        : defaults.presetId;
    const scrubOffsetS =
      Object.hasOwn(rec, 'scrubOffsetS') &&
      typeof rec.scrubOffsetS === 'number' &&
      Number.isFinite(rec.scrubOffsetS)
        ? normZero(rec.scrubOffsetS)
        : 0;
    return { presetId, scrubOffsetS };
  } catch {
    return defaults;
  }
}

export function saveSundialPrefs(
  prefs: SundialPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(
      SHADOW_SUNDIAL_STORAGE_KEY,
      JSON.stringify({
        presetId: isValidPresetId(prefs.presetId) ? prefs.presetId : 'live',
        scrubOffsetS: normZero(prefs.scrubOffsetS),
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
