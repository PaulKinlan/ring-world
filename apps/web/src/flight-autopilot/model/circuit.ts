// Scenic 4-stop circuit builder and shareable URL formatter (`#6978`).
import {
  absS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { FlightAutopilotHeightSampler } from '@arcward/sim';
import { resolveOneillBandPairs } from './corridor.ts';
import {
  clamp,
  clampAutopilotAltitudeM,
  INV_TILE_BASE,
  safeSampleHeight,
  wrapAutopilotAbsS,
} from './presets.ts';
import type {
  CircuitGeneratorProfile,
  FlightAutopilotCircuitPlan,
  FlightAutopilotCircuitWaypoint,
} from './types.ts';

/**
 * Builds a deterministic wrap-safe 4-stop scenic circuit from an explicit or fallback generator
 * profile. On O'Neill Option B cylinders (`bands >= 2`, normalizing even `6` & odd `3` -> `3L+3W`),
 * all 4 waypoints sit strictly inside habitable Land Strips and altitude targets clamp `<= 0.85 * R`.
 */
export function buildScenicCircuitFromProfile(
  rawGen: string,
  knownProfile: CircuitGeneratorProfile | undefined,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  originPos: RingPos,
  opts: {
    readonly sampleHeightM?: FlightAutopilotHeightSampler | null;
    readonly aglM?: number;
  } = {},
): FlightAutopilotCircuitPlan {
  const profile: CircuitGeneratorProfile = knownProfile ?? {
    title: `${rawGen.replace(/-v\d+$/i, '').replace(/[-_]+/g, ' ')} 4-Stop Circuit`,
    stops: ['Origin Leg', 'Ridge Crest', 'Valley Sweep', 'Horizon Return'],
    defaultAglM: 180,
    speedMps: 90,
  };
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > TILE_BASE_M
      ? spec.circumferenceM
      : 20_480;
  const halfW = Math.max(400, (Number.isFinite(spec.widthM) ? spec.widthM : 4_000) * 0.5);
  const maxU = spec.ends === 'caps' ? halfW * 0.72 : halfW * 0.84;
  const targetAglM = clampAutopilotAltitudeM(opts.aglM ?? profile.defaultAglM, spec);
  const bandPairs = resolveOneillBandPairs(spec);

  const makeStop = (
    rawS: number,
    rawU: number,
    label: string,
    aglScale: number,
  ): FlightAutopilotCircuitWaypoint => {
    const wrappedS = floorMod(rawS, C);
    const ts0 = Math.floor(wrappedS * INV_TILE_BASE);
    const s = wrappedS - ts0 * TILE_BASE_M;
    const u = clamp(rawU, -maxU, maxU);
    const groundH = Math.max(0, safeSampleHeight(opts.sampleHeightM, ts0, s, u));
    const legAglM = clampAutopilotAltitudeM(Math.round(targetAglM * aglScale), spec);
    const h = clampAutopilotAltitudeM(groundH + legAglM, spec);
    return {
      label,
      pos: normalisePos({ ts0, s, u, h }, C),
      targetAglM: legAglM,
      targetSpeedMps: profile.speedMps,
      arrivalRadiusM: 180,
    };
  };

  if (bandPairs > 0) {
    // Keep all 4 waypoints strictly inside the nearest habitable Land Strip (`phase in [0.16, 0.34]`)
    // forming a crisp axial-and-circumferential loop along the land corridor.
    const originS = wrapAutopilotAbsS(originPos, C);
    const pairIdx = Math.floor((originS / C) * bandPairs) % bandPairs;
    const stripWidthS = C / bandPairs;
    const baseStripS = pairIdx * stripWidthS;
    const uSpan = Math.min(2_600, maxU * 0.55);
    const baseU = clamp(Number.isFinite(originPos.u) ? originPos.u : 0, -maxU * 0.4, maxU * 0.4);
    const stripNum = pairIdx + 1;
    const waypoints: readonly FlightAutopilotCircuitWaypoint[] = [
      makeStop(
        baseStripS + stripWidthS * 0.2,
        baseU + uSpan * 0.45,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[0]}`,
        0.95,
      ),
      makeStop(
        baseStripS + stripWidthS * 0.34,
        baseU + uSpan * 0.75,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[1]}`,
        1.1,
      ),
      makeStop(
        baseStripS + stripWidthS * 0.32,
        baseU - uSpan * 0.45,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[2]}`,
        1.05,
      ),
      makeStop(
        baseStripS + stripWidthS * 0.18,
        baseU - uSpan * 0.15,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[3]}`,
        1.0,
      ),
    ];
    return { generatorId: rawGen, title: profile.title, waypoints };
  }

  const originS = wrapAutopilotAbsS(originPos, C);
  const safeOriginU = Number.isFinite(originPos.u) ? originPos.u : 0;
  const legS = Math.min(2_200, C * 0.08);
  const legU = Math.min(1_200, maxU * 0.45);
  const waypoints: readonly FlightAutopilotCircuitWaypoint[] = [
    makeStop(originS + legS * 0.55, safeOriginU + legU * 0.35, profile.stops[0], 0.9),
    makeStop(originS + legS * 1.15, safeOriginU + legU * 0.85, profile.stops[1], 1.15),
    makeStop(originS + legS * 1.7, safeOriginU - legU * 0.45, profile.stops[2], 1.05),
    makeStop(originS + legS * 0.35, safeOriginU - legU * 0.65, profile.stops[3], 1.0),
  ];
  return { generatorId: rawGen, title: profile.title, waypoints };
}

/** Builds a shareable Arcward URL capturing active Flight Autopilot circuit & contour settings. */
export function buildAutopilotCircuitShareUrl(
  spec: Pick<RingSpec, 'generator'> & { readonly circumferenceM?: number },
  pos: RingPos,
  opts: {
    readonly baseHref?: string;
    readonly pathname?: string;
    readonly loop?: boolean;
    readonly contourFollow?: boolean;
    readonly contourTargetAglM?: number;
    readonly stopNumber?: number;
  } = {},
): string {
  let url: URL;
  try {
    const candidate = new URL(opts.baseHref ?? 'https://arcward.app/r/');
    url =
      candidate.protocol === 'http:' || candidate.protocol === 'https:'
        ? candidate
        : new URL('https://arcward.app/r/');
  } catch {
    url = new URL('https://arcward.app/r/');
  }
  if (
    typeof opts.pathname === 'string' &&
    opts.pathname.startsWith('/') &&
    !opts.pathname.startsWith('//')
  ) {
    url.pathname = opts.pathname;
  }
  const flags = (url.searchParams.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (!flags.includes('flight-autopilot')) flags.push('flight-autopilot');
  url.searchParams.set('flags', flags.join(','));
  const rawS = absS(pos);
  const safeS = Number.isFinite(rawS)
    ? rawS
    : typeof spec.circumferenceM === 'number' &&
        Number.isFinite(spec.circumferenceM) &&
        spec.circumferenceM > 0
      ? wrapAutopilotAbsS(pos, spec.circumferenceM)
      : 0;
  url.searchParams.set('s', String(Math.round(safeS)));
  url.searchParams.set('u', String(Math.round(Number.isFinite(pos.u) ? pos.u : 0)));
  url.searchParams.set('alt', String(Math.round(Number.isFinite(pos.h) ? pos.h : 0)));
  if (spec.generator && spec.generator !== DEFAULT_WORLD_GENERATOR) {
    url.searchParams.set('generator', spec.generator);
  }
  url.searchParams.set('apMode', 'circuit');
  url.searchParams.set('apLoop', opts.loop === false ? '0' : '1');
  url.searchParams.set('apContour', opts.contourFollow === false ? '0' : '1');
  if (typeof opts.contourTargetAglM === 'number' && Number.isFinite(opts.contourTargetAglM)) {
    url.searchParams.set('apAgl', String(Math.round(opts.contourTargetAglM)));
  }
  if (typeof opts.stopNumber === 'number' && Number.isFinite(opts.stopNumber)) {
    url.searchParams.set('apStop', String(Math.max(1, Math.floor(opts.stopNumber))));
  }
  return url.toString();
}
