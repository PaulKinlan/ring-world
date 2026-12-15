// Resolves the single subtle compass bearing target for `lore-decoder` (#6306):
// prefers active `journeyClue` targets, then nearest unstudied Hero Landmark or Echo Stone <= 800 m.
import { floorMod, type RingPos, type RingSpec } from '@arcward/core';
import type { HeroLandmarkSite } from '@arcward/worldgen';
import type { LoreJourneyClueSummary } from './types.ts';

const COMPASS_NEARBY_RADIUS_M = 800;
const COMPASS_EXPERIENCE_RADIUS_M = 6_000;
const COMPASS_MIN_TARGET_DIST_M = 12;
const DEG_PER_RAD = 180 / Math.PI;

/** CustomEvent carrying active undiscovered Signature World Experiences for compass fallback (#6607). */
export const WORLD_EXPERIENCE_TARGETS_EVENT = 'arcward:experience-targets';
/** CustomEvent requesting active Signature World Experiences replay on lazy `lore-decoder` boot (#6607). */
export const WORLD_EXPERIENCE_TARGETS_READY_EVENT = 'arcward:experience-targets-ready';

const HERO_LABELS: Readonly<Record<HeroLandmarkSite['kind'], string>> = {
  monolith: 'Builder monolith',
  portal: 'Builder portal',
  spire: 'trailhead spire',
};

const EXPERIENCE_LABELS: Readonly<Record<string, string>> = {
  'monolith-sanctuary': 'Monolith Sanctuary',
  'biolum-bloom-valley': 'Bioluminescent Valley',
  'tidal-mirror-basin': 'Tidal Mirror Basin',
  'geothermal-updraft-spire': 'Updraft Spire',
  'migration-corridor': 'Migration Corridor',
};

export interface CompassEchoStoneTarget {
  readonly id: string;
  readonly pos: RingPos;
  readonly label: string;
}

export interface CompassExperienceTarget {
  readonly id: string;
  readonly pos: RingPos;
  readonly label: string;
}

interface ResolvedCompassPipTarget {
  readonly bearingDeg: number;
  readonly label: string;
  readonly kind: 'clue' | 'landmark' | 'echo-stone' | 'experience';
  readonly siteId: string;
  readonly distanceM: number;
}

interface ResolveCompassPipInput {
  readonly spec: Pick<RingSpec, 'circumferenceM' | 'widthM'> | undefined;
  readonly viewerPos: RingPos;
  readonly journeyClue: LoreJourneyClueSummary | null | undefined;
  readonly heroLandmarks: readonly HeroLandmarkSite[];
  readonly echoStones: readonly CompassEchoStoneTarget[];
  readonly experienceSites?: readonly CompassExperienceTarget[];
  readonly studiedSiteIds?: ReadonlySet<string>;
  readonly sanitizePos: (pos: RingPos | null | undefined) => RingPos;
  readonly safeDeltaS: (a: RingPos, b: RingPos, circumferenceM: number) => number;
}

function hasFiniteRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const candidate = pos as Partial<RingPos>;
  return (
    Number.isFinite(candidate.ts0) && Number.isFinite(candidate.s) && Number.isFinite(candidate.u)
  );
}

function bearingAndDistance(
  viewerPos: RingPos,
  rawTargetPos: RingPos,
  circumferenceM: number,
  sanitizePos: (pos: RingPos | null | undefined) => RingPos,
  safeDeltaS: (a: RingPos, b: RingPos, circumferenceM: number) => number,
): { bearingDeg: number; distanceM: number } | null {
  if (!hasFiniteRingPos(rawTargetPos)) return null;
  const target = sanitizePos({
    ts0: rawTargetPos.ts0,
    s: rawTargetPos.s,
    u: rawTargetPos.u,
    h: Number.isFinite(rawTargetPos.h) ? rawTargetPos.h : 0,
  });
  const ds = safeDeltaS(viewerPos, target, circumferenceM);
  const du = target.u - viewerPos.u;
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return null;
  const distanceM = Math.hypot(ds, du);
  if (!Number.isFinite(distanceM)) return null;
  const wrapped = floorMod(Math.atan2(du, ds) * DEG_PER_RAD, 360);
  return {
    bearingDeg: wrapped === 360 ? 0 : wrapped,
    distanceM,
  };
}

function parseEchoStoneEntry(raw: unknown): CompassEchoStoneTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : '';
  if (!id || !hasFiniteRingPos(rec.pos)) return null;
  const rawLabel = typeof rec.label === 'string' ? rec.label.trim() : '';
  return {
    id,
    pos: {
      ts0: rec.pos.ts0,
      s: rec.pos.s,
      u: rec.pos.u,
      h: Number.isFinite(rec.pos.h) ? rec.pos.h : 0,
    },
    label: rawLabel.length > 0 ? rawLabel : 'Echo stone',
  };
}

/** Extracts valid positional echo-stone targets from an `arcward:echo-stones` detail payload. */
export function sanitizeEchoStoneTargets(rawDetail: unknown): CompassEchoStoneTarget[] {
  if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return [];
  const detail = rawDetail as Record<string, unknown>;
  if (detail.active === false) return [];

  const out: CompassEchoStoneTarget[] = [];
  const seen = new Set<string>();
  const push = (candidate: CompassEchoStoneTarget | null): void => {
    if (!candidate || seen.has(candidate.id)) return;
    seen.add(candidate.id);
    out.push(candidate);
  };

  if (Array.isArray(detail.stones)) {
    for (let i = 0; i < detail.stones.length; i++) {
      push(parseEchoStoneEntry(detail.stones[i]));
    }
  }
  if (detail.nearest) {
    push(parseEchoStoneEntry(detail.nearest));
  }
  return out;
}

/** Extracts undiscovered `WorldExperienceSite` targets from `arcward:experience-targets` (#6607). */
export function sanitizeExperienceTargets(
  rawDetail: unknown,
  expectedRingKey?: string,
): CompassExperienceTarget[] {
  if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return [];
  const detail = rawDetail as Record<string, unknown>;
  if (detail.active === false) return [];
  const detailKey = typeof detail.ringKey === 'string' ? detail.ringKey : '';
  if (expectedRingKey && detailKey && detailKey !== expectedRingKey) return [];
  if (!Array.isArray(detail.sites)) return [];

  const out: CompassExperienceTarget[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < detail.sites.length; i++) {
    const raw = detail.sites[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    if (rec.discovered === true) continue;
    const id = typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : '';
    if (!id || seen.has(id) || !hasFiniteRingPos(rec.pos)) continue;
    seen.add(id);
    const kind = typeof rec.kind === 'string' ? rec.kind : '';
    const rawLabel = typeof rec.label === 'string' ? rec.label.trim() : '';
    const label = rawLabel || EXPERIENCE_LABELS[kind] || 'Horizon landmark';
    out.push({
      id,
      pos: {
        ts0: rec.pos.ts0,
        s: rec.pos.s,
        u: rec.pos.u,
        h: Number.isFinite(rec.pos.h) ? rec.pos.h : 0,
      },
      label,
    });
  }
  return out;
}

/**
 * Resolves the active compass bearing target from lore journey clues, hero landmarks/echo stones
 * within `800 m`, and otherwise nearest undiscovered `WorldExperienceSite` within `6,000 m`.
 */
export function resolveCompassPipTarget(
  input: ResolveCompassPipInput,
): ResolvedCompassPipTarget | null {
  const circumferenceM = input.spec?.circumferenceM ?? 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;

  const clue = input.journeyClue;
  if (clue && clue.status === 'active') {
    const metrics = bearingAndDistance(
      input.viewerPos,
      clue.targetPos,
      circumferenceM,
      input.sanitizePos,
      input.safeDeltaS,
    );
    if (metrics && metrics.distanceM >= 1) {
      return {
        bearingDeg: Math.round(metrics.bearingDeg * 10) / 10,
        label: clue.targetLabel || 'Builder site',
        kind: 'clue',
        siteId: clue.targetSiteId || clue.clueId,
        distanceM: Math.round(metrics.distanceM),
      };
    }
  }

  let best: ResolvedCompassPipTarget | null = null;

  for (let i = 0; i < input.heroLandmarks.length; i++) {
    const hero = input.heroLandmarks[i];
    if (!hero) continue;
    const siteId = hero.id || `hero:${hero.kind}:${hero.cellS}:${hero.cellU}`;
    if (input.studiedSiteIds?.has(siteId)) continue;
    const metrics = bearingAndDistance(
      input.viewerPos,
      hero.pos,
      circumferenceM,
      input.sanitizePos,
      input.safeDeltaS,
    );
    if (
      !metrics ||
      metrics.distanceM < COMPASS_MIN_TARGET_DIST_M ||
      metrics.distanceM > COMPASS_NEARBY_RADIUS_M
    ) {
      continue;
    }
    if (!best || metrics.distanceM < best.distanceM) {
      best = {
        bearingDeg: Math.round(metrics.bearingDeg * 10) / 10,
        label: HERO_LABELS[hero.kind] ?? 'Builder landmark',
        kind: 'landmark',
        siteId,
        distanceM: Math.round(metrics.distanceM),
      };
    }
  }

  for (let i = 0; i < input.echoStones.length; i++) {
    const stone = input.echoStones[i];
    if (!stone) continue;
    const metrics = bearingAndDistance(
      input.viewerPos,
      stone.pos,
      circumferenceM,
      input.sanitizePos,
      input.safeDeltaS,
    );
    if (
      !metrics ||
      metrics.distanceM < COMPASS_MIN_TARGET_DIST_M ||
      metrics.distanceM > COMPASS_NEARBY_RADIUS_M
    ) {
      continue;
    }
    if (!best || metrics.distanceM < best.distanceM) {
      best = {
        bearingDeg: Math.round(metrics.bearingDeg * 10) / 10,
        label: stone.label,
        kind: 'echo-stone',
        siteId: stone.id,
        distanceM: Math.round(metrics.distanceM),
      };
    }
  }

  if (best || !input.experienceSites?.length) return best;

  for (let i = 0; i < input.experienceSites.length; i++) {
    const site = input.experienceSites[i];
    if (!site) continue;
    const metrics = bearingAndDistance(
      input.viewerPos,
      site.pos,
      circumferenceM,
      input.sanitizePos,
      input.safeDeltaS,
    );
    if (
      !metrics ||
      metrics.distanceM < COMPASS_MIN_TARGET_DIST_M ||
      metrics.distanceM > COMPASS_EXPERIENCE_RADIUS_M
    ) {
      continue;
    }
    if (!best || metrics.distanceM < best.distanceM) {
      best = {
        bearingDeg: Math.round(metrics.bearingDeg * 10) / 10,
        label: site.label,
        kind: 'experience',
        siteId: site.id,
        distanceM: Math.round(metrics.distanceM),
      };
    }
  }

  return best;
}
