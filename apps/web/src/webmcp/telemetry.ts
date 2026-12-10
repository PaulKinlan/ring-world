// Live environment telemetry (`arcward_get_environment_telemetry`) and pluggable world generator
// preview (`arcward_preview_world_generator`) for WebMCP v3 (`?flags=webmcp`).
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  floorMod,
  type RingEnds,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, listWorldGenerators, ringContext, type WorldGenerator } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { tAt } from '../world.ts';
import { describeWebMcpHabitat } from './habitat.ts';
import type {
  WebMcpEnvironmentTelemetryResponse,
  WebMcpLiveActivitySnapshot,
  WebMcpPreviewWorldGeneratorResponse,
  WebMcpSolarPhase,
  WebMcpWeatherTelemetry,
} from './types.ts';

/** CustomEvent name dispatched on `window` by `?flags=weather` whenever local weather updates. */
export const WEBMCP_WEATHER_EVENT = 'arcward:weather';

export const WEBMCP_BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';
export const WEBMCP_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
export const WEBMCP_TRANSIT_RIDE_EVENT = 'arcward:transit-ride';
export const WEBMCP_DIG_SALVAGE_EVENT = 'arcward:dig-salvage-yield';
export const WEBMCP_SYSTEM_SPACE_EVENT = 'arcward:system-space-render';
export const WEBMCP_SHARED_WORLD_SYNC_EVENT = 'arcward:shared-world-sync';

export const WEBMCP_LIVE_ACTIVITY_EVENTS = [
  WEBMCP_BUILDING_ENCLOSURE_EVENT,
  WEBMCP_CRAFT_ENVELOPE_EVENT,
  WEBMCP_TRANSIT_RIDE_EVENT,
  WEBMCP_DIG_SALVAGE_EVENT,
  WEBMCP_SYSTEM_SPACE_EVENT,
  WEBMCP_SHARED_WORLD_SYNC_EVENT,
] as const;

const FLIGHT_REGIMES = new Set([
  'surface-aero',
  'stratosphere-blend',
  'exosphere-rcs',
  'orbital-handoff',
  'oneill-axial-lowg',
]);

const ACTIVE_TRANSIT_PHASES = new Set([
  'boarding',
  'tube-cruise',
  'rim-ascend',
  'rim-cruise',
  'arriving',
]);

export interface WebMcpLiveActivityTracker {
  applyEvent(eventType: string, detail: unknown): boolean;
  snapshot(): WebMcpLiveActivitySnapshot;
  reset(): void;
}

/** Tracks passive live M3/M4/M5/M6 DOM signals for `arcward_get_environment_telemetry` (v9). */
export function createWebMcpLiveActivityTracker(): WebMcpLiveActivityTracker {
  let shelter: WebMcpLiveActivitySnapshot['shelter'] = null;
  let flight: WebMcpLiveActivitySnapshot['flight'] = null;
  let transit: WebMcpLiveActivitySnapshot['transit'] = null;
  let digging: WebMcpLiveActivitySnapshot['digging'] = null;
  let systemSpace: WebMcpLiveActivitySnapshot['systemSpace'] = null;
  let sharedWorld: WebMcpLiveActivitySnapshot['sharedWorld'] = null;

  return {
    applyEvent(eventType: string, detail: unknown): boolean {
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return false;
      const rec = detail as Record<string, unknown>;
      if (eventType === WEBMCP_BUILDING_ENCLOSURE_EVENT) {
        const enclosure = Math.max(0, Math.min(1, finiteOrNull(rec.enclosure) ?? 0));
        const enclosed = rec.enclosed === true;
        const hearthLit = rec.hearthLit === true;
        const pressurized = rec.pressurized === true;
        shelter =
          enclosed || hearthLit || pressurized || enclosure >= 0.45
            ? { enclosed, hearthLit, pressurized, enclosure: round3(enclosure) }
            : null;
        return true;
      }
      if (eventType === WEBMCP_CRAFT_ENVELOPE_EVENT) {
        const rawRegime = typeof rec.regime === 'string' ? rec.regime.trim().toLowerCase() : '';
        if (!FLIGHT_REGIMES.has(rawRegime)) return false;
        flight = {
          regime: rawRegime as NonNullable<WebMcpLiveActivitySnapshot['flight']>['regime'],
          altitudeM: round1(Math.max(0, finiteOrNull(rec.altitudeM) ?? 0)),
          rcsAuthority: round3(Math.max(0, Math.min(1, finiteOrNull(rec.rcsAuthority) ?? 0))),
          orbitalHandoffReady: rec.orbitalHandoffReady === true,
          overOptionBWindow: rec.overOptionBWindow === true,
        };
        return true;
      }
      if (eventType === WEBMCP_TRANSIT_RIDE_EVENT) {
        if (rec.active === false) {
          transit = null;
          return true;
        }
        const ride =
          rec.ride && typeof rec.ride === 'object' && !Array.isArray(rec.ride)
            ? (rec.ride as Record<string, unknown>)
            : null;
        const phase = typeof ride?.phase === 'string' ? ride.phase.trim().toLowerCase() : '';
        if (!ride || phase === 'idle' || !ACTIVE_TRANSIT_PHASES.has(phase)) {
          transit = null;
          return true;
        }
        transit = {
          phase: phase as NonNullable<WebMcpLiveActivitySnapshot['transit']>['phase'],
          toName: typeof ride.toName === 'string' ? ride.toName.trim().slice(0, 48) : '',
          speedKms: round1(Math.max(0, finiteOrNull(ride.speedKms) ?? 0)),
        };
        return true;
      }
      if (eventType === WEBMCP_DIG_SALVAGE_EVENT) {
        const vol = finiteOrNull(rec.excavatedVolumeM3) ?? 0;
        if (rec.active === false || vol <= 0) {
          digging = null;
          return true;
        }
        digging = {
          stratum: typeof rec.stratum === 'string' ? rec.stratum.trim().slice(0, 32) : 'terrain',
          excavatedVolumeM3: round3(vol),
          depthBelowSurfaceM: round1(Math.max(0, finiteOrNull(rec.depthBelowSurfaceM) ?? 0)),
        };
        return true;
      }
      if (eventType === WEBMCP_SYSTEM_SPACE_EVENT) {
        if (rec.active !== true) {
          systemSpace = null;
          return true;
        }
        systemSpace = {
          active: true,
          launchArcProgress: round3(
            Math.max(0, Math.min(1, finiteOrNull(rec.launchArcProgress) ?? 0)),
          ),
          gateApproach01: round3(Math.max(0, Math.min(1, finiteOrNull(rec.gateApproach01) ?? 0))),
          mirrorDeploy: round3(Math.max(0, Math.min(1, finiteOrNull(rec.mirrorDeploy) ?? 0))),
        };
        return true;
      }
      if (eventType === WEBMCP_SHARED_WORLD_SYNC_EVENT) {
        const activeRegionCount = Array.isArray(rec.activeRegions)
          ? rec.activeRegions.length
          : Math.max(0, Math.floor(finiteOrNull(rec.activeRegions) ?? 0));
        const rejectedCount = Math.max(0, Math.floor(finiteOrNull(rec.rejectedCount) ?? 0));
        const evictedCount = Math.max(0, Math.floor(finiteOrNull(rec.evictedCount) ?? 0));
        sharedWorld = {
          sharedMode: Boolean(rec.sharedMode),
          ringKey: typeof rec.ringKey === 'string' ? rec.ringKey.trim().toLowerCase() : '',
          activeRegionCount,
          handoffCount: Math.max(0, Math.floor(finiteOrNull(rec.handoffCount) ?? 0)),
          rollbackCount: Math.max(rejectedCount, evictedCount),
          online: rec.online !== false,
        };
        return true;
      }
      return false;
    },
    snapshot(): WebMcpLiveActivitySnapshot {
      return { shelter, flight, transit, digging, systemSpace, sharedWorld };
    },
    reset(): void {
      shelter = null;
      flight = null;
      transit = null;
      digging = null;
      systemSpace = null;
      sharedWorld = null;
    },
  };
}

const MIN_PREVIEW_SAMPLES = 16;
const MAX_PREVIEW_SAMPLES = 64;
const DEFAULT_PREVIEW_SAMPLES = 32;

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round3(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1_000) / 1_000 : 0;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Normalizes a live `arcward:weather` event payload (supporting both `WeatherHudSnapshot`
 * with `.severity` and raw numeric snapshots carrying `stormCellDistM`/`precipRate`/`windSpeedMps`).
 */
export function parseWebMcpWeatherSnapshot(detail: unknown): WebMcpWeatherTelemetry | null {
  if (!detail || typeof detail !== 'object') return null;
  const rec = detail as Record<string, unknown>;
  const stormCellDistM = finiteOrNull(rec.stormCellDistM);
  const precipRate = finiteOrNull(rec.precipRate);
  const windSpeedMps = finiteOrNull(rec.windSpeedMps);
  const cloudCover = finiteOrNull(rec.cloudCover);
  const visibilityM = finiteOrNull(rec.visibilityM);
  const explicitSeverity =
    typeof rec.severity === 'string' && rec.severity.length > 0 ? rec.severity : null;

  if (
    explicitSeverity === null &&
    stormCellDistM === null &&
    precipRate === null &&
    windSpeedMps === null
  ) {
    return null;
  }

  let severity = explicitSeverity ?? 'calm';
  if (explicitSeverity === null) {
    if (stormCellDistM !== null && stormCellDistM < 8_000) {
      severity = 'warning';
    } else if (
      (precipRate !== null && precipRate >= 0.35) ||
      (windSpeedMps !== null && windSpeedMps >= 14)
    ) {
      severity = 'watch';
    }
  }

  return {
    severity,
    ringKey: typeof rec.ringKey === 'string' ? rec.ringKey : '',
    precipKind: typeof rec.precipKind === 'string' ? rec.precipKind : 'none',
    precipRate: precipRate !== null ? round3(precipRate) : 0,
    windSpeedMps: windSpeedMps !== null ? round1(windSpeedMps) : 0,
    cloudCover: cloudCover !== null ? round3(cloudCover) : 0,
    visibilityM: visibilityM !== null ? round1(visibilityM) : 0,
    stormCellDistM: stormCellDistM !== null ? round1(stormCellDistM) : null,
    forecastSummary: typeof rec.forecastSummary === 'string' ? rec.forecastSummary : '',
  };
}

/** Classifies local solar day fraction `t in [0, 1)` (`0` = midnight, `0.5` = noon). */
export function solarPhaseFromDayFraction(dayFraction: number): WebMcpSolarPhase {
  const f = floorMod(Number.isFinite(dayFraction) ? dayFraction : 0.5, 1);
  if (f < 0.18 || f >= 0.82) return 'night';
  if (f < 0.3) return 'dawn';
  if (f < 0.7) return 'day';
  return 'dusk';
}

/**
 * Builds rich structured live environment telemetry for `arcward_get_environment_telemetry`:
 * active habitat geometry, exact `g(h)` gravity, `tAt()` daylight & solar phase, latest
 * `arcward:weather` snapshot, active feature flags, and land-vs-window strip classification.
 */
export function buildWebMcpEnvironmentTelemetry(
  app: App,
  latestWeather: WebMcpWeatherTelemetry | null,
  liveActivity?: WebMcpLiveActivitySnapshot | null,
): WebMcpEnvironmentTelemetryResponse | null {
  const spec = app?.spec;
  if (!spec) return null;

  const live = app.readLiveView?.();
  const cur = app.readCurrentView?.();
  const pos: RingPos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
  const timeS = typeof cur?.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;

  const rawDayFraction = tAt(spec, pos, timeS);
  const dayFraction = floorMod(Number.isFinite(rawDayFraction) ? rawDayFraction : 0.5, 1);
  const daylight = 0.5 - 0.5 * Math.cos(2 * Math.PI * dayFraction);
  const phase = solarPhaseFromDayFraction(dayFraction);

  const rawFlags = Array.isArray(app.flags)
    ? app.flags
    : Array.isArray(app.address?.flags)
      ? app.address.flags
      : [];
  const activeFlags = rawFlags.filter((f): f is string => typeof f === 'string' && f.length > 0);

  return {
    ring: app.address?.ring ?? '',
    pos: {
      ts0: pos.ts0,
      s: round1(pos.s),
      u: round1(pos.u),
      h: round1(pos.h),
    },
    radiusM: round1(spec.radiusM),
    circumferenceM: round1(spec.circumferenceM),
    habitat: describeWebMcpHabitat(spec, pos),
    solar: {
      timeS: round1(timeS),
      dayFraction: round3(dayFraction),
      daylight: round3(daylight),
      phase,
    },
    weather: latestWeather,
    ...(liveActivity ? { liveActivity } : {}),
    activeFlags,
  };
}

export interface PreviewWorldGeneratorInput {
  readonly generator: string;
  readonly seed?: string;
  readonly ends?: RingEnds;
  readonly bands?: number;
  readonly samples?: number;
}

export type PreviewWorldGeneratorOutcome =
  | { readonly ok: true; readonly result: WebMcpPreviewWorldGeneratorResponse }
  | { readonly ok: false; readonly error: string };

function sanitizeRingSlug(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : fallback;
}

function buildPreviewSpec(
  gen: WorldGenerator,
  slug: string,
  ends: RingEnds,
  bands: number,
): RingSpec {
  if (ends === 'caps') {
    const base = bands >= 2 ? cylinderPresets.islandThreeBanded : cylinderPresets.islandThree;
    return ringSpecFromName(slug, {
      ...base,
      ends: 'caps',
      bands,
      generator: gen.id,
    }).spec;
  }
  return ringSpecFromName(slug, {
    ringClass: 'tuned',
    ends: 'rim',
    bands: DEFAULT_RING_BANDS,
    generator: gen.id,
  }).spec;
}

/**
 * Evaluates a registered `@arcward/worldgen` generator over a compact deterministic terrain grid
 * and produces a validated shareable launch URL for `arcward_preview_world_generator`.
 */
export function previewWebMcpWorldGenerator(
  input: PreviewWorldGeneratorInput,
): PreviewWorldGeneratorOutcome {
  const registered = listWorldGenerators();
  const gen = registered.find((g) => g.id === input.generator);
  if (!gen) {
    const ids = registered.map((g) => g.id).join(', ');
    return {
      ok: false,
      error: `Unknown world generator "${input.generator}". Available generators: ${ids}.`,
    };
  }

  const supportsRim = gen.supportsEnds.includes('rim');
  const supportsCaps = gen.supportsEnds.includes('caps');
  const defaultEnds: RingEnds =
    gen.id.includes('oneill') && supportsCaps ? 'caps' : (gen.supportsEnds[0] ?? DEFAULT_RING_ENDS);
  const ends: RingEnds = input.ends ?? defaultEnds;

  if (!gen.supportsEnds.includes(ends)) {
    return {
      ok: false,
      error: `Generator "${gen.id}" does not support ends="${ends}" (supported: ${gen.supportsEnds.join(', ')}).`,
    };
  }

  const defaultBands = gen.id.includes('banded') ? 6 : DEFAULT_RING_BANDS;
  const bands =
    ends === 'caps'
      ? input.bands !== undefined && Number.isFinite(input.bands)
        ? Math.max(1, Math.min(12, Math.floor(input.bands)))
        : defaultBands
      : DEFAULT_RING_BANDS;

  const seed = sanitizeRingSlug(input.seed, gen.id);
  const spec = buildPreviewSpec(gen, seed, ends, bands);
  const ctx = ringContext(spec);

  const requestedSamples =
    input.samples !== undefined && Number.isFinite(input.samples)
      ? Math.max(MIN_PREVIEW_SAMPLES, Math.min(MAX_PREVIEW_SAMPLES, Math.floor(input.samples)))
      : DEFAULT_PREVIEW_SAMPLES;
  const uSteps = 4;
  const sSteps = Math.max(4, Math.ceil(requestedSamples / uSteps));

  // Sample across habitable land (on Option B banded cylinders, focus on Land Strip 0 so the
  // terrain profile reflects actual topography rather than window cutouts).
  const isBandedCaps = ends === 'caps' && bands >= 2;
  const stripCount = isBandedCaps ? (bands % 2 === 0 ? bands : bands * 2) : 1;
  const sSpanM = isBandedCaps
    ? (spec.circumferenceM / stripCount) * 0.8
    : Math.min(spec.circumferenceM * 0.5, 48_000);
  const sStartM = isBandedCaps ? (spec.circumferenceM / stripCount) * 0.1 : 0;
  const uSpanM = Math.min(spec.widthM * 0.7, 24_000);

  let minElevationM = Number.POSITIVE_INFINITY;
  let maxElevationM = Number.NEGATIVE_INFINITY;
  let sumElevationM = 0;
  let oceanSamples = 0;
  let sampleCount = 0;

  for (let si = 0; si < sSteps; si++) {
    const absSM = sStartM + (sSteps > 1 ? (si / (sSteps - 1)) * sSpanM : 0);
    const ts0 = Math.floor(absSM / TILE_BASE_M);
    const s = absSM - ts0 * TILE_BASE_M;
    for (let ui = 0; ui < uSteps; ui++) {
      const uFrac = uSteps > 1 ? ui / (uSteps - 1) - 0.5 : 0;
      const u = uFrac * uSpanM;
      const rawH = heightAt(ctx, ts0, s, u);
      const h = Number.isFinite(rawH) ? rawH : 0;
      if (h < minElevationM) minElevationM = h;
      if (h > maxElevationM) maxElevationM = h;
      sumElevationM += h;
      if (h <= 0) oceanSamples++;
      sampleCount++;
    }
  }

  const flags = ends === 'caps' ? ['living-explore', 'oneill-cylinder'] : ['living-explore'];
  const params = new URLSearchParams();
  params.set('flags', flags.join(','));
  params.set('gen', gen.id);
  if (ends === 'caps') {
    params.set('ends', 'caps');
    params.set('bands', String(bands));
    params.set('cylinder', bands >= 2 ? 'island-three-banded' : 'island-three');
  }
  const launchUrl = `/r/${encodeURIComponent(seed)}?${params.toString()}`;

  return {
    ok: true,
    result: {
      generator: {
        id: gen.id,
        title: gen.label,
        summary: gen.summary,
        compatibleEnds: [...gen.supportsEnds],
        supportsRim,
        supportsCaps,
        defaultBands,
      },
      config: {
        seed,
        ends,
        bands,
        radiusM: round1(spec.radiusM),
        circumferenceM: round1(spec.circumferenceM),
        widthM: round1(spec.widthM),
        gravityG: round3(spec.gravityG),
      },
      terrain: {
        sampleCount,
        minElevationM: round1(sampleCount > 0 ? minElevationM : 0),
        maxElevationM: round1(sampleCount > 0 ? maxElevationM : 0),
        meanElevationM: round1(sampleCount > 0 ? sumElevationM / sampleCount : 0),
        oceanFraction: round3(sampleCount > 0 ? oceanSamples / sampleCount : 0),
      },
      launchUrl,
    },
  };
}
