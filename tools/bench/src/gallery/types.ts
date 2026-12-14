import type { BenchQuality } from '../types.ts';

/** Supported Arcward ring classes (`@arcward/core` `RingClass` mirror for Layer-8 tooling). */
export type GalleryRingClass = 'small' | 'tuned' | 'great' | 'orbital' | 'bishop';

/** Supported world generators (`@arcward/core` `WorldGeneratorId` mirror for Layer-8 tooling). */
export type GalleryWorldGeneratorId =
  | 'ring-v1'
  | 'oneill-habitat-v1'
  | 'oneill-banded-v1'
  | 'topopolis-v1'
  | 'archipelago-v1'
  | 'cloud-forest-v1'
  | 'terraced-garden-v1'
  | 'redwood-calderas-v1'
  | 'bioluminescent-fjords-v1'
  | 'volcanic-caldera-v1'
  | 'obsidian-steppes-v1'
  | 'basalt-columns-v1';

export type GalleryLightKind = 'squares' | 'orbital' | 'artificial';
export type GalleryRingEnds = 'rim' | 'caps';

export interface GalleryRingOverrides {
  readonly ringClass?: GalleryRingClass;
  readonly radiusM?: number;
  readonly widthM?: number;
  readonly light?: GalleryLightKind;
  readonly dayLengthS?: number;
  readonly gravityG?: number;
  readonly oceanFraction?: number;
  readonly ends?: GalleryRingEnds;
  readonly bands?: number;
  readonly generator?: GalleryWorldGeneratorId;
}

/** Schema version for the deterministic reference gallery manifest and JSON reports. */
export const GALLERY_SCHEMA_VERSION = 1;

/** Required world count bounds curated by the deterministic reference gallery (#5994). */
export const GALLERY_MIN_DISTINCT_WORLDS = 20;
export const GALLERY_MAX_DISTINCT_WORLDS = 30;

/**
 * Contrast categories required by #5994 so coverage holes are obvious at a glance.
 * A single world may verify multiple axes; every axis must be covered by >= 1 entry.
 */
export const GALLERY_COVERAGE_AXES = [
  'small-cylinders',
  'great-rings',
  'dense-forest',
  'open-desert',
  'bare-ridge',
  'coast-water-submerged',
  'caves',
  'ruins-habitation',
  'atmosphere-weather-life',
] as const;

export type GalleryCoverageAxis = (typeof GALLERY_COVERAGE_AXES)[number];

/** Predefined selection tiers keeping the full 24-world gallery opt-in. */
export type GallerySubset = 'pilot' | 'quick' | 'full';

/** Hardware/software adapter separation mode matching `tools/bench/visual`. */
export type GalleryCaptureMode = 'software' | 'hardware';

/**
 * Camera framing and units specification for a gallery shot.
 *
 * Units & precedence:
 * - `canonicalAddress` matches `@arcward/address` canonical order (`t`, `look`, `alt`, `class`,
 *   `radius`, `width`, `light`, `day`, `g`, `ocean`, `ends`, `bands`, `generator`, `flags`).
 * - `terrainVersion` comes from `?terrainVersion=1|2` (`1` omitted from canonical URL).
 * - `yawDeg` uses Arcward left-handed horizontal convention (`0° = +s`, `90° = +u`), wrapped `[0, 360)`.
 * - `pitchDeg` is degrees clamped to `[-90, 90]`.
 * - `altM` is height in metres according to `heightMode` (`above-terrain` or `ring-datum`).
 * - `fovDeg` defaults to `80°` unless overridden on the entry.
 */
export interface GalleryCameraSpec {
  readonly sector: string;
  readonly xKm: number;
  readonly yKm: number;
  readonly altM: number;
  readonly heightMode: 'above-terrain' | 'ring-datum';
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly fovDeg: number;
}

export interface GalleryFeatureExpectation {
  readonly kind: 'cave-mouth' | 'cave-sinkhole' | 'hero-landmark';
  readonly maxDistanceM: number;
  readonly targetBearingDeg?: number;
  readonly bearingToleranceDeg?: number;
}

/**
 * Independent world and composition expectations checked before visual diffing
 * so generator drift or missing world features produce named failures first.
 */
export interface GalleryExpectation {
  readonly ringKey: string;
  readonly ringClass: GalleryRingClass;
  readonly generator: GalleryWorldGeneratorId;
  readonly terrainVersion: 1 | 2;
  readonly minTerrainHeightM?: number;
  readonly maxTerrainHeightM?: number;
  readonly expectedTerrainHeightM: number;
  readonly provinceStyle?: string;
  readonly waterExpected?: boolean;
  readonly submergedExpected?: boolean;
  readonly expectedWaterDepthM?: number;
  readonly featureNear?: GalleryFeatureExpectation & { readonly actualDistanceM: number };
  readonly frameTargetRegion: 'center' | 'upper-band' | 'lower-ground' | 'horizon';
  readonly dynamicMotionNote?: string;
}

export interface GalleryCaptureConditions {
  readonly settleMode: 'deterministic-static' | 'bounded-dynamic';
  readonly settleMs: number;
  readonly freezeClock: boolean;
  readonly channelThreshold: number;
  readonly maxDiffRatio: number;
  readonly toleranceNote?: string;
}

export interface GalleryEntry {
  readonly id: string;
  readonly title: string;
  readonly reasonForInclusion: string;
  readonly worldGroupId: string;
  readonly ringName: string;
  readonly classOrPreset: string;
  readonly tags: readonly string[];
  readonly coverage: readonly GalleryCoverageAxis[];
  readonly subsets: readonly GallerySubset[];
  readonly canonicalAddress: string;
  readonly playableUrl: string;
  readonly generator: GalleryWorldGeneratorId;
  readonly terrainVersion: 1 | 2;
  readonly overrides: GalleryRingOverrides;
  readonly clock: { readonly t: number; readonly season?: string };
  readonly quality: BenchQuality;
  readonly flags: readonly string[];
  readonly viewport: {
    readonly width: number;
    readonly height: number;
    readonly deviceScaleFactor: number;
  };
  readonly camera: GalleryCameraSpec;
  readonly captureConditions: GalleryCaptureConditions;
  readonly expectations: GalleryExpectation;
}

/** Preserved legacy `ref-*` baseline entry reference (must remain intact in `scenes/ref-*.ts`). */
export interface PreservedReferenceView {
  readonly id: string;
  readonly worldGroupId: string;
  readonly purpose: string;
  readonly scenePath: string;
  readonly softwareBaselinePath: string;
  readonly hardwareBaselinePath: string;
}

export interface GalleryResolvedFeature {
  readonly kind: 'cave-mouth' | 'cave-sinkhole' | 'hero-landmark';
  readonly distanceM: number;
  readonly bearingDeg: number;
}

/** Deterministic world & camera facts resolved from canonical entry URL + optional live runtime data. */
export interface GalleryResolvedFacts {
  readonly entryId: string;
  readonly canonicalRoundTrip: string;
  readonly ringKey: string;
  readonly specFingerprint: string;
  readonly ringClass: GalleryRingClass;
  readonly generator: GalleryWorldGeneratorId;
  readonly terrainVersion: 1 | 2;
  readonly sector: string;
  readonly xKm: number;
  readonly yKm: number;
  readonly lookDeg: readonly [number, number];
  readonly lookRad: readonly [number, number];
  readonly cameraAltM: number;
  readonly terrainHeightM: number;
  readonly provinceStyle: string;
  readonly waterDepthM: number;
  readonly hasWater: boolean;
  readonly nearestFeature?: GalleryResolvedFeature;
}

export interface GalleryDriftMismatch {
  readonly field: string;
  readonly expected: string;
  readonly observed: string;
}

export type GalleryFailureKind =
  | 'pass'
  | 'updated'
  | 'world-drift'
  | 'blank-frame'
  | 'missing-baseline'
  | 'visual-regression'
  | 'unsupported-adapter'
  | 'capture-error';

export interface GalleryViewResult {
  readonly id: string;
  readonly title: string;
  readonly worldGroupId: string;
  readonly tags: readonly string[];
  readonly playableUrl: string;
  readonly rerunCommand: string;
  readonly status: GalleryFailureKind;
  readonly passed: boolean;
  readonly width: number;
  readonly height: number;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly firstFrameMs: number | null;
  readonly captureMs: number;
  readonly diffPixels?: number;
  readonly totalPixels?: number;
  readonly diffRatio?: number;
  readonly meanAbsDiff?: number;
  readonly meanLumaDelta?: number;
  readonly maxChannelDelta?: number;
  readonly expectedFacts: GalleryExpectation;
  readonly observedFacts: GalleryResolvedFacts;
  readonly driftMismatches: readonly GalleryDriftMismatch[];
  readonly currentPath?: string;
  readonly baselinePath?: string;
  readonly diffPath?: string;
  readonly message?: string;
}

export interface GalleryCoverageRow {
  readonly axis: GalleryCoverageAxis;
  readonly worldIds: readonly string[];
  readonly entryIds: readonly string[];
  readonly covered: boolean;
}

export interface GalleryManifestValidation {
  readonly valid: boolean;
  readonly entryCount: number;
  readonly distinctWorldCount: number;
  readonly preservedRefCount: number;
  readonly coverage: readonly GalleryCoverageRow[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export interface GalleryBaselineRecord {
  readonly id: string;
  readonly updatedAt: string;
  readonly gitSha: string;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly mode: GalleryCaptureMode;
  readonly reason: string;
  readonly width: number;
  readonly height: number;
  readonly ringKey: string;
  readonly specFingerprint: string;
}

export interface GalleryBaselineManifest {
  readonly v: number;
  readonly mode: GalleryCaptureMode;
  readonly records: Readonly<Record<string, GalleryBaselineRecord>>;
}

export interface GalleryRunReport {
  readonly v: number;
  readonly generatedAt: string;
  readonly gitSha: string;
  readonly branch: string;
  readonly mode: GalleryCaptureMode;
  readonly subset: GallerySubset | 'custom';
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly elapsedMs: number;
  readonly distinctWorldCount: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly missingCount: number;
  readonly skippedCount: number;
  readonly passed: boolean;
  readonly coverage: readonly GalleryCoverageRow[];
  readonly views: readonly GalleryViewResult[];
  readonly skippedIds: readonly string[];
}
