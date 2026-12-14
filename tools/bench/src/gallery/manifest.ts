import { GALLERY_ENTRIES_PART_A } from './manifest-worlds-a.ts';
import { GALLERY_ENTRIES_PART_B } from './manifest-worlds-b.ts';
import type { GalleryEntry, PreservedReferenceView } from './types.ts';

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

/**
 * Curated 24-world deterministic gallery (24 distinct `ringKey`s, zero shared seeds).
 * Pilot (`pilot`: 3 entries) -> Quick (`quick`: 6 entries) -> Full (`full`: all 24 worlds).
 */
export const GALLERY_ENTRIES: readonly GalleryEntry[] = [
  ...GALLERY_ENTRIES_PART_A,
  ...GALLERY_ENTRIES_PART_B,
];
