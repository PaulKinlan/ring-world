// Wrap-safe coordinate projection, Option B band-pair classification, and acoustic environment badges.
import type { RingSpec } from '@arcward/core';
import type {
  AcousticEnvironmentBadge,
  AcousticEnvironmentKind,
  SoundMixerAtmosphereMode,
  SoundMixerHabitatStatus,
  SoundMixerPoseLike,
} from './types.ts';

/**
 * Overflow-safe circumferential coordinate in `[0, circumferenceM)` using `TILE_BASE_M = 64`
 * so huge tile indices (`ts0 = 1e307`) never produce `Infinity`/`NaN` strip labels.
 */
export function wrapSoundMixerAbsS(
  pos: SoundMixerPoseLike | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * 64 + s;
  if (Number.isFinite(raw)) {
    const w = ((raw % circumferenceM) + circumferenceM) % circumferenceM;
    return !Number.isFinite(w) || w === 0 ? 0 : w;
  }
  const tilesPerRing = circumferenceM / 64;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? ((ts0 % tilesPerRing) + tilesPerRing) % tilesPerRing
      : 0;
  const wrappedS = ((s % circumferenceM) + circumferenceM) % circumferenceM;
  const combined =
    (((wrappedTs0 * 64 + wrappedS) % circumferenceM) + circumferenceM) % circumferenceM;
  return !Number.isFinite(combined) || combined === 0 ? 0 : combined;
}

/**
 * Normalizes O'Neill Option B band count so even (`bands: 6`), odd (`bands: 3`), AND
 * defaulted `oneill-banded-v1` (omitted `bands`) resolve identically to `3` Land + `3` Window
 * pairs (`6` alternating strips), while explicit `bands: 1` (Option A) and open rings stay `0`.
 */
export function resolveSoundMixerBandPairs(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands'> & {
        readonly generator?: string;
      })
    | null
    | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  const isDefaultedBanded =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  if (raw === undefined || raw === null || (typeof raw === 'number' && !Number.isFinite(raw))) {
    return isDefaultedBanded ? 3 : 0;
  }
  if (typeof raw !== 'number' || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? n / 2 : n;
}

/**
 * Resolves live atmospheric status (`Atmospheric`, `Airless Vacuum — Silent`, or
 * `Wrecked Hulk — Silent`) and O'Neill Option B strip status (`Land Strip k/N` vs
 * `Glass Window Strip k/N`, normalizing even `6` & odd `3` bands) for Sound Mixer v4.
 */
export function classifySoundMixerHabitatStatus(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'atmosphere' | 'name'> & {
        readonly condition?: RingSpec['condition'];
        readonly generator?: string;
      })
    | null
    | undefined,
  pos?: SoundMixerPoseLike | null,
): SoundMixerHabitatStatus {
  const density = spec?.atmosphere?.density;
  const isVacuum = typeof density === 'number' && Number.isFinite(density) && density <= 0.02;
  const isWrecked = !isVacuum && spec?.condition === 'wrecked';
  const isSilent = isVacuum || isWrecked;
  const atmosphereMode: SoundMixerAtmosphereMode = isVacuum
    ? 'vacuum'
    : isWrecked
      ? 'wrecked'
      : 'atmospheric';
  const atmosphereLabel = isVacuum
    ? 'Airless Vacuum — Silent'
    : isWrecked
      ? 'Wrecked Hulk — Silent'
      : 'Atmospheric';
  const environmentKind: AcousticEnvironmentKind = isVacuum
    ? 'vacuum'
    : isWrecked
      ? 'wrecked'
      : spec?.ends === 'caps'
        ? 'oneill-hall'
        : 'open-ring';

  if (spec?.ends !== 'caps') {
    return {
      atmosphereMode,
      atmosphereLabel,
      isSilent,
      isWrecked,
      stripKind: 'open-ring',
      stripLabel: 'Open Ring',
      zoneStatusLabel: 'Open Ring',
      inOptionBWindow: false,
      bandPairs: 0,
      stripNumber: 0,
      environmentKind,
    };
  }

  const bandPairs = resolveSoundMixerBandPairs(spec);
  if (bandPairs < 1) {
    return {
      atmosphereMode,
      atmosphereLabel,
      isSilent,
      isWrecked,
      stripKind: 'continuous-land',
      stripLabel: 'Continuous Land',
      zoneStatusLabel: 'Continuous Land',
      inOptionBWindow: false,
      bandPairs: 0,
      stripNumber: 0,
      environmentKind,
    };
  }

  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const wrappedS = wrapSoundMixerAbsS(pos, circ);
  const stripCount = bandPairs * 2;
  const stripIndex = circ > 0 ? Math.floor((wrappedS / circ) * stripCount) % stripCount : 0;
  const inOptionBWindow = stripIndex % 2 === 1;
  const stripNumber = Math.floor(stripIndex / 2) + 1;
  const stripLabel = inOptionBWindow
    ? `Glass Window Strip ${stripNumber}/${bandPairs}`
    : `Land Strip ${stripNumber}/${bandPairs}`;

  return {
    atmosphereMode,
    atmosphereLabel,
    isSilent,
    isWrecked,
    stripKind: inOptionBWindow ? 'window-strip' : 'land-strip',
    stripLabel,
    zoneStatusLabel: inOptionBWindow ? 'Glass Window · Muted' : stripLabel,
    inOptionBWindow,
    bandPairs,
    stripNumber,
    environmentKind,
  };
}

/** Classifies the active world's acoustic environment for the live mixer badge. */
export function classifyAcousticEnvironment(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'atmosphere' | 'name'> & {
        readonly condition?: RingSpec['condition'];
        readonly generator?: string;
      })
    | null
    | undefined,
  pos?: SoundMixerPoseLike | null,
): AcousticEnvironmentBadge {
  const status = classifySoundMixerHabitatStatus(spec, pos);
  if (status.atmosphereMode === 'vacuum') {
    return {
      kind: 'vacuum',
      label: 'Airless Vacuum — Silent',
      shortLabel: 'Vacuum',
      detail: 'Airless world · atmospheric acoustics muted',
    };
  }
  if (status.atmosphereMode === 'wrecked') {
    return {
      kind: 'wrecked',
      label: 'Wrecked Hulk — Silent',
      shortLabel: 'Wrecked',
      detail: 'Derelict hull · atmospheric acoustics muted',
    };
  }
  if (status.environmentKind === 'oneill-hall') {
    const detail =
      status.stripKind === 'window-strip'
        ? `${status.stripLabel} · glazing reflection · surface ambience suppressed`
        : status.stripKind === 'land-strip'
          ? `${status.stripLabel} · resonant interior reflections`
          : 'Closed rotating cylinder · resonant interior reflections';
    return {
      kind: 'oneill-hall',
      label: "O'Neill Enclosed FDN Hall",
      shortLabel: "O'Neill FDN",
      detail,
    };
  }
  return {
    kind: 'open-ring',
    label: 'Open Ring',
    shortLabel: 'Open Ring',
    detail: 'Open-sky atmosphere · natural horizon attenuation',
  };
}
