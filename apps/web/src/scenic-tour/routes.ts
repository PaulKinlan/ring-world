// World-aware deterministic scenic tour routes for `?flags=scenic-tour`.
// Generates 5 tailored stops for Open Ringworlds vs O'Neill Cylinders (Option A & Option B)
// using WeakMap-cached `@arcward/worldgen` terrain heights and wrap-safe ring coordinates.
import { type Ground, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { groundFor, ringContext } from '@arcward/worldgen';

export const SCENIC_TOUR_FLAG = 'scenic-tour';
export const SCENIC_TOUR_HOTKEY_CODE = 'KeyU';

const RIM_MARGIN_M = 160;

export type ScenicTourWorldKind = 'ringworld' | 'oneill-continuous' | 'oneill-banded';

export interface ScenicTourStop {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly pos: RingPos;
  /** `[yawRad, pitchRad]` camera orientation at this stop. */
  readonly look: readonly [number, number];
  /** Seconds to pause calmly at this viewpoint before transiting. */
  readonly dwellS: number;
  /** Seconds to glide smoothly from this stop to the next stop. */
  readonly transitS: number;
}

export interface ScenicTourRoute {
  readonly kind: ScenicTourWorldKind;
  readonly title: string;
  readonly stops: readonly ScenicTourStop[];
}

export interface BuildScenicTourOptions {
  readonly ground?: Ground | null;
}

const groundCache = new WeakMap<RingSpec, Ground>();

function getGround(spec: RingSpec): Ground {
  let g = groundCache.get(spec);
  if (!g) {
    g = groundFor(ringContext(spec));
    groundCache.set(spec, g);
  }
  return g;
}

function clampU(u: number, spec: RingSpec): number {
  const halfW = spec.widthM * 0.5;
  const limit = halfW > RIM_MARGIN_M ? halfW - RIM_MARGIN_M : halfW * 0.85;
  if (!Number.isFinite(u)) return 0;
  return Math.max(-limit, Math.min(limit, u));
}

function wrapAt(spec: RingSpec, base: RingPos, ds: number, du: number, h: number): RingPos {
  const n = normalisePos(
    {
      ts0: base.ts0,
      s: base.s + ds,
      u: clampU(base.u + du, spec),
      h: Number.isFinite(h) ? h : 0,
    },
    spec.circumferenceM,
  );
  return { ts0: n.ts0, s: n.s, u: clampU(n.u, spec), h: n.h };
}

function safeGroundH(ground: Ground, pos: Readonly<RingPos>): number {
  try {
    const h = ground.heightAt(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

export function classifyScenicWorldKind(spec: RingSpec): ScenicTourWorldKind {
  if (spec.ends !== 'caps') return 'ringworld';
  const bands = spec.bands ?? 1;
  return bands >= 2 && bands % 2 === 0 ? 'oneill-banded' : 'oneill-continuous';
}

function buildOneillRoute(spec: RingSpec, origin: RingPos, ground: Ground): ScenicTourRoute {
  const kind = classifyScenicWorldKind(spec);
  const C = spec.circumferenceM;
  const R = Math.max(200, spec.radiusM);
  const halfW = Math.max(400, spec.widthM * 0.5);
  const bands = spec.bands ?? 1;
  const bandPairs = bands >= 2 && bands % 2 === 0 ? bands / 2 : 0;

  // Stop 1: Land-strip valley floor (centered in Land Strip 0 when banded).
  const landStripS = bandPairs > 0 ? C / (4 * bandPairs) : origin.ts0 * 64 + origin.s;
  const valleyBase = normalisePos({ ts0: 0, s: landStripS, u: 0, h: 0 }, C);
  const valleyH = Math.max(0, safeGroundH(ground, valleyBase)) + 24;
  const stop1: ScenicTourStop = {
    id: 'valley-floor',
    label: 'Land-Strip Valley Floor',
    subtitle: 'Curving interior valley beneath the rotating cylinder sky',
    pos: { ...valleyBase, h: valleyH },
    look: [Math.PI * 0.5, 0.08],
    dwellS: 4.5,
    transitS: 7.0,
  };

  // Stop 2: Window-Strip & 45° Solar Mirror Vista (Option B) or Inner Arch Rise (Option A).
  const windowS = bandPairs > 0 ? (C * 0.55) / bandPairs : landStripS + C * 0.12;
  const windowBase = normalisePos({ ts0: 0, s: windowS, u: clampU(halfW * 0.12, spec), h: 0 }, C);
  const windowH = Math.max(0, safeGroundH(ground, windowBase)) + 95;
  const stop2: ScenicTourStop = {
    id: bandPairs > 0 ? 'window-mirror-vista' : 'inner-cylinder-arch',
    label: bandPairs > 0 ? 'Window Strip & 45° Mirror' : 'Inner Cylinder Arch',
    subtitle:
      bandPairs > 0
        ? 'Glazed star-window panel and sunlit 45° external solar mirror'
        : 'Continuous green bowl curving seamlessly overhead',
    pos: { ...windowBase, h: windowH },
    look: [bandPairs > 0 ? 0.35 : Math.PI * 0.5, 0.22],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: Axial Microgravity Corridor (h = 0.65 * R toward 0g central axis).
  const axialH = Math.max(180, Math.min(R * 0.65, 2_400));
  const axialBase = normalisePos({ ts0: 0, s: landStripS + C * 0.04, u: 0, h: axialH }, C);
  const stop3: ScenicTourStop = {
    id: 'axial-microgravity',
    label: 'Axial Microgravity Corridor',
    subtitle: 'Low-g flight corridor looking straight down the central spin axis',
    pos: axialBase,
    look: [Math.PI * 0.5, -0.06],
    dwellS: 5.0,
    transitS: 8.5,
  };

  // Stop 4: End-Cap Spoke Approach (approaching +W/2 hemispherical cap).
  const capU = clampU(halfW * 0.72, spec);
  const capBase = normalisePos({ ts0: 0, s: landStripS, u: capU, h: 0 }, C);
  const capH = Math.max(120, Math.min(R * 0.32, safeGroundH(ground, capBase) + 220));
  const stop4: ScenicTourStop = {
    id: 'endcap-approach',
    label: 'End-Cap Spoke Approach',
    subtitle: 'Terraced hemispherical end-cap and axial docking hub',
    pos: { ...capBase, h: capH },
    look: [Math.PI * 0.5, 0.04],
    dwellS: 4.5,
    transitS: 8.0,
  };

  // Stop 5: Panoramic Cylinder Sweep.
  const sweepU = clampU(-halfW * 0.35, spec);
  const sweepBase = normalisePos({ ts0: 0, s: landStripS + C * 0.16, u: sweepU, h: 0 }, C);
  const sweepH = Math.max(140, Math.min(R * 0.42, 900));
  const stop5: ScenicTourStop = {
    id: 'cylinder-sweep',
    label: 'Panoramic Cylinder Sweep',
    subtitle: 'Full-habitat sweep across land bands, clouds, and end-caps',
    pos: { ...sweepBase, h: sweepH },
    look: [-0.45, -0.14],
    dwellS: 5.0,
    transitS: 8.0,
  };

  return {
    kind,
    title: kind === 'oneill-banded' ? "O'Neill Banded Habitat Tour" : "O'Neill Habitat Tour",
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}

function buildRingworldRoute(spec: RingSpec, origin: RingPos, ground: Ground): ScenicTourRoute {
  const safeOrigin = wrapAt(spec, origin, 0, 0, origin.h);

  // Stop 1: Coastal Bay Glide — low grazing flight over shoreline/water elevation.
  const bayPos = wrapAt(spec, safeOrigin, 180, -120, 0);
  const bayH = Math.max(0, safeGroundH(ground, bayPos)) + 42;
  const stop1: ScenicTourStop = {
    id: 'coastal-bay-glide',
    label: 'Coastal Bay Glide',
    subtitle: 'Low flight above turquoise bays and sculpted coastlines',
    pos: { ...bayPos, h: bayH },
    look: [0.18, -0.14],
    dwellS: 4.5,
    transitS: 7.5,
  };

  // Stop 2: Highland Overlook — pick highest nearby ridge crest across a 12-ray local scan.
  let bestPeakPos = wrapAt(spec, safeOrigin, 680, 260, 0);
  let bestPeakH = safeGroundH(ground, bestPeakPos);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const cand = wrapAt(spec, safeOrigin, Math.cos(a) * 720, Math.sin(a) * 720, 0);
    const h = safeGroundH(ground, cand);
    if (h > bestPeakH) {
      bestPeakH = h;
      bestPeakPos = cand;
    }
  }
  const stop2: ScenicTourStop = {
    id: 'highland-overlook',
    label: 'Highland Overlook',
    subtitle: `Cresting local ridge topography (${Math.round(bestPeakH)} m elevation)`,
    pos: { ...bestPeakPos, h: Math.max(0, bestPeakH) + 52 },
    look: [0.65, -0.16],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: River Valley Cascade — gliding across mid-valley terrain.
  const valleyPos = wrapAt(spec, safeOrigin, 1_450, -340, 0);
  const valleyH = Math.max(0, safeGroundH(ground, valleyPos)) + 68;
  const stop3: ScenicTourStop = {
    id: 'river-valley-cascade',
    label: 'River Valley Cascade',
    subtitle: 'Sweeping across carved river valleys and forested terraces',
    pos: { ...valleyPos, h: valleyH },
    look: [-0.25, -0.15],
    dwellS: 4.5,
    transitS: 8.0,
  };

  // Stop 4: Dawn Arch Vista — elevated skyward framing of the sunlit overhead arch.
  const archPos = wrapAt(spec, safeOrigin, 2_150, 140, 0);
  const archH = Math.max(0, safeGroundH(ground, archPos)) + 165;
  const stop4: ScenicTourStop = {
    id: 'dawn-arch-vista',
    label: 'Dawn Arch Vista',
    subtitle: 'Framing the sunlit Ringworld arch and terminator bands overhead',
    pos: { ...archPos, h: archH },
    look: [0.05, 0.28],
    dwellS: 5.5,
    transitS: 9.0,
  };

  // Stop 5: High-Altitude Horizon Cruise (650 m AGL showcasing 150 km clouds, bathymetry & 5.2 km trees).
  const cruisePos = wrapAt(spec, safeOrigin, 3_100, -180, 0);
  const cruiseH = Math.max(0, safeGroundH(ground, cruisePos)) + 650;
  const stop5: ScenicTourStop = {
    id: 'high-altitude-cruise',
    label: 'High-Altitude Horizon Cruise',
    subtitle: '650 m AGL cruise across distant clouds, cobalt seas, and canopy ridges',
    pos: { ...cruisePos, h: cruiseH },
    look: [0.12, -0.18],
    dwellS: 5.5,
    transitS: 9.5,
  };

  return {
    kind: 'ringworld',
    title: 'Ringworld Scenic Flyover',
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}

/** Builds a deterministic 5-stop scenic flyover route tailored to `spec` around `originPos`. */
export function buildScenicTourRoute(
  spec: RingSpec,
  originPos: RingPos,
  opts: BuildScenicTourOptions = {},
): ScenicTourRoute {
  const ground = opts.ground ?? getGround(spec);
  if (spec.ends === 'caps') {
    return buildOneillRoute(spec, originPos, ground);
  }
  return buildRingworldRoute(spec, originPos, ground);
}
