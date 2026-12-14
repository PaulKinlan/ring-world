import { formatGalleryAddress } from './resolve.ts';
import type {
  GalleryCaptureConditions,
  GalleryCoverageAxis,
  GalleryEntry,
  GalleryExpectation,
  GalleryRingClass,
  GalleryRingOverrides,
  GallerySubset,
  GalleryWorldGeneratorId,
} from './types.ts';

/** Canonical class & cylinder presets matching `@arcward/ringspec` (Layer-8 snapshot). */
export const PRESET_OVERRIDES = {
  small: { ringClass: 'small' },
  tuned: { ringClass: 'tuned' },
  great: { ringClass: 'great' },
  orbital: { ringClass: 'orbital' },
  closedCylinder: {
    ringClass: 'bishop',
    ends: 'caps',
    bands: 1,
    generator: 'oneill-habitat-v1',
    radiusM: 3_259.493,
    widthM: 32_000,
    gravityG: 1,
    light: 'artificial',
    oceanFraction: 0.25,
  },
  bandedCylinder: {
    ringClass: 'bishop',
    ends: 'caps',
    bands: 6,
    generator: 'oneill-banded-v1',
    radiusM: 3_259.493,
    widthM: 32_000,
    gravityG: 1,
    light: 'artificial',
    oceanFraction: 0.25,
  },
  deepCylinder: {
    ringClass: 'bishop',
    ends: 'caps',
    bands: 1,
    generator: 'oneill-habitat-v1',
    radiusM: 7_822.784,
    widthM: 50_000,
    gravityG: 0.7,
    light: 'artificial',
    oceanFraction: 0.35,
  },
  topopolis: {
    ringClass: 'bishop',
    ends: 'caps',
    bands: 1,
    generator: 'topopolis-v1',
    radiusM: 88_658.221,
    widthM: 500_000,
    gravityG: 0.86,
    light: 'artificial',
    oceanFraction: 0.2,
  },
} as const satisfies Record<string, GalleryRingOverrides>;

interface GallerySeedInput {
  readonly id: string;
  readonly title: string;
  readonly reasonForInclusion: string;
  readonly ringName: string;
  readonly classOrPreset: string;
  readonly ringClass: GalleryRingClass;
  readonly generator?: GalleryWorldGeneratorId;
  readonly terrainVersion?: 1 | 2;
  readonly overrides: GalleryRingOverrides;
  readonly sector: string;
  readonly xKm: number;
  readonly yKm: number;
  readonly altM: number;
  readonly heightMode?: 'above-terrain' | 'ring-datum';
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly fovDeg?: number;
  readonly t: number;
  readonly season?: string;
  readonly flags?: readonly string[];
  readonly tags: readonly string[];
  readonly coverage: readonly GalleryCoverageAxis[];
  readonly subsets: readonly GallerySubset[];
  readonly settleMode?: 'deterministic-static' | 'bounded-dynamic';
  readonly toleranceNote?: string;
  readonly expectations: Omit<GalleryExpectation, 'ringClass' | 'generator' | 'terrainVersion'>;
}

const DEFAULT_DESKTOP_VIEWPORT = { width: 1280, height: 720, deviceScaleFactor: 1 } as const;

export function buildEntry(input: GallerySeedInput): GalleryEntry {
  const terrainVersion = input.terrainVersion ?? 1;
  const generator = (input.generator ??
    input.overrides.generator ??
    'ring-v1') as GalleryWorldGeneratorId;
  const flags = input.flags ? [...input.flags] : [];
  const fovDeg = input.fovDeg ?? 80;
  const heightMode = input.heightMode ?? 'ring-datum';
  const overrides: GalleryRingOverrides = {
    ...input.overrides,
    ringClass: input.ringClass,
    ...(generator !== 'ring-v1' ? { generator } : {}),
  };

  const canonicalAddress = formatGalleryAddress({
    ringName: input.ringName,
    sector: input.sector,
    xKm: input.xKm,
    yKm: input.yKm,
    t: input.t,
    lookDeg: [input.yawDeg, input.pitchDeg],
    altM: input.altM,
    overrides,
    flags,
  });

  const playableUrl =
    terrainVersion === 2
      ? `${canonicalAddress}${canonicalAddress.includes('?') ? '&' : '?'}terrainVersion=2`
      : canonicalAddress;

  const settleMode = input.settleMode ?? 'deterministic-static';
  const captureConditions: GalleryCaptureConditions = {
    settleMode,
    settleMs: settleMode === 'bounded-dynamic' ? 2500 : 1400,
    freezeClock: true,
    channelThreshold: settleMode === 'bounded-dynamic' ? 20 : 12,
    maxDiffRatio: settleMode === 'bounded-dynamic' ? 0.05 : 0.02,
    ...(input.toleranceNote ? { toleranceNote: input.toleranceNote } : {}),
  };

  return {
    id: input.id,
    title: input.title,
    reasonForInclusion: input.reasonForInclusion,
    worldGroupId: input.ringName,
    ringName: input.ringName,
    classOrPreset: input.classOrPreset,
    tags: [...input.tags],
    coverage: [...input.coverage],
    subsets: [...input.subsets],
    canonicalAddress,
    playableUrl,
    generator,
    terrainVersion,
    overrides,
    clock: { t: input.t, ...(input.season ? { season: input.season } : {}) },
    quality: 'high',
    flags,
    viewport: { ...DEFAULT_DESKTOP_VIEWPORT },
    camera: {
      sector: input.sector,
      xKm: input.xKm,
      yKm: input.yKm,
      altM: input.altM,
      heightMode,
      yawDeg: input.yawDeg,
      pitchDeg: input.pitchDeg,
      fovDeg,
    },
    captureConditions,
    expectations: {
      ...input.expectations,
      ringClass: input.ringClass,
      generator,
      terrainVersion,
    },
  };
}
