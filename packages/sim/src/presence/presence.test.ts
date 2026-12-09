import { type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { angularOffsetAndChordM, clusterPresenceBeacons, ringPosFromNorm } from './cluster.ts';
import { createDemoPresenceFeed } from './demo-feed.ts';
import {
  ARCH_CLUSTER_MERGE_PHI_RAD,
  ARCH_MIN_PHI_RAD,
  DEFAULT_PRESENCE_VISIBILITY,
  isValidPresenceActivity,
  isValidPresenceDistanceFilter,
  isValidPresenceVisibility,
  MAX_PRESENCE_CLUSTERS,
  PRESENCE_STALE_TTL_S,
  type PresenceHeartbeat,
  REGIONAL_FILTER_MAX_M,
  SKY_ARCH_BEACONS_FLAG,
} from './types.ts';

describe('sim/presence/types', () => {
  it('validates closed visibility, activity, and distance filter enums', () => {
    expect(SKY_ARCH_BEACONS_FLAG).toBe('sky-arch-beacons');
    expect(DEFAULT_PRESENCE_VISIBILITY).toBe('stealth');

    expect(isValidPresenceVisibility('public')).toBe(true);
    expect(isValidPresenceVisibility('friends')).toBe(true);
    expect(isValidPresenceVisibility('stealth')).toBe(true);
    expect(isValidPresenceVisibility('toString')).toBe(false);

    expect(isValidPresenceActivity('walking')).toBe(true);
    expect(isValidPresenceActivity('gliding')).toBe(true);
    expect(isValidPresenceActivity('camped')).toBe(true);
    expect(isValidPresenceActivity('rally')).toBe(true);
    expect(isValidPresenceActivity('free-text-status')).toBe(false);

    expect(isValidPresenceDistanceFilter('all')).toBe(true);
    expect(isValidPresenceDistanceFilter('arch')).toBe(true);
    expect(isValidPresenceDistanceFilter('regional')).toBe(true);
    expect(isValidPresenceDistanceFilter('custom')).toBe(false);
  });
});

describe('sim/presence/cluster float64 math', () => {
  it('computes exact angular offset and chord distance across s = 0 seam and at great-ring scale (R ~ 1.53e11 m)', () => {
    const great = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const R = great.radiusM;
    const C = great.circumferenceM;
    const tiles = C / TILE_BASE_M;

    // 1. Antipodal overhead point (phi = pi -> chordDistanceM === 2 * R within 1e-6 relative error)
    const origin = ringPosFromNorm(great, 0, 0, 0);
    const antipode = ringPosFromNorm(great, 0.5, 0, 0);
    const resAnti = angularOffsetAndChordM(great, origin, antipode);
    expect(resAnti.phiRad).toBeCloseTo(Math.PI, 12);
    expect(Math.abs(resAnti.chordDistanceM - 2 * R) / (2 * R)).toBeLessThan(1e-6);

    // 2. Across the s = 0 seam: viewer 25 m before seam, target 25 m after seam -> ds = +50 m
    const beforeSeam: RingPos = { ts0: tiles - 1, s: TILE_BASE_M - 25, u: 0, h: 0 };
    const afterSeam: RingPos = { ts0: 0, s: 25, u: 0, h: 0 };
    const resSeam = angularOffsetAndChordM(great, beforeSeam, afterSeam);
    expect(resSeam.phiRad).toBeGreaterThan(0);
    expect(resSeam.chordDistanceM).toBeCloseTo(50, 4);

    // Reverse direction across seam gives negative phiRad and identical distance
    const resRev = angularOffsetAndChordM(great, afterSeam, beforeSeam);
    expect(resRev.phiRad).toBeLessThan(0);
    expect(resRev.chordDistanceM).toBeCloseTo(50, 4);

    // Non-finite guard returns NaN without throwing
    const bad = angularOffsetAndChordM(great, origin, { ts0: Number.NaN, s: 0, u: 0, h: 0 });
    expect(Number.isNaN(bad.chordDistanceM)).toBe(true);
  });

  it('aggregates same-sector heartbeats, merges overhead arch clusters, enforces TTL/filters/cap, and orders deterministically', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const viewer = ringPosFromNorm(spec, 0, 0, 0);
    const nowS = 1_000;

    const heartbeats: PresenceHeartbeat[] = [
      // Stale heartbeat (expired > 180 s ago) -> must be dropped
      {
        sector: 'stale-sec',
        sNorm: 0.01,
        uNorm: 0,
        activity: 'walking',
        updatedSimS: nowS - PRESENCE_STALE_TTL_S - 1,
      },
      // Non-finite input -> must be dropped
      {
        sector: 'nan-sec',
        sNorm: Number.NaN,
        uNorm: 0,
        activity: 'walking',
        updatedSimS: nowS,
      },
      // Same-sector aggregation (2 heartbeats -> 1 cluster with count = 4)
      {
        sector: 'tavu-mirel',
        sNorm: 0.002,
        uNorm: 0,
        activity: 'walking',
        updatedSimS: nowS - 10,
        count: 1,
      },
      {
        sector: 'tavu-mirel',
        sNorm: 0.0021,
        uNorm: 0.05,
        activity: 'camped',
        updatedSimS: nowS - 5,
        count: 3,
      },
      // Explicit rally beacon (must sort first even with lower count)
      {
        sector: 'rally-spire',
        sNorm: 0.003,
        uNorm: -0.1,
        activity: 'rally',
        updatedSimS: nowS - 2,
        count: 1,
        exactPos: ringPosFromNorm(spec, 0.003, -0.1, 42),
      },
      // Two distant overhead-arch sectors within ARCH_CLUSTER_MERGE_PHI_RAD (0.004 rad) -> merge!
      {
        sector: 'arch-alpha',
        sNorm: 0.35,
        uNorm: 0,
        activity: 'camped',
        updatedSimS: nowS - 15,
        count: 2,
      },
      {
        sector: 'arch-beta',
        sNorm: 0.35 + (ARCH_CLUSTER_MERGE_PHI_RAD * 0.5) / (Math.PI * 2),
        uNorm: 0.1,
        activity: 'gliding',
        updatedSimS: nowS - 12,
        count: 5,
      },
      // Separate far overhead-arch sector outside merge radius
      {
        sector: 'arch-gamma',
        sNorm: 0.5,
        uNorm: 0,
        activity: 'gliding',
        updatedSimS: nowS - 20,
        count: 1,
      },
    ];

    const all = clusterPresenceBeacons(spec, viewer, heartbeats, { simTimeS: nowS, filter: 'all' });
    // Rally sorts first
    expect(all[0]?.sector).toBe('rally-spire');
    expect(all[0]?.hasRally).toBe(true);
    expect(all[0]?.repPos.h).toBe(42); // exactPos honored ONLY for rally

    // Merged overhead-arch cluster (count 2 + 5 = 7, anchored to higher-count 'arch-beta')
    const mergedArch = all.find((c) => c.sector === 'arch-beta');
    expect(mergedArch).toBeDefined();
    expect(mergedArch?.count).toBe(7);
    expect(mergedArch?.isOverheadArch).toBe(true);
    expect(all.some((c) => c.sector === 'arch-alpha')).toBe(false);

    // Same-sector aggregation ('tavu-mirel': 1 + 3 = 4)
    const tavu = all.find((c) => c.sector === 'tavu-mirel');
    expect(tavu?.count).toBe(4);
    expect(tavu?.primaryActivity).toBe('camped');

    // Stale and NaN dropped
    expect(all.some((c) => c.sector === 'stale-sec' || c.sector === 'nan-sec')).toBe(false);

    // Distance filters
    const archOnly = clusterPresenceBeacons(spec, viewer, heartbeats, {
      simTimeS: nowS,
      filter: 'arch',
    });
    expect(archOnly.every((c) => Math.abs(c.phiRad) >= ARCH_MIN_PHI_RAD)).toBe(true);
    expect(archOnly.length).toBe(2);

    const regionalOnly = clusterPresenceBeacons(spec, viewer, heartbeats, {
      simTimeS: nowS,
      filter: 'regional',
    });
    expect(regionalOnly.every((c) => c.chordDistanceM <= REGIONAL_FILTER_MAX_M)).toBe(true);
    expect(regionalOnly.some((c) => c.sector === 'rally-spire')).toBe(true);

    // Cap at MAX_PRESENCE_CLUSTERS = 24
    const crowded: PresenceHeartbeat[] = Array.from({ length: 60 }, (_, i) => ({
      sector: `sec-${String(i).padStart(3, '0')}`,
      sNorm: (i + 0.5) / 60,
      uNorm: 0,
      activity: 'walking' as const,
      updatedSimS: nowS,
    }));
    const capped = clusterPresenceBeacons(spec, viewer, crowded, { simTimeS: nowS });
    expect(capped.length).toBe(MAX_PRESENCE_CLUSTERS);
  });

  it('meets < 0.05 ms median budget for clustering 256 heartbeats (10x CI guard per AGENTS.md rule 9)', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const viewer = ringPosFromNorm(spec, 0, 0, 0);
    const nowS = 500;
    const batch: PresenceHeartbeat[] = Array.from({ length: 256 }, (_, i) => ({
      sector: `sec-${i % 96}`,
      sNorm: ((i * 37) % 256) / 256,
      uNorm: ((i % 11) - 5) / 6,
      activity: i % 17 === 0 ? 'rally' : i % 3 === 0 ? 'camped' : 'walking',
      updatedSimS: nowS - (i % 60),
      count: 1 + (i % 3),
    }));

    // Warm up
    for (let i = 0; i < 20; i++) {
      clusterPresenceBeacons(spec, viewer, batch, { simTimeS: nowS });
    }

    // 80 calls a round; each round is corrected for a busy runner (#1035).
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 80; i++) {
          clusterPresenceBeacons(spec, viewer, batch, { simTimeS: nowS });
        }
      },
      { warmups: 0 },
    );
    const perCallMs = m.normalisedMs / 80;
    console.log(
      `[sky-arch-beacons] clusterPresenceBeacons(256) ${perCallMs.toFixed(4)} ms a call after runner factor ${m.runnerFactor.toFixed(2)} (budget 0.050 ms)`,
    );
    // Real budget: < 0.05 ms; fail at 10x = 0.50 ms per AGENTS.md rule 9.
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('sim/presence/demo-feed', () => {
  it('is deterministic for identical (spec, ringKey), honors stealth privacy, and disposes cleanly', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const rk = ringKey(spec);
    const feed1 = createDemoPresenceFeed(spec, rk, { initialSimTimeS: 100 });
    const feed2 = createDemoPresenceFeed(spec, rk, { initialSimTimeS: 100 });

    let snap1: readonly PresenceHeartbeat[] = [];
    let snap2: readonly PresenceHeartbeat[] = [];
    const unsub1 = feed1.subscribe((hbs) => {
      snap1 = hbs;
    });
    const unsub2 = feed2.subscribe((hbs) => {
      snap2 = hbs;
    });

    expect(snap1).toEqual(snap2);
    const totalExplorers = snap1.reduce((acc, h) => acc + (h.count ?? 1), 0);
    expect(totalExplorers).toBeGreaterThanOrEqual(8);
    expect(totalExplorers).toBeLessThanOrEqual(16);
    expect(snap1.some((h) => (h.count ?? 1) >= 3)).toBe(true);
    expect(snap1.some((h) => h.sNorm >= 0.25 && h.sNorm <= 0.75)).toBe(true);

    // Default visibility is 'stealth' -> outbound heartbeats suppressed
    expect(feed1.getVisibility()).toBe('stealth');
    const localHb: PresenceHeartbeat = {
      sector: 'local-sec',
      sNorm: 0.001,
      uNorm: 0,
      activity: 'walking',
      updatedSimS: 120,
      exactPos: ringPosFromNorm(spec, 0.001, 0, 10),
    };
    expect(feed1.publishHeartbeat(localHb)).toBe(false);
    expect(snap1.some((h) => h.sector === 'local-sec')).toBe(false);

    // Opting in to 'public' allows outbound heartbeat (stripping exactPos for non-rally)
    feed1.setVisibility('public');
    expect(feed1.publishHeartbeat(localHb)).toBe(true);
    const published = snap1.find((h) => h.sector === 'local-sec');
    expect(published).toBeDefined();
    expect(published?.exactPos).toBeUndefined();

    // Switching back to 'stealth' removes local heartbeat
    feed1.setVisibility('stealth');
    expect(snap1.some((h) => h.sector === 'local-sec')).toBe(false);

    // Dispose stops all further updates
    let callsAfterDispose = 0;
    feed1.subscribe(() => {
      callsAfterDispose++;
    });
    const before = callsAfterDispose;
    feed1.dispose();
    feed1.setVisibility('public');
    expect(callsAfterDispose).toBe(before);

    unsub1();
    unsub2();
    feed2.dispose();
  });
});
