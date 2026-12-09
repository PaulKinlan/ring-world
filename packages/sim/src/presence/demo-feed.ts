// Deterministic offline preview feed for `?flags=sky-arch-beacons` (docs/tasks/sky-arch-beacons.md).
// Uses a self-contained FNV-1a + splitmix32 PRNG seeded from `spec.seed` and `ringKey` (zero extra
// package dependencies, zero Math.random(), zero Date.now(), Durable Object safe).
import { floorMod, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { sectorNameAt } from '../survey/arch.ts';
import {
  DEFAULT_PRESENCE_VISIBILITY,
  isValidPresenceActivity,
  isValidPresenceVisibility,
  type PresenceActivity,
  type PresenceFeed,
  type PresenceHeartbeat,
  type PresenceVisibility,
} from './types.ts';

function fnv1a32(text: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function makeSplitMix32(initialSeed: number): () => number {
  let state = initialSeed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
  };
}

export interface DemoPresenceFeedOptions {
  /** Initial sim-clock timestamp stamped on generated preview heartbeats (default `0`). */
  readonly initialSimTimeS?: number;
  /** Initial visibility mode (default `'stealth'` per `32-telemetry-privacy.md`). */
  readonly initialVisibility?: PresenceVisibility;
}

const DEMO_ACTIVITIES: readonly PresenceActivity[] = ['walking', 'gliding', 'camped'];

function isUnsafeSectorKey(sector: string): boolean {
  return sector === '__proto__' || sector === 'constructor' || sector === 'prototype';
}

function isFinitePos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as Partial<RingPos>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

function cloneHeartbeat(hb: PresenceHeartbeat): PresenceHeartbeat {
  return {
    sector: hb.sector,
    sNorm: hb.sNorm,
    uNorm: hb.uNorm,
    activity: hb.activity,
    updatedSimS: hb.updatedSimS,
    ...(hb.count !== undefined ? { count: hb.count } : {}),
    ...(hb.exactPos
      ? {
          exactPos: {
            ts0: hb.exactPos.ts0,
            s: hb.exactPos.s,
            u: hb.exactPos.u,
            h: hb.exactPos.h,
          },
        }
      : {}),
  };
}

function buildDemoHeartbeats(
  spec: RingSpec,
  ringKey: RingKey,
  simTimeS: number,
): PresenceHeartbeat[] {
  if (!spec || typeof spec !== 'object' || typeof ringKey !== 'string') {
    return [];
  }
  const C = spec.circumferenceM;
  const W = spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
    return [];
  }
  const hasBigSeed = typeof spec.seed === 'bigint';
  const seedLo = hasBigSeed ? Number(spec.seed & 0xffffffffn) >>> 0 : 0x811c9dc5;
  const seedHi = hasBigSeed ? Number((spec.seed >> 32n) & 0xffffffffn) >>> 0 : 0;
  const combinedSeed = fnv1a32(ringKey, (seedLo ^ Math.imul(seedHi, 0x9e3779b9)) >>> 0);
  const rand = makeSplitMix32(combinedSeed);

  const halfW = W * 0.5;
  const out: PresenceHeartbeat[] = [];

  const pushNode = (
    sNormRaw: number,
    uNormRaw: number,
    activity: PresenceActivity,
    count: number,
  ): void => {
    const sNorm = floorMod(sNormRaw, 1);
    const uNorm = Math.min(0.82, Math.max(-0.82, uNormRaw));
    const sector = sectorNameAt(spec, sNorm * C, uNorm * halfW);
    out.push({
      sector,
      sNorm,
      uNorm,
      activity,
      updatedSimS: simTimeS,
      count,
    });
  };

  // 1. Guaranteed multi-explorer regional cluster (~0.3% to 1.2% spinward or anti-spinward).
  const regionalSign = rand() < 0.5 ? 1 : -1;
  const regionalSNorm = floorMod(regionalSign * (0.002 + rand() * 0.009), 1);
  const regionalUNorm = (rand() - 0.5) * 0.9;
  const regionalCount = 3 + Math.floor(rand() * 3); // 3..5 explorers
  pushNode(regionalSNorm, regionalUNorm, 'rally', regionalCount);

  // 2. Guaranteed far overhead-arch cluster (~90 deg to 180 deg overhead: sNorm in [0.25, 0.50]).
  const farArchSign = rand() < 0.5 ? 1 : -1;
  const farArchSNorm = floorMod(farArchSign * (0.26 + rand() * 0.22), 1);
  const farArchUNorm = (rand() - 0.5) * 0.7;
  const farArchCount = 2 + Math.floor(rand() * 3); // 2..4 explorers
  pushNode(farArchSNorm, farArchUNorm, 'camped', farArchCount);

  // 3. Additional sparse solo/pair explorers across the arch until total explorers is in 8..16.
  const targetTotal = 8 + Math.floor(rand() * 9); // 8..16 explorers total
  let total = regionalCount + farArchCount;
  let guard = 0;
  while (total < targetTotal && guard < 16) {
    guard++;
    const remaining = targetTotal - total;
    const count = remaining >= 2 && rand() < 0.25 ? 2 : 1;
    // Place across varied arch longitudes so both mid-arch and far-arch constellations appear.
    const sNorm = floorMod(0.05 + rand() * 0.9, 1);
    const uNorm = (rand() - 0.5) * 1.4;
    const actIdx = Math.min(
      DEMO_ACTIVITIES.length - 1,
      Math.floor(rand() * DEMO_ACTIVITIES.length),
    );
    const activity = DEMO_ACTIVITIES[actIdx] ?? 'walking';
    pushNode(sNorm, uNorm, activity, count);
    total += count;
  }

  return out;
}

/**
 * Deterministic offline presence feed for inspecting and testing `?flags=sky-arch-beacons`
 * without a live Durable Object server. Respects opt-in privacy (`'stealth'` default suppresses
 * outbound local heartbeats).
 */
export function createDemoPresenceFeed(
  spec: RingSpec,
  ringKey: RingKey,
  opts: DemoPresenceFeedOptions = {},
): PresenceFeed {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const baseSimTimeS =
    safeOpts.initialSimTimeS !== undefined && Number.isFinite(safeOpts.initialSimTimeS)
      ? safeOpts.initialSimTimeS
      : 0;
  let visibility: PresenceVisibility = isValidPresenceVisibility(safeOpts.initialVisibility)
    ? safeOpts.initialVisibility
    : DEFAULT_PRESENCE_VISIBILITY;

  const baseHeartbeats = buildDemoHeartbeats(spec, ringKey, baseSimTimeS);
  let localHeartbeat: PresenceHeartbeat | null = null;
  let disposed = false;
  const listeners = new Set<(heartbeats: readonly PresenceHeartbeat[]) => void>();

  const snapshot = (): readonly PresenceHeartbeat[] => {
    const out = baseHeartbeats.map(cloneHeartbeat);
    if (visibility !== 'stealth' && localHeartbeat !== null) {
      out.push(cloneHeartbeat(localHeartbeat));
    }
    return out;
  };

  const notify = (): void => {
    if (disposed) return;
    const snap = snapshot();
    for (const cb of [...listeners]) {
      if (disposed) break;
      if (listeners.has(cb)) cb(snap);
    }
  };

  return {
    subscribe(onUpdate) {
      if (disposed || typeof onUpdate !== 'function') return () => {};
      listeners.add(onUpdate);
      onUpdate(snapshot());
      return () => {
        listeners.delete(onUpdate);
      };
    },

    getVisibility() {
      return visibility;
    },

    setVisibility(next) {
      if (disposed || !isValidPresenceVisibility(next) || next === visibility) return;
      visibility = next;
      if (visibility === 'stealth') {
        localHeartbeat = null;
      }
      // Privacy-safe aggregate event only: never logs coordinates or tags (32-telemetry-privacy.md).
      obs.count('presence.visibility', 1);
      obs.event('presence.visibility', { mode: visibility });
      notify();
    },

    publishHeartbeat(hb) {
      if (
        disposed ||
        visibility === 'stealth' ||
        !hb ||
        typeof hb !== 'object' ||
        Array.isArray(hb)
      ) {
        return false;
      }
      if (
        typeof hb.sector !== 'string' ||
        hb.sector.trim().length === 0 ||
        isUnsafeSectorKey(hb.sector) ||
        !isValidPresenceActivity(hb.activity) ||
        !Number.isFinite(hb.sNorm) ||
        !Number.isFinite(hb.uNorm) ||
        !Number.isFinite(hb.updatedSimS)
      ) {
        return false;
      }
      // Strip exact meter-level pose unless explicit public rally beacon with finite coordinates.
      const exactPos =
        hb.activity === 'rally' && isFinitePos(hb.exactPos)
          ? {
              ts0: hb.exactPos.ts0,
              s: hb.exactPos.s,
              u: hb.exactPos.u,
              h: hb.exactPos.h,
            }
          : undefined;
      const cleanS = floorMod(hb.sNorm, 1);
      const cleanU = Math.min(1, Math.max(-1, hb.uNorm));
      localHeartbeat = {
        sector: hb.sector,
        sNorm: cleanS === 0 ? 0 : cleanS,
        uNorm: cleanU === 0 ? 0 : cleanU,
        activity: hb.activity,
        updatedSimS: hb.updatedSimS,
        count: 1,
        ...(exactPos ? { exactPos } : {}),
      };
      notify();
      return true;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      localHeartbeat = null;
      listeners.clear();
    },
  };
}
