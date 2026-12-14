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
  PreservedReferenceView,
} from './types.ts';

/**
 * Units & precedence contract documented for all gallery entries (#5994):
 * 1. Canonical playable URL (`canonicalAddress` / `playableUrl`) is derived directly via
 *    `formatGalleryAddress` from `(ringName, camera, clock, overrides, flags)`.
 * 2. Precedence: query overrides on `playableUrl` (`?terrainVersion=`, `?class=`, `?generator=`,
 *    `?t=`, `?look=`, `?alt=`, `?flags=`) override entry base defaults.
 * 3. Units:
 *    - `camera.xKm`, `camera.yKm`: kilometres relative to `camera.sector` centre.
 *    - `camera.altM`: metres above ground (`above-terrain`) or ring datum (`ring-datum`).
 *    - `camera.yawDeg`, `camera.pitchDeg`: degrees (`0 deg = +s`, `90 deg = +u`; pitch `[-90, 90]`).
 *    - `camera.fovDeg`: vertical field of view in degrees (default `80`).
 *    - `clock.t`: normalized day fraction in `[0, 1)`.
 */
export const GALLERY_UNITS_AND_PRECEDENCE = {
  coordinateSystem: 'Arcward left-handed RingPos (0 deg yaw = +s along ring, 90 deg = +u rimward)',
  distanceUnits:
    'sector offsets in km (xKm, yKm); camera altitude & terrain elevations in metres (m)',
  angleUnits: 'yawDeg [0, 360), pitchDeg [-90, 90], fovDeg [30, 120] in degrees',
  timeUnits: 'clock.t normalized ring day fraction in [0, 1)',
  precedenceOrder: [
    'URL query parameters on playableUrl (?terrainVersion=, ?class=, ?generator=, ?t=, ?look=, ?alt=, ?flags=)',
    'Entry overrides object (cylinder/custom physics overrides)',
    'Class preset defaults from @arcward/ringspec',
  ],
} as const;

/**
 * Preserved legacy M1/M2/M3 reference views (`tools/bench/scenes/ref-*.ts`).
 * Their IDs, baselines, and purpose stay untouched; they span 2 unique world keys and
 * keep the existing quick visual suite fast and isolated from the 24-world opt-in gallery.
 */
export const PRESERVED_REFERENCE_VIEWS: readonly PreservedReferenceView[] = [
  {
    id: 'ref-first-light',
    worldGroupId: 'legacy-amber-hollow-tuned',
    purpose: 'Open edge, star low behind camera, arch climbing out of haze.',
    scenePath: 'tools/bench/scenes/ref-first-light.ts',
    softwareBaselinePath: 'tools/bench/visual/baselines/software/ref-first-light.png',
    hardwareBaselinePath: 'tools/bench/visual/baselines/hardware/ref-first-light.png',
  },
  {
    id: 'ref-into-the-star',
    worldGroupId: 'legacy-amber-hollow-tuned',
    purpose: 'Same place as ref-first-light turned 180 deg toward the low star.',
    scenePath: 'tools/bench/scenes/ref-into-the-star.ts',
    softwareBaselinePath: 'tools/bench/visual/baselines/software/ref-into-the-star.png',
    hardwareBaselinePath: 'tools/bench/visual/baselines/hardware/ref-into-the-star.png',
  },
  {
    id: 'ref-high-day',
    worldGroupId: 'legacy-amber-hollow-tuned',
    purpose: 'Noon on open downs with cumulus decks and cloud shadows.',
    scenePath: 'tools/bench/scenes/ref-high-day.ts',
    softwareBaselinePath: 'tools/bench/visual/baselines/software/ref-high-day.png',
    hardwareBaselinePath: 'tools/bench/visual/baselines/hardware/ref-high-day.png',
  },
  {
    id: 'ref-long-dusk',
    worldGroupId: 'legacy-amber-hollow-tuned',
    purpose: 'Dusk shadow across the land while the overhead arch stays lit.',
    scenePath: 'tools/bench/scenes/ref-long-dusk.ts',
    softwareBaselinePath: 'tools/bench/visual/baselines/software/ref-long-dusk.png',
    hardwareBaselinePath: 'tools/bench/visual/baselines/hardware/ref-long-dusk.png',
  },
  {
    id: 'ref-from-the-ridge',
    worldGroupId: 'legacy-amber-hollow-tuned',
    purpose: '1 km high ridge view overlooking valley/lake and atmospheric fade.',
    scenePath: 'tools/bench/scenes/ref-from-the-ridge.ts',
    softwareBaselinePath: 'tools/bench/visual/baselines/software/ref-from-the-ridge.png',
    hardwareBaselinePath: 'tools/bench/visual/baselines/hardware/ref-from-the-ridge.png',
  },
  {
    id: 'ref-under-the-plate',
    worldGroupId: 'legacy-amber-hollow-great',
    purpose: 'Great-ring shadow-plate dusk terminator crossing coastal hills.',
    scenePath: 'tools/bench/scenes/ref-under-the-plate.ts',
    softwareBaselinePath: 'tools/bench/visual/baselines/software/ref-under-the-plate.png',
    hardwareBaselinePath: 'tools/bench/visual/baselines/hardware/ref-under-the-plate.png',
  },
  {
    id: 'ref-into-the-ground',
    worldGroupId: 'legacy-amber-hollow-tuned',
    purpose: 'Valley approach facing steep rocky mountain wall with digging active.',
    scenePath: 'tools/bench/scenes/ref-into-the-ground.ts',
    softwareBaselinePath: 'tools/bench/visual/baselines/software/ref-into-the-ground.png',
    hardwareBaselinePath: 'tools/bench/visual/baselines/hardware/ref-into-the-ground.png',
  },
] as const;

/** Canonical class & cylinder presets matching `@arcward/ringspec` (Layer-8 snapshot). */
const PRESET_OVERRIDES = {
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

function buildEntry(input: GallerySeedInput): GalleryEntry {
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

/**
 * Curated 24-world deterministic gallery (24 distinct `ringKey`s, zero shared seeds).
 * Pilot (`pilot`: 3 entries) -> Quick (`quick`: 6 entries) -> Full (`full`: all 24 worlds).
 */
export const GALLERY_ENTRIES: readonly GalleryEntry[] = [
  // 1. Pilot — Great Ring baseline
  buildEntry({
    id: 'amber-hollow-great-arch',
    title: 'Amber Hollow — Great Ring Downs & Arch Horizon',
    reasonForInclusion:
      'Pilot great-ring world overlooking bloom-downs rolling hills and readable distant arch curvature.',
    ringName: 'amber-hollow',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'kir-bava',
    xKm: 2191.909,
    yKm: -4847.616,
    altM: 120,
    yawDeg: 0,
    pitchDeg: 8,
    t: 0.35,
    tags: ['pilot', 'great-ring', 'downs', 'arch'],
    coverage: ['great-rings'],
    subsets: ['pilot', 'quick', 'full'],
    expectations: {
      ringKey: '1-dev:4e8a1b200330d2f6:d613fb2492f4171f',
      minTerrainHeightM: 90,
      maxTerrainHeightM: 120,
      expectedTerrainHeightM: 103.72,
      provinceStyle: 'bloom-downs',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 2. Pilot — Closed O'Neill Cylinder
  buildEntry({
    id: 'silver-spindle-closed-cyl',
    title: "Silver Spindle — Closed O'Neill Cylinder End-Cap & Horizon",
    reasonForInclusion:
      'Pilot closed 32 km O’Neill cylinder verifying end-cap horizon curve, artificial day lighting, and blue-shelf ridge scale.',
    ringName: 'silver-spindle',
    classOrPreset: 'closedCylinder',
    ringClass: 'bishop',
    generator: 'oneill-habitat-v1',
    overrides: PRESET_OVERRIDES.closedCylinder,
    sector: 'ba-bil',
    xKm: -10.232,
    yKm: -8.96,
    altM: 65,
    yawDeg: 0,
    pitchDeg: 6,
    t: 0.42,
    tags: ['pilot', 'cylinder', 'oneill-habitat', 'end-caps'],
    coverage: ['small-cylinders'],
    subsets: ['pilot', 'quick', 'full'],
    expectations: {
      ringKey: '1-dev:7cef9d0db24c7140:e7a34a8c83308169',
      minTerrainHeightM: 30,
      maxTerrainHeightM: 60,
      expectedTerrainHeightM: 42.96,
      provinceStyle: 'blue-shelf',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 3. Pilot — Difficult Cave Entrance Lighting (Terrain v2)
  buildEntry({
    id: 'starwell-rift-cave-mouth',
    title: 'Starwell Rift — Cave Mouth Exposure Transition (v2)',
    reasonForInclusion:
      'Pilot difficult lighting & geometry case: cave mouth at 55 m range under v2 smooth terrain and cave shaft lighting.',
    ringName: 'starwell-rift',
    classOrPreset: 'great',
    ringClass: 'great',
    terrainVersion: 2,
    overrides: PRESET_OVERRIDES.great,
    sector: 'go-ber',
    xKm: -269.623,
    yKm: -0.204,
    altM: 652,
    yawDeg: 180,
    pitchDeg: -4,
    t: 0.34,
    flags: ['underground-caves', 'caves-lighting'],
    tags: ['pilot', 'caves', 'terrain-v2', 'exposure'],
    coverage: ['caves', 'great-rings'],
    subsets: ['pilot', 'quick', 'full'],
    expectations: {
      ringKey: '1-dev:e86962ad9401bb3f:4f51d7f6f3c6b039',
      minTerrainHeightM: 635,
      maxTerrainHeightM: 665,
      expectedTerrainHeightM: 649.09,
      featureNear: {
        kind: 'cave-mouth',
        maxDistanceM: 75,
        actualDistanceM: 55,
        targetBearingDeg: 180,
        bearingToleranceDeg: 12,
      },
      frameTargetRegion: 'center',
    },
  }),

  // 4. Quick — Dense Forest Canopy (Terrain v2, Redwold)
  buildEntry({
    id: 'veridian-crown-forest',
    title: 'Veridian Crown — Dense Redwold Forest Canopy (v2)',
    reasonForInclusion:
      'Verifies Redwold canopy depth, understorey occlusion, and smooth v2 hill contours.',
    ringName: 'veridian-crown',
    classOrPreset: 'great',
    ringClass: 'great',
    terrainVersion: 2,
    overrides: PRESET_OVERRIDES.great,
    sector: 'kir-bava',
    xKm: 2191.909,
    yKm: -4847.616,
    altM: 252,
    yawDeg: 25,
    pitchDeg: -5,
    t: 0.3,
    tags: ['forest', 'terrain-v2', 'canopy'],
    coverage: ['dense-forest', 'great-rings'],
    subsets: ['quick', 'full'],
    expectations: {
      ringKey: '1-dev:4f63e708444aa9bb:3011c22fa477aeed',
      minTerrainHeightM: 205,
      maxTerrainHeightM: 235,
      expectedTerrainHeightM: 219.38,
      provinceStyle: 'redwold',
      waterExpected: false,
      frameTargetRegion: 'lower-ground',
    },
  }),

  // 5. Quick — Open Desert Salt Pan
  buildEntry({
    id: 'sunstone-steppe-desert',
    title: 'Sunstone Steppe — Open Stillwater Desert Pan',
    reasonForInclusion:
      'Verifies flat arid ground detail, distant haze falloff, and unmistakable province contrast against forested rings.',
    ringName: 'sunstone-steppe',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'bunde-ber',
    xKm: -2075.304,
    yKm: 0,
    altM: 62,
    yawDeg: 143.7,
    pitchDeg: 2,
    t: 0.45,
    tags: ['desert', 'arid', 'open-terrain'],
    coverage: ['open-desert'],
    subsets: ['quick', 'full'],
    expectations: {
      ringKey: '1-dev:5ae5a346033d1b71:1e9bcc896dbb518a',
      minTerrainHeightM: 45,
      maxTerrainHeightM: 70,
      expectedTerrainHeightM: 57.66,
      provinceStyle: 'stillwater-pans',
      waterExpected: false,
      frameTargetRegion: 'horizon',
    },
  }),

  // 6. Quick — Active Storm Contrast
  buildEntry({
    id: 'storm-span-storm',
    title: 'Storm Span — Active Small-Ring Storm Precipitation',
    reasonForInclusion:
      'Small-ring storm legibility with coupled clouds, precipitation streaks, and wet rock shading.',
    ringName: 'storm-span',
    classOrPreset: 'small',
    ringClass: 'small',
    overrides: PRESET_OVERRIDES.small,
    sector: 'ba-bil',
    xKm: -53.412,
    yKm: 0,
    altM: 145,
    yawDeg: 0,
    pitchDeg: 4,
    t: 0.35,
    flags: ['weather', 'weather-precip', 'weather-coupled'],
    tags: ['storm', 'weather', 'small-ring'],
    coverage: ['atmosphere-weather-life', 'small-cylinders'],
    subsets: ['quick', 'full'],
    settleMode: 'bounded-dynamic',
    toleranceNote:
      'Weather rain streaks and cloud advection vary slowly; tolerate up to 5% frame delta at fixed t.',
    expectations: {
      ringKey: '1-dev:9edfd00a2ebca09b:bcbed574b21641fa',
      minTerrainHeightM: 125,
      maxTerrainHeightM: 155,
      expectedTerrainHeightM: 138.51,
      provinceStyle: 'blue-shelf',
      waterExpected: false,
      frameTargetRegion: 'horizon',
      dynamicMotionNote: 'Coupled weather mist & rain motion uses bounded-dynamic tolerance.',
    },
  }),

  // 7. Bare Ridge — Alpine Blue-Shelf Elevation
  buildEntry({
    id: 'basalt-reach-ridge',
    title: 'Basalt Reach — 830 m Bare Alpine Ridge Crest',
    reasonForInclusion:
      'Tests bare exposed rock/snow strata, aerial perspective over high ridges, and crisp horizon silhouettes.',
    ringName: 'basalt-reach',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'dir-bartel',
    xKm: -3043.598,
    yKm: 266.24,
    altM: 842,
    yawDeg: 108,
    pitchDeg: -8,
    t: 0.38,
    tags: ['bare-ridge', 'alpine', 'aerial-perspective'],
    coverage: ['bare-ridge'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:c27c66d9be514e87:194b905779b790fa',
      minTerrainHeightM: 800,
      maxTerrainHeightM: 860,
      expectedTerrainHeightM: 829.89,
      provinceStyle: 'blue-shelf',
      waterExpected: false,
      frameTargetRegion: 'horizon',
    },
  }),

  // 8. Coast & Shoreline
  buildEntry({
    id: 'cobalt-shoal-coast',
    title: 'Cobalt Shoal — Sand Shoreline & Shallows Transition',
    reasonForInclusion:
      'Verifies coastline foam/wet-sand blending at +3.3 m above sea level overlooking shallow water.',
    ringName: 'cobalt-shoal',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'bartos-bartol',
    xKm: 523.198,
    yKm: -266.24,
    altM: 12,
    yawDeg: 142,
    pitchDeg: -5,
    t: 0.4,
    tags: ['coast', 'shoreline', 'sand'],
    coverage: ['coast-water-submerged'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:b7e2f3a316d6bb2f:ef045cb359a3e6e6',
      minTerrainHeightM: 0,
      maxTerrainHeightM: 10,
      expectedTerrainHeightM: 3.29,
      provinceStyle: 'stillwater-pans',
      waterExpected: false,
      frameTargetRegion: 'lower-ground',
    },
  }),

  // 9. Open Water & Arch Reflection
  buildEntry({
    id: 'abyssal-trench-open-water',
    title: 'Abyssal Trench — Open Sea Basin & Arch Reflection',
    reasonForInclusion:
      'Verifies open water specular reflection of the overhead ring arch across an 89.7 m deep basin.',
    ringName: 'abyssal-trench',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'bartos-bartol',
    xKm: 523.198,
    yKm: -266.24,
    altM: 18,
    yawDeg: 211.7,
    pitchDeg: 4,
    t: 0.44,
    tags: ['open-water', 'reflections', 'arch'],
    coverage: ['coast-water-submerged'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:74ab448b99a9ffb7:db1ccb1ad306d6b3',
      maxTerrainHeightM: -60,
      expectedTerrainHeightM: -89.68,
      expectedWaterDepthM: 89.7,
      provinceStyle: 'banded-reach',
      waterExpected: true,
      frameTargetRegion: 'horizon',
    },
  }),

  // 10. Submerged Floor & Underwater Visibility
  buildEntry({
    id: 'pale-estuary-submerged',
    title: 'Pale Estuary — Deep Submerged Seabed (-142 m)',
    reasonForInclusion:
      'Verifies underwater caustics/attenuation and seabed geometry legibility below sea datum.',
    ringName: 'pale-estuary',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'go-ber',
    xKm: -268.78,
    yKm: 0,
    altM: 1,
    yawDeg: 0,
    pitchDeg: -10,
    t: 0.5,
    tags: ['submerged', 'underwater', 'water'],
    coverage: ['coast-water-submerged'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:1bff6b91a451ee05:e223fccf782e207c',
      maxTerrainHeightM: -100,
      expectedTerrainHeightM: -142.37,
      expectedWaterDepthM: 142.37,
      waterExpected: true,
      submergedExpected: true,
      frameTargetRegion: 'lower-ground',
    },
  }),

  // 11. Deep Cave Sinkhole Chamber
  buildEntry({
    id: 'deep-sanctum-cave-chamber',
    title: 'Deep Sanctum — Sinkhole & Starwell Shaft Lighting',
    reasonForInclusion:
      'Verifies underground cave rock silhouettes, skylight starwell shaft falloff, and suit-lamp contrast.',
    ringName: 'deep-sanctum',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'go-ber',
    xKm: -268.686,
    yKm: -0.175,
    altM: 114.5,
    yawDeg: 180,
    pitchDeg: -6,
    t: 0.36,
    flags: ['underground-caves', 'caves-lighting'],
    tags: ['caves', 'sinkhole', 'lighting'],
    coverage: ['caves'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:d545cddeb240f175:f45d84d6e1f15da0',
      minTerrainHeightM: 100,
      maxTerrainHeightM: 125,
      expectedTerrainHeightM: 112.28,
      featureNear: {
        kind: 'cave-sinkhole',
        maxDistanceM: 75,
        actualDistanceM: 55,
        targetBearingDeg: 180,
        bearingToleranceDeg: 12,
      },
      frameTargetRegion: 'center',
    },
  }),

  // 12. Ruins & Habitation Landmark
  buildEntry({
    id: 'elder-monolith-ruins',
    title: 'Elder Monolith — Builder Landmark & Ruin Silhouette',
    reasonForInclusion:
      'Verifies unmistakable readable landmark framing (archetype 1 at 98 m range, bearing 194.7 deg).',
    ringName: 'elder-monolith',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'go-ber',
    xKm: -266.31,
    yKm: 0.566,
    altM: 280,
    yawDeg: 194.7,
    pitchDeg: 6,
    t: 0.34,
    flags: ['hero-landmarks', 'inscriptions'],
    tags: ['ruins', 'landmarks', 'habitation'],
    coverage: ['ruins-habitation'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:de67f951f48f190f:1d7b4cde556283d9',
      minTerrainHeightM: 260,
      maxTerrainHeightM: 290,
      expectedTerrainHeightM: 275.01,
      featureNear: {
        kind: 'hero-landmark',
        maxDistanceM: 120,
        actualDistanceM: 98,
        targetBearingDeg: 194.7,
        bearingToleranceDeg: 10,
      },
      frameTargetRegion: 'center',
    },
  }),

  // 13. Terraced Canyon Mesa
  buildEntry({
    id: 'obsidian-rim-terraced',
    title: 'Obsidian Rim — Banded-Reach Terraced Canyon',
    reasonForInclusion:
      'Checks banded-reach geological strata benches and landmark silhouette across terraced ridges.',
    ringName: 'obsidian-rim',
    classOrPreset: 'great',
    ringClass: 'great',
    overrides: PRESET_OVERRIDES.great,
    sector: 'kir-bava',
    xKm: 2191.909,
    yKm: -4847.616,
    altM: 285,
    yawDeg: 329.4,
    pitchDeg: -4,
    t: 0.37,
    tags: ['terraced', 'canyon', 'bare-ridge'],
    coverage: ['bare-ridge', 'great-rings'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:2c96bbf5037e139a:6e083725697edfca',
      minTerrainHeightM: 250,
      maxTerrainHeightM: 285,
      expectedTerrainHeightM: 268.1,
      provinceStyle: 'banded-reach',
      waterExpected: false,
      frameTargetRegion: 'horizon',
    },
  }),

  // 14. Shadow-Plate Terminator
  buildEntry({
    id: 'iron-spindle-shadow',
    title: 'Iron Spindle — Terminator Shadow-Edge Transition',
    reasonForInclusion:
      'Verifies extreme light-to-shadow terminator boundary illumination and mist contrast across Redwold hills.',
    ringName: 'iron-spindle',
    classOrPreset: 'small',
    ringClass: 'small',
    overrides: PRESET_OVERRIDES.small,
    sector: 'ba-bil',
    xKm: -118.948,
    yKm: -89.6,
    altM: 350,
    yawDeg: 307.1,
    pitchDeg: 4,
    t: 0.752,
    flags: ['terminator-weather'],
    tags: ['terminator', 'shadow', 'dense-forest'],
    coverage: ['atmosphere-weather-life', 'dense-forest'],
    subsets: ['full'],
    settleMode: 'bounded-dynamic',
    toleranceNote:
      'Shadow-edge mist animates slowly at fixed terminator phase; tolerate up to 5% pixel diff.',
    expectations: {
      ringKey: '1-dev:472358b2c453148a:70d11f60e6db8e79',
      minTerrainHeightM: 325,
      maxTerrainHeightM: 355,
      expectedTerrainHeightM: 341.67,
      provinceStyle: 'redwold',
      waterExpected: false,
      frameTargetRegion: 'horizon',
      dynamicMotionNote: 'Terminator shadow-edge mist advection.',
    },
  }),

  // 15. Dense Wildlife & Fauna
  buildEntry({
    id: 'heron-fen-fauna',
    title: 'Heron Fen — Small-Ring Dense Wildlife Corridor',
    reasonForInclusion:
      'Verifies fauna & ecology legibility; documents occupancy/movement tolerance rather than brittle single-animal pose.',
    ringName: 'heron-fen',
    classOrPreset: 'small',
    ringClass: 'small',
    overrides: PRESET_OVERRIDES.small,
    sector: 'ba-bil',
    xKm: 44.892,
    yKm: -89.6,
    altM: 122,
    yawDeg: 144.1,
    pitchDeg: -3,
    t: 0.36,
    flags: ['fauna', 'ecology'],
    tags: ['wildlife', 'fauna', 'small-ring'],
    coverage: ['atmosphere-weather-life', 'small-cylinders'],
    subsets: ['full'],
    settleMode: 'bounded-dynamic',
    toleranceNote:
      'Individual animals patrol along herds; validate terrain framing & non-empty occupancy within 5% tolerance.',
    expectations: {
      ringKey: '1-dev:31d2c98259ef01b2:d176b43753416712',
      minTerrainHeightM: 100,
      maxTerrainHeightM: 130,
      expectedTerrainHeightM: 116.36,
      provinceStyle: 'bloom-downs',
      waterExpected: false,
      frameTargetRegion: 'lower-ground',
      dynamicMotionNote:
        'Wildlife herds move continuously; assert herd corridor occupancy rather than frozen pose.',
    },
  }),

  // 16. Dawn Horizon (Terrain v2)
  buildEntry({
    id: 'meadow-drift-dawn',
    title: 'Meadow Drift — Low-Star Dawn Haze & Arch Climb (v2)',
    reasonForInclusion:
      'Low star angle at dawn verifying Rayleigh in-scatter tint, arch base haze blend, and smooth v2 hills.',
    ringName: 'meadow-drift',
    classOrPreset: 'small',
    ringClass: 'small',
    terrainVersion: 2,
    overrides: PRESET_OVERRIDES.small,
    sector: 'bar-ba',
    xKm: -118.948,
    yKm: -44.8,
    altM: 134,
    yawDeg: 103.5,
    pitchDeg: 5,
    t: 0.255,
    tags: ['dawn', 'atmosphere', 'terrain-v2'],
    coverage: ['atmosphere-weather-life', 'small-cylinders'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:3bafd33e966517b7:77c3c39fa9336083',
      minTerrainHeightM: 115,
      maxTerrainHeightM: 140,
      expectedTerrainHeightM: 127.92,
      provinceStyle: 'banded-reach',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 17. Seasonal Autumn / Winter Snowline (Terrain v2)
  buildEntry({
    id: 'frost-archive-seasonal',
    title: 'Frost Archive — Seasonal Snow & Foliage Look (v2)',
    reasonForInclusion:
      'Controlled seasonal state verifying snow cover, leaf-tint shifts, and arch overview foliage continuity.',
    ringName: 'frost-archive',
    classOrPreset: 'tuned',
    ringClass: 'tuned',
    terrainVersion: 2,
    overrides: PRESET_OVERRIDES.tuned,
    sector: 'ba-gen',
    xKm: 372.433,
    yKm: 345.728,
    altM: 250,
    yawDeg: 141,
    pitchDeg: 4,
    t: 0.39,
    season: 'late-autumn',
    flags: ['season-look', 'overview-plants'],
    tags: ['seasonal', 'snow', 'terrain-v2'],
    coverage: ['atmosphere-weather-life', 'dense-forest'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:f178052ed5c2d09d:aa2be48bef2205ac',
      minTerrainHeightM: 225,
      maxTerrainHeightM: 255,
      expectedTerrainHeightM: 239.56,
      provinceStyle: 'banded-reach',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 18. Nocturnal / Night Starlight
  buildEntry({
    id: 'lantern-vale-night',
    title: 'Lantern Vale — Nocturnal Night & Lit Arch Reflection',
    reasonForInclusion:
      'Verifies night starfield exposure, shadowed landscape legibility, and distant sunlit arch contrast at t=0.92.',
    ringName: 'lantern-vale',
    classOrPreset: 'tuned',
    ringClass: 'tuned',
    overrides: PRESET_OVERRIDES.tuned,
    sector: 'ban-bin',
    xKm: -21.602,
    yKm: 0,
    altM: 94,
    yawDeg: 63.3,
    pitchDeg: 14,
    t: 0.92,
    tags: ['night', 'nocturnal', 'exposure'],
    coverage: ['atmosphere-weather-life', 'great-rings'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:919d7554cc734906:b317f82047983e26',
      minTerrainHeightM: 75,
      maxTerrainHeightM: 100,
      expectedTerrainHeightM: 85.62,
      provinceStyle: 'bloom-downs',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 19. Deliberately Difficult View (Steep Jagged Ridge + Grazing Backlight)
  buildEntry({
    id: 'cinder-ridge-difficult',
    title: 'Cinder Ridge — Difficult Backlit Grazing Needle-Sea Spire',
    reasonForInclusion:
      'Deliberately difficult view exposing silhouette aliasing, TAA disocclusion, and bloom stress on steep sunlit rock.',
    ringName: 'cinder-ridge',
    classOrPreset: 'tuned',
    ringClass: 'tuned',
    overrides: PRESET_OVERRIDES.tuned,
    sector: 'bes-len',
    xKm: 98.82,
    yKm: -357.12,
    altM: 458,
    yawDeg: 180,
    pitchDeg: 12,
    t: 0.265,
    tags: ['difficult-regression', 'needle-sea', 'backlit', 'bare-ridge'],
    coverage: ['bare-ridge', 'atmosphere-weather-life'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:864ac8aa01f9adf8:ca709d1a0e6dee37',
      minTerrainHeightM: 430,
      maxTerrainHeightM: 470,
      expectedTerrainHeightM: 451.68,
      provinceStyle: 'needle-sea',
      waterExpected: false,
      frameTargetRegion: 'center',
    },
  }),

  // 20. Orbital Class — Squares/Orbital Lighting
  buildEntry({
    id: 'gilded-arch-orbital',
    title: 'Gilded Arch — Orbital Ring High-Rim Panorama',
    reasonForInclusion:
      'Verifies classic orbital ring scale, rim cliffs, and orbital lighting across needle-sea peaks.',
    ringName: 'gilded-arch',
    classOrPreset: 'orbital',
    ringClass: 'orbital',
    overrides: PRESET_OVERRIDES.orbital,
    sector: 'bas-fi',
    xKm: -214.366,
    yKm: 417.152,
    altM: 210,
    yawDeg: 43.2,
    pitchDeg: 6,
    t: 0.41,
    tags: ['orbital', 'great-ring', 'rim'],
    coverage: ['great-rings', 'bare-ridge'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:0a964c747db3d328:bd55491d263ba2e0',
      minTerrainHeightM: 170,
      maxTerrainHeightM: 200,
      expectedTerrainHeightM: 184.19,
      provinceStyle: 'needle-sea',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 21. Ordinary Uncomposed Arrival
  buildEntry({
    id: 'sable-horizon-arrival',
    title: 'Sable Horizon — Ordinary Eye-Level Ring Arrival',
    reasonForInclusion:
      'Ordinary eye-level arrival shot guarding uncomposed baseline framing rather than elevated promotional perches.',
    ringName: 'sable-horizon',
    classOrPreset: 'orbital',
    ringClass: 'orbital',
    overrides: PRESET_OVERRIDES.orbital,
    sector: 'gi-ben',
    xKm: 66.074,
    yKm: 0,
    altM: 122.86,
    heightMode: 'above-terrain',
    yawDeg: 0,
    pitchDeg: 0,
    t: 0.35,
    tags: ['ordinary-arrival', 'orbital', 'eye-level'],
    coverage: ['great-rings'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:49f019bd040ec3a5:c66d9a1dd2b7efc2',
      minTerrainHeightM: 110,
      maxTerrainHeightM: 135,
      expectedTerrainHeightM: 121.16,
      provinceStyle: 'banded-reach',
      waterExpected: false,
      frameTargetRegion: 'horizon',
    },
  }),

  // 22. Banded O'Neill Cylinder (6 alternating land/window strips)
  buildEntry({
    id: 'lattice-drum-banded-cyl',
    title: "Lattice Drum — Banded 6-Strip O'Neill Cylinder",
    reasonForInclusion:
      'Verifies alternating 60-deg window skylight bands and stillwater-pans land strips on oneill-banded-v1.',
    ringName: 'lattice-drum',
    classOrPreset: 'bandedCylinder',
    ringClass: 'bishop',
    generator: 'oneill-banded-v1',
    overrides: PRESET_OVERRIDES.bandedCylinder,
    sector: 'ba-bil',
    xKm: -10.147,
    yKm: 8.96,
    altM: 168,
    yawDeg: 129.2,
    pitchDeg: 8,
    t: 0.45,
    tags: ['cylinder', 'oneill-banded', 'windows'],
    coverage: ['small-cylinders', 'open-desert'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:0aa4897b7dac2020:564b70bf5d19a31c',
      minTerrainHeightM: 135,
      maxTerrainHeightM: 165,
      expectedTerrainHeightM: 150.93,
      provinceStyle: 'stillwater-pans',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 23. Deep Enclosed Cylinder (50 km)
  buildEntry({
    id: 'abyss-drum-deep-cyl',
    title: 'Abyss Drum — 50 km Deep Cylinder Interior Scale',
    reasonForInclusion:
      'Tests 50 km deep-cylinder curvature, 0.7 g ocean basin horizon, and long interior atmospheric depth.',
    ringName: 'abyss-drum',
    classOrPreset: 'deepCylinder',
    ringClass: 'bishop',
    generator: 'oneill-habitat-v1',
    overrides: PRESET_OVERRIDES.deepCylinder,
    sector: 'ba-bil',
    xKm: -24.506,
    yKm: -7,
    altM: 128,
    yawDeg: 166.1,
    pitchDeg: 5,
    t: 0.48,
    tags: ['cylinder', 'deep-cylinder', 'scale'],
    coverage: ['small-cylinders'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:3f1929335c642a99:7f8ed4fb9fe7972b',
      minTerrainHeightM: 90,
      maxTerrainHeightM: 120,
      expectedTerrainHeightM: 103.93,
      provinceStyle: 'banded-reach',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),

  // 24. Topopolis Ribbon World
  buildEntry({
    id: 'serpent-braid-topopolis',
    title: 'Serpent Braid — 500 km Topopolis Interior Loop',
    reasonForInclusion:
      'Verifies topopolis-v1 generator curvature, narrow width containment, and rugged needle-sea relief.',
    ringName: 'serpent-braid',
    classOrPreset: 'topopolis',
    ringClass: 'bishop',
    generator: 'topopolis-v1',
    overrides: PRESET_OVERRIDES.topopolis,
    sector: 'ba-bos',
    xKm: -130.857,
    yKm: 50.536,
    altM: 105,
    yawDeg: 103.3,
    pitchDeg: 6,
    t: 0.4,
    tags: ['topopolis', 'cylinder', 'narrow-band'],
    coverage: ['small-cylinders', 'bare-ridge'],
    subsets: ['full'],
    expectations: {
      ringKey: '1-dev:f2a507f050a24c0c:add1b9d1c01b8ded',
      minTerrainHeightM: 65,
      maxTerrainHeightM: 95,
      expectedTerrainHeightM: 80.97,
      provinceStyle: 'needle-sea',
      waterExpected: false,
      frameTargetRegion: 'upper-band',
    },
  }),
] as const;
