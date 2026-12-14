// Candidate gathering, vehicle availability resolution, and `@arcward/worldgen` / `@arcward/light`
// / `@arcward/sim` environment adapter for `#5989` Ring Atlas Journey Planner.
import {
  absS,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  type WorldAddress,
} from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import { createLightSample, dayLengthS, lightAtInto } from '@arcward/light';
import { upcomingEvents } from '@arcward/sim';
import {
  createWater,
  createWeatherSample,
  groundFor,
  heroLandmarksNear,
  WEATHER_FLAG,
  weatherInto,
} from '@arcward/worldgen';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { loadWatched } from '../upcoming/store.ts';
import {
  buildWaypointShareUrl,
  normZero,
  resolveCuratedLandmarks,
  resolveEffectiveTravelSpeedMps,
  safeSignedDeltaS,
  type WaypointRecord,
} from '../waypoints/model.ts';
import { loadCustomWaypoints } from '../waypoints/storage.ts';
import type {
  JourneyEnvironmentAdapter,
  JourneyPlaceCandidate,
  JourneyPlanInput,
  JourneyTerrainWaterSample,
  JourneyVehicleAvailability,
  JourneyVehicleMode,
  JourneyWeatherSample,
} from './journey-types.ts';
import { buildAtlasLandmarks } from './types.ts';

export const DEDUP_RADIUS_M = 150;
const THREE_DAYS_S = 3 * 86_400;
const SUIT_SPEED_MPS = 24;

export function safeCircM(spec: RingSpec | null | undefined): number {
  const c = spec?.circumferenceM;
  return typeof c === 'number' && Number.isFinite(c) && c > 0 ? c : 262_144;
}

export function safeWidthM(spec: RingSpec | null | undefined): number {
  const w = spec?.widthM;
  return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 64_000;
}

export function toAbsS(pos: RingPos, circ: number): number {
  return floorMod(absS(pos), circ);
}

export function safePos(pos: RingPos, circ: number, widthM: number): RingPos {
  const maxU = Math.max(0, widthM * 0.5 - 1);
  const u = Number.isFinite(pos.u) ? clamp(pos.u, -maxU, maxU) : 0;
  const h = Number.isFinite(pos.h) ? normZero(pos.h) : 0;
  return fromAbsS(toAbsS(pos, circ), circ, normZero(u), h);
}

export function horizontalDistM(a: RingPos, b: RingPos, circ: number): number {
  const ds = safeSignedDeltaS(a, b, circ);
  const du = normZero((b.u ?? 0) - (a.u ?? 0));
  return normZero(dhypot(ds, du));
}

export function resolveJourneyVehicleSpeedMps(
  mode: JourneyVehicleMode,
  liveSpeedMps?: number,
): number {
  if (mode === 'suit') {
    if (
      typeof liveSpeedMps === 'number' &&
      Number.isFinite(liveSpeedMps) &&
      liveSpeedMps > SUIT_SPEED_MPS * 0.65
    ) {
      return clamp(liveSpeedMps, 1, 25_000);
    }
    return SUIT_SPEED_MPS;
  }
  return resolveEffectiveTravelSpeedMps({ mode, liveSpeedMps });
}

/**
 * Resolves actually unlocked travel modes without assuming locked craft tiers.
 * Reads live craft telemetry (`readLatestCraftTelemetry`), view mode, and flags strictly.
 */
export function resolveJourneyVehicleAvailability(
  app: Pick<App, 'flags' | 'readCurrentView'> | null | undefined,
  explicitUnlocked?: readonly JourneyVehicleMode[],
): JourneyVehicleAvailability {
  if (Array.isArray(explicitUnlocked)) {
    const unlocked = [...new Set(explicitUnlocked)];
    const all: readonly JourneyVehicleMode[] = ['walk', 'suit', 'fly', 'flycycle', 'ship'];
    return {
      unlockedModes: unlocked,
      lockedModes: all
        .filter((m) => !unlocked.includes(m))
        .map((m) => ({
          mode: m,
          reason: `Locked — ${m} is not unlocked in this session.`,
        })),
    };
  }
  const unlocked = new Set<JourneyVehicleMode>(['walk']);
  const flags = Array.isArray(app?.flags) ? app.flags : [];
  let viewMode: 'walk' | 'fly' = 'walk';
  try {
    viewMode = app?.readCurrentView?.()?.mode === 'fly' ? 'fly' : 'walk';
  } catch {
    viewMode = 'walk';
  }
  if (viewMode === 'fly' || flags.includes('fly')) unlocked.add('fly');
  const craft = app ? readLatestCraftTelemetry(app as App) : undefined;
  if (craft?.tier === 'suit') unlocked.add('suit');
  else if (craft?.tier === 'flycycle') {
    unlocked.add('suit');
    unlocked.add('flycycle');
  } else if (craft?.tier === 'ship') {
    unlocked.add('suit');
    unlocked.add('flycycle');
    unlocked.add('ship');
  }
  const lockedModes: { readonly mode: JourneyVehicleMode; readonly reason: string }[] = [];
  if (!unlocked.has('suit')) {
    lockedModes.push({ mode: 'suit', reason: 'Locked — unlock Exo-Suit under craft gear.' });
  }
  if (!unlocked.has('flycycle')) {
    lockedModes.push({ mode: 'flycycle', reason: 'Locked — requires unlocked Flycycle craft.' });
  }
  if (!unlocked.has('ship')) {
    lockedModes.push({ mode: 'ship', reason: 'Locked — requires unlocked Personal Ship.' });
  }
  if (!unlocked.has('fly')) {
    lockedModes.push({ mode: 'fly', reason: 'Locked — flight mode is not enabled.' });
  }
  return { unlockedModes: [...unlocked], lockedModes };
}

/** Gathers and deduplicates real landmarks & saved places for destination/scenic selection. */
export function buildJourneyCandidates(input: {
  readonly spec: RingSpec;
  readonly address: WorldAddress;
  readonly originPos?: RingPos;
  readonly includeHeroNearby?: boolean;
  readonly landmarks?: JourneyPlanInput['landmarks'];
  readonly curatedWaypoints?: readonly WaypointRecord[];
  readonly bookmarks?: JourneyPlanInput['bookmarks'];
  readonly customPins?: readonly WaypointRecord[];
  readonly watchedRingKey?: string;
  readonly extraCandidates?: readonly JourneyPlaceCandidate[];
  readonly storage?: Pick<Storage, 'getItem'> | null;
}): JourneyPlaceCandidate[] {
  const circ = safeCircM(input.spec);
  const widthM = safeWidthM(input.spec);
  const raw: JourneyPlaceCandidate[] = [];

  for (const lm of input.landmarks ?? buildAtlasLandmarks(input.spec)) {
    const pos = safePos(fromAbsS(lm.s, circ, lm.u, lm.h), circ, widthM);
    raw.push({
      id: `atlas:${lm.id}`,
      name: lm.title,
      category: lm.category,
      source: 'landmark',
      pos,
      summary: lm.summary,
      addressUrl: buildWaypointShareUrl(input.spec, input.address, pos),
      attractionScore: lm.category === 'peaks' || lm.category === 'coasts' ? 3 : 2,
    });
  }
  for (const c of input.curatedWaypoints ?? resolveCuratedLandmarks(input.spec)) {
    const pos = safePos(c.pos, circ, widthM);
    raw.push({
      id: c.id,
      name: c.name,
      category: c.category,
      source: 'curated',
      pos,
      summary: c.summary,
      addressUrl: buildWaypointShareUrl(input.spec, input.address, pos),
      attractionScore: 4,
    });
  }
  if (input.originPos && input.includeHeroNearby !== false) {
    try {
      const ctx = sharedMainRingContext(input.spec);
      for (const h of heroLandmarksNear(ctx, input.originPos, 4_000, 4)) {
        const pos = safePos(h.pos, circ, widthM);
        raw.push({
          id: `hero:${h.id}`,
          name: `${h.kind[0]?.toUpperCase() ?? ''}${h.kind.slice(1)} Site`,
          category: h.kind,
          source: 'hero',
          pos,
          summary: `Natural ${h.kind} formation overlooking nearby relief.`,
          addressUrl: buildWaypointShareUrl(input.spec, input.address, pos),
          attractionScore: 3,
        });
      }
    } catch {
      // Partial test specs may omit generator seed metadata.
    }
  }
  for (const bm of input.bookmarks ?? []) {
    if (bm.ringKey && bm.ringKey !== input.spec.name) continue;
    const pos = safePos(fromAbsS(bm.s, circ, bm.u, bm.h), circ, widthM);
    raw.push({
      id: `bookmark:${bm.id}`,
      name: bm.label,
      category: 'bookmark',
      source: 'bookmark',
      pos,
      summary: `Saved Atlas bookmark (${Math.round(bm.s)} m, u ${Math.round(bm.u)} m).`,
      addressUrl: buildWaypointShareUrl(input.spec, input.address, pos),
      attractionScore: 5,
    });
  }
  const pins =
    input.customPins ??
    loadCustomWaypoints(input.spec.name, input.spec.ringClass, input.storage as never);
  for (const pin of pins) {
    const pos = safePos(pin.pos, circ, widthM);
    raw.push({
      id: pin.id,
      name: pin.name,
      category: pin.category,
      source: 'pin',
      pos,
      summary: pin.summary,
      addressUrl: buildWaypointShareUrl(input.spec, input.address, pos),
      attractionScore: 5,
    });
  }
  if (input.watchedRingKey && input.storage) {
    const roStorage = { getItem: (k: string) => input.storage?.getItem(k) ?? null, setItem() {} };
    for (const w of loadWatched(input.watchedRingKey, roStorage)) {
      const pos = safePos(w.pos, circ, widthM);
      raw.push({
        id: `watched:${w.id}`,
        name: w.name,
        category: w.source,
        source: 'watched',
        pos,
        summary: `Watched ${w.source} on weather/event watch list.`,
        addressUrl: buildWaypointShareUrl(input.spec, input.address, pos),
        attractionScore: 5,
      });
    }
  }
  for (const ex of input.extraCandidates ?? []) {
    const pos = safePos(ex.pos, circ, widthM);
    raw.push({ ...ex, pos });
  }
  const out: JourneyPlaceCandidate[] = [];
  for (const cand of raw) {
    const duplicate = out.some(
      (prev) =>
        prev.id === cand.id ||
        prev.name.trim().toLowerCase() === cand.name.trim().toLowerCase() ||
        horizontalDistM(prev.pos, cand.pos, circ) < DEDUP_RADIUS_M,
    );
    if (!duplicate) out.push(cand);
  }
  return out;
}

/** Creates the default pure-CPU `@arcward/worldgen` + `@arcward/light` + `@arcward/sim` adapter. */
export function createDefaultJourneyEnvironment(
  spec: RingSpec,
  flags: readonly string[] = [],
): JourneyEnvironmentAdapter {
  let ctx: ReturnType<typeof sharedMainRingContext> | null = null;
  let groundSvc: ReturnType<typeof groundFor> | null = null;
  let waterSvc: ReturnType<typeof createWater> | null = null;
  try {
    ctx = sharedMainRingContext(spec);
    groundSvc = groundFor(ctx);
    waterSvc = createWater(ctx);
  } catch {
    ctx = null;
    groundSvc = null;
    waterSvc = null;
  }
  const lightSample = createLightSample();
  const weatherSample = createWeatherSample();
  const circ = safeCircM(spec);
  const weatherEnabled = flags.includes(WEATHER_FLAG) && ctx !== null;
  let dayS = 86_400;
  try {
    const d = dayLengthS(spec);
    if (Number.isFinite(d) && d > 0) dayS = d;
  } catch {
    dayS = 86_400;
  }
  const forecastHorizonS = Math.max(THREE_DAYS_S, dayS * 1.25);

  return {
    weatherAvailable: weatherEnabled,
    forecastHorizonS,
    sampleTerrainAndWater(pos: RingPos): JourneyTerrainWaterSample {
      if (!groundSvc || !waterSvc) {
        return { available: false, heightM: 0, waterKind: 'none', waterSurfaceM: Number.NaN };
      }
      try {
        const h = groundSvc.heightAt(pos.ts0, pos.s, pos.u);
        if (!Number.isFinite(h)) {
          return { available: false, heightM: 0, waterKind: 'none', waterSurfaceM: Number.NaN };
        }
        const water = waterSvc.waterAt(pos.ts0, pos.s, pos.u);
        return {
          available: true,
          heightM: h,
          waterKind: water.kind,
          waterSurfaceM: water.surfaceM,
        };
      } catch {
        return { available: false, heightM: 0, waterKind: 'none', waterSurfaceM: Number.NaN };
      }
    },
    sampleLight(pos: RingPos, timeS: number) {
      try {
        if (!spec.light) return { sunVisible: 1, skyLight: 1 };
        lightAtInto(spec, toAbsS(pos, circ), pos.u, timeS, lightSample);
        return { sunVisible: lightSample.sunVisible, skyLight: lightSample.skyLight };
      } catch {
        return { sunVisible: 1, skyLight: 1 };
      }
    },
    sampleWeather(pos: RingPos, timeS: number, horizonEndS: number): JourneyWeatherSample | null {
      if (!weatherEnabled || !ctx) return null;
      try {
        weatherInto(ctx, pos, timeS, weatherSample);
        let stormDue: JourneyWeatherSample['stormDue'] = null;
        if (horizonEndS > timeS) {
          const events = upcomingEvents(
            { ring: ctx },
            pos,
            timeS,
            Math.min(horizonEndS, timeS + forecastHorizonS),
            ['storm'],
            { maxPerKind: 1 },
          );
          const storm = events[0];
          if (storm) {
            stormDue = { kind: storm.detail || 'storm', startS: storm.startS, endS: storm.endS };
          }
        }
        return {
          precipKind: weatherSample.precipKind,
          precipRate: Number.isFinite(weatherSample.precipRate) ? weatherSample.precipRate : 0,
          windSpeedMps: normZero(
            dhypot(
              Number.isFinite(weatherSample.windS_mps) ? weatherSample.windS_mps : 0,
              Number.isFinite(weatherSample.windU_mps) ? weatherSample.windU_mps : 0,
            ),
          ),
          visibilityM: Number.isFinite(weatherSample.visibilityM)
            ? weatherSample.visibilityM
            : 120_000,
          stormDue,
        };
      } catch {
        return null;
      }
    },
  };
}
