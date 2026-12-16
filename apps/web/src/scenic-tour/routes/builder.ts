import {
  DEFAULT_WORLD_GENERATOR,
  type Ground,
  normalisePos,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import {
  clampCylinderH,
  clampU,
  classifyOneillWorldKind,
  normalizeOptionBBandPairs,
  safeGroundH,
  scaleAgl,
  wrapAt,
  wrapScenicAbsS,
} from './geometry.ts';
import { formatGeneratorDisplayName } from './profiles.ts';
import {
  CYLINDER_AXIAL_CORE_H_FRAC,
  CYLINDER_MAX_H_FRAC,
  CYLINDER_MAX_U_FRAC,
  SCENIC_ALTITUDE_PROFILE_SCALES,
  type ScenicAltitudeProfile,
  type ScenicCylinderTourRoute,
  type ScenicGeneratorTourProfile,
  type ScenicStopRoutePayload,
  type ScenicTourStop,
} from './types.ts';

/** Builds a 5-stop scenic flythrough for O'Neill Continuous and Option B Banded habitats. */
export function buildOneillRoute(
  spec: RingSpec,
  origin: RingPos,
  ground: Ground,
  altitudeProfile: ScenicAltitudeProfile,
): ScenicCylinderTourRoute {
  const kind = classifyOneillWorldKind(spec);
  const generatorId = (spec.generator ?? DEFAULT_WORLD_GENERATOR).trim().toLowerCase();
  const C = spec.circumferenceM;
  const R = Math.max(200, spec.radiusM);
  const halfW = Math.max(400, spec.widthM * 0.5);
  const bandPairs = normalizeOptionBBandPairs(spec);
  const altScale = SCENIC_ALTITUDE_PROFILE_SCALES[altitudeProfile];

  // Stop 1: Land-Strip Overlook (centered safely in Land Strip 1 at phase 0.25 when banded).
  const landStripS = bandPairs > 0 ? C / (4 * bandPairs) : wrapScenicAbsS(origin, C);
  const valleyBase = normalisePos({ ts0: 0, s: landStripS, u: 0, h: 0 }, C);
  const valleyH = clampCylinderH(
    Math.max(0, safeGroundH(ground, valleyBase)) + scaleAgl(26, altitudeProfile),
    R,
  );
  const stop1: ScenicTourStop = {
    id: 'valley-floor',
    label: bandPairs > 0 ? 'Land Strip Overlook' : 'Land-Strip Valley Glide',
    subtitle:
      bandPairs > 0
        ? `Centered above Land Strip 1/${bandPairs} beneath rotating clouds and inverted hills`
        : 'Curving interior valley beneath the rotating cylinder sky',
    pos: { ...valleyBase, h: valleyH },
    look: [Math.PI * 0.5, 0.08],
    dwellS: 4.5,
    transitS: 7.0,
  };

  // Stop 2: Aerial Window & 45° Mirror Vista — perched safely on the Land Strip rim (phase 0.44 < 0.5)
  // gazing cleanly across the 60° glazed star-window toward the 45° external solar mirrors.
  const windowS = bandPairs > 0 ? (C * 0.44) / bandPairs : landStripS + C * 0.12;
  const windowBase = normalisePos({ ts0: 0, s: windowS, u: clampU(halfW * 0.12, spec), h: 0 }, C);
  const windowH = clampCylinderH(
    Math.max(0, safeGroundH(ground, windowBase)) + scaleAgl(95, altitudeProfile),
    R,
  );
  const stop2: ScenicTourStop = {
    id: bandPairs > 0 ? 'window-mirror-vista' : 'inner-cylinder-arch',
    label: bandPairs > 0 ? 'Aerial Window & 45° Mirror Vista' : 'Curved Valley Panorama',
    subtitle:
      bandPairs > 0
        ? `Skimming Land Strip 1 rim overlooking the 60° glazed star-window & 45° solar mirrors (${bandPairs}L+${bandPairs}W)`
        : 'Continuous green cylinder bowl curving seamlessly overhead',
    pos: { ...windowBase, h: windowH },
    look: [bandPairs > 0 ? 0.35 : Math.PI * 0.5, 0.22],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: High Zero-G Axis Panorama (h = 0.82 * R on Vista Cruise, strictly <= 0.85 * R, phase 0.35 in Land Strip 1).
  const axialTargetH =
    altitudeProfile === 'ridge-skim'
      ? R * 0.55
      : altitudeProfile === 'high-panorama'
        ? R * CYLINDER_MAX_H_FRAC
        : R * CYLINDER_AXIAL_CORE_H_FRAC;
  const axialH = clampCylinderH(axialTargetH, R);
  const axialS = bandPairs > 0 ? (C * 0.35) / bandPairs : landStripS + C * 0.04;
  const axialBase = normalisePos({ ts0: 0, s: axialS, u: 0, h: axialH }, C);
  const stop3: ScenicTourStop = {
    id: 'axial-microgravity',
    label: 'High Zero-G Axis Panorama',
    subtitle:
      bandPairs > 0
        ? `Weightless spin-axis vista framing all ${bandPairs} alternating land and glass bands`
        : 'Weightless drift near the spin axis overlooking the inverted sky-valley',
    pos: axialBase,
    look: [Math.PI * 0.5, -0.06],
    dwellS: 5.0,
    transitS: 8.5,
  };

  // Stop 4: End-Cap Basin Approach (strictly within |u| <= 0.42 * W and Land Strip 1 center).
  const capU = clampU(spec.widthM * CYLINDER_MAX_U_FRAC, spec);
  const capBase = normalisePos({ ts0: 0, s: landStripS, u: capU, h: 0 }, C);
  const capH = clampCylinderH(
    Math.max(
      90,
      Math.min(
        R * (0.32 * Math.min(1.4, altScale)),
        safeGroundH(ground, capBase) + scaleAgl(220, altitudeProfile),
      ),
    ),
    R,
  );
  const stop4: ScenicTourStop = {
    id: 'endcap-approach',
    label: 'End-Cap Basin Approach',
    subtitle: 'Framing the terraced hemispherical end-cap wall and axial docking hub',
    pos: { ...capBase, h: capH },
    look: [Math.PI * 0.5, 0.04],
    dwellS: 4.5,
    transitS: 8.0,
  };

  // Stop 5: Opposite Land Strip Ridge (lands squarely on opposite land-strip center phase 0.25 on Option B!).
  const sweepU = clampU(-spec.widthM * 0.18, spec);
  const oppStripIdx = bandPairs > 0 ? Math.max(1, Math.floor(bandPairs / 2)) % bandPairs : 0;
  const oppStripS = bandPairs > 0 ? ((oppStripIdx + 0.25) / bandPairs) * C : landStripS + C * 0.5;
  const sweepBase = normalisePos({ ts0: 0, s: oppStripS, u: sweepU, h: 0 }, C);
  const sweepH = clampCylinderH(
    Math.max(
      110,
      Math.min(
        R * (0.42 * Math.min(1.4, altScale)),
        Math.max(0, safeGroundH(ground, sweepBase)) + scaleAgl(260, altitudeProfile),
      ),
    ),
    R,
  );
  const stop5: ScenicTourStop = {
    id: 'cylinder-sweep',
    label: bandPairs > 0 ? 'Opposite Land Strip Ridge' : 'Panoramic Cylinder Sweep',
    subtitle:
      bandPairs > 0
        ? `Banking onto Land Strip ${oppStripIdx + 1}/${bandPairs} overlooking the inverted habitat arch`
        : 'Full-habitat sweep across land bands, interior clouds, and end-caps',
    pos: { ...sweepBase, h: sweepH },
    look: [-0.45, -0.14],
    dwellS: 5.0,
    transitS: 8.0,
  };

  const genSuffix =
    generatorId !== 'oneill-v1' &&
    generatorId !== 'oneill-habitat-v1' &&
    generatorId !== 'oneill-banded-v1' &&
    generatorId !== 'ring-v1'
      ? ` · ${formatGeneratorDisplayName(generatorId)}`
      : '';

  return {
    kind,
    generatorId,
    altitudeProfile,
    title:
      (kind === 'oneill-banded'
        ? `O'Neill ${bandPairs}+${bandPairs} Banded Flythrough`
        : "O'Neill Habitat Tour") + genSuffix,
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}

/** Builds a 5-stop scenic flyover payload for open-arch ring worlds. */
export function buildOpenRingRoutePayload(
  spec: RingSpec,
  origin: RingPos,
  ground: Ground,
  altitudeProfile: ScenicAltitudeProfile,
  profile: ScenicGeneratorTourProfile,
): ScenicStopRoutePayload {
  const safeOrigin = wrapAt(spec, origin, 0, 0, origin.h);
  const [p1, p2, p3, p4, p5] = profile.stops;

  // Stop 1: Low coastal / canal / fjord skim.
  const bayPos = wrapAt(spec, safeOrigin, 180, -120, 0);
  const bayH = Math.max(0, safeGroundH(ground, bayPos)) + scaleAgl(p1.aglM, altitudeProfile);
  const stop1: ScenicTourStop = {
    id: 'coastal-bay-glide',
    label: p1.label,
    subtitle: p1.subtitle,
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
    label: p2.label,
    subtitle: `${p2.subtitle} (${Math.round(bestPeakH)} m elevation)`,
    pos: { ...bestPeakPos, h: Math.max(0, bestPeakH) + scaleAgl(p2.aglM, altitudeProfile) },
    look: [0.65, -0.16],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: Valley / gorge / tarn / reef channel sweep.
  const valleyPos = wrapAt(spec, safeOrigin, 1_450, -340, 0);
  const valleyH = Math.max(0, safeGroundH(ground, valleyPos)) + scaleAgl(p3.aglM, altitudeProfile);
  const stop3: ScenicTourStop = {
    id: 'river-valley-cascade',
    label: p3.label,
    subtitle: p3.subtitle,
    pos: { ...valleyPos, h: valleyH },
    look: [-0.25, -0.15],
    dwellS: 4.5,
    transitS: 8.0,
  };

  // Stop 4: Dawn Arch Vista — elevated skyward framing of the sunlit overhead arch.
  const archPos = wrapAt(spec, safeOrigin, 2_150, 140, 0);
  const archH = Math.max(0, safeGroundH(ground, archPos)) + scaleAgl(p4.aglM, altitudeProfile);
  const stop4: ScenicTourStop = {
    id: 'dawn-arch-vista',
    label: p4.label,
    subtitle: p4.subtitle,
    pos: { ...archPos, h: archH },
    look: [0.05, 0.28],
    dwellS: 5.5,
    transitS: 9.0,
  };

  // Stop 5: High-Altitude Horizon Cruise.
  const cruisePos = wrapAt(spec, safeOrigin, 3_100, -180, 0);
  const cruiseH = Math.max(0, safeGroundH(ground, cruisePos)) + scaleAgl(p5.aglM, altitudeProfile);
  const stop5: ScenicTourStop = {
    id: 'high-altitude-cruise',
    label: p5.label,
    subtitle: p5.subtitle,
    pos: { ...cruisePos, h: cruiseH },
    look: [0.12, -0.18],
    dwellS: 5.5,
    transitS: 9.5,
  };

  return {
    generatorId: profile.generatorId,
    altitudeProfile,
    title: profile.title,
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}
