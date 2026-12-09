import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  angularOffsetAndChordM,
  batchAngularOffsetsAndChords,
  clusterPresenceBeacons,
  ringPosFromNorm,
} from './cluster.ts';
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

  it('preserves exact parity across +-pi seam merges, prototype keys, >256 growth, throwing getters, and randomized batches', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const nowS = 1_000;

    // Reference implementation matching the original unoptimized clustering specification.
    function referenceCluster(
      viewerPos: RingPos,
      heartbeats: readonly PresenceHeartbeat[],
      opts: {
        simTimeS: number;
        filter?: 'all' | 'arch' | 'regional';
        maxClusters?: number;
        archMergePhiRad?: number;
      },
    ) {
      const TWO_PI = Math.PI * 2;
      const C = spec.circumferenceM;
      const W = spec.widthM;
      const R = spec.radiusM;
      const filter = opts.filter ?? 'all';
      const maxClusters = opts.maxClusters ?? MAX_PRESENCE_CLUSTERS;
      const archMergePhiRad = opts.archMergePhiRad ?? ARCH_CLUSTER_MERGE_PHI_RAD;
      if (maxClusters <= 0 || heartbeats.length === 0) return [];
      const wrap = (phi: number) => {
        let w = floorMod(phi + Math.PI, TWO_PI) - Math.PI;
        if (w <= -Math.PI) w += TWO_PI;
        if (w > Math.PI) w -= TWO_PI;
        return w === 0 ? 0 : w;
      };
      const tiles = C / TILE_BASE_M;
      const viewerSNorm = floorMod((viewerPos.ts0 + viewerPos.s / TILE_BASE_M) / tiles, 1);
      interface RefGroup {
        sector: string;
        count: number;
        anchorWeight: number;
        exactPos: RingPos | null;
        sNorm: number;
        uNorm: number;
        phiRad: number;
        chordDistanceM: number;
        isOverheadArch: boolean;
        hasRally: boolean;
        walkCount: number;
        glideCount: number;
        campCount: number;
        rallyCount: number;
      }
      const bySector = new Map<string, RefGroup>();
      for (const hb of heartbeats) {
        if (!hb || typeof hb.sector !== 'string' || hb.sector.length === 0) continue;
        if (!isValidPresenceActivity(hb.activity)) continue;
        if (
          !Number.isFinite(hb.sNorm) ||
          !Number.isFinite(hb.uNorm) ||
          !Number.isFinite(hb.updatedSimS)
        )
          continue;
        if (opts.simTimeS - hb.updatedSimS > PRESENCE_STALE_TTL_S) continue;
        const rawCount = hb.count === undefined ? 1 : hb.count;
        if (!Number.isFinite(rawCount) || rawCount <= 0) continue;
        const count = Math.floor(rawCount);
        if (count <= 0) continue;
        const sNorm = floorMod(hb.sNorm, 1);
        const uNorm = Math.min(1, Math.max(-1, hb.uNorm));
        const isRally = hb.activity === 'rally';
        const exactPos =
          isRally &&
          hb.exactPos &&
          Number.isFinite(hb.exactPos.ts0) &&
          Number.isFinite(hb.exactPos.s) &&
          Number.isFinite(hb.exactPos.u) &&
          Number.isFinite(hb.exactPos.h)
            ? hb.exactPos
            : null;
        const ex = bySector.get(hb.sector);
        if (!ex) {
          bySector.set(hb.sector, {
            sector: hb.sector,
            count,
            anchorWeight: count,
            exactPos,
            sNorm,
            uNorm,
            phiRad: 0,
            chordDistanceM: 0,
            isOverheadArch: false,
            hasRally: isRally,
            walkCount: hb.activity === 'walking' ? count : 0,
            glideCount: hb.activity === 'gliding' ? count : 0,
            campCount: hb.activity === 'camped' ? count : 0,
            rallyCount: isRally ? count : 0,
          });
        } else {
          ex.count += count;
          if (hb.activity === 'walking') ex.walkCount += count;
          else if (hb.activity === 'gliding') ex.glideCount += count;
          else if (hb.activity === 'camped') ex.campCount += count;
          else ex.rallyCount += count;
          if (isRally && !ex.hasRally) {
            ex.hasRally = true;
            ex.anchorWeight = count;
            ex.exactPos = exactPos;
            ex.sNorm = sNorm;
            ex.uNorm = uNorm;
          } else if (isRally === ex.hasRally && count > ex.anchorWeight) {
            ex.anchorWeight = count;
            ex.exactPos = exactPos;
            ex.sNorm = sNorm;
            ex.uNorm = uNorm;
          }
        }
      }
      const near: RefGroup[] = [];
      const arch: RefGroup[] = [];
      for (const g of bySector.values()) {
        if (g.exactPos) {
          const res = angularOffsetAndChordM(spec, viewerPos, g.exactPos);
          g.phiRad = res.phiRad;
          g.chordDistanceM = res.chordDistanceM;
        } else {
          let dS = g.sNorm - viewerSNorm;
          if (dS <= -0.5) dS += 1;
          else if (dS > 0.5) dS -= 1;
          let phi = dS * TWO_PI;
          if (phi <= -Math.PI) phi += TWO_PI;
          g.phiRad = phi;
          g.chordDistanceM = Math.hypot(
            2 * R * Math.sin(Math.abs(phi) * 0.5),
            g.uNorm * (W * 0.5) - viewerPos.u,
          );
        }
        g.isOverheadArch = Math.abs(g.phiRad) >= ARCH_MIN_PHI_RAD;
        if (filter === 'arch' && !g.isOverheadArch) continue;
        if (filter === 'regional' && g.chordDistanceM > REGIONAL_FILTER_MAX_M) continue;
        (g.isOverheadArch ? arch : near).push(g);
      }
      const mergeInto = (dst: RefGroup, src: RefGroup) => {
        const dstHad = dst.hasRally;
        dst.count += src.count;
        dst.hasRally = dstHad || src.hasRally;
        dst.walkCount += src.walkCount;
        dst.glideCount += src.glideCount;
        dst.campCount += src.campCount;
        dst.rallyCount += src.rallyCount;
        const wins =
          (src.hasRally && !dstHad) ||
          (src.hasRally === dstHad &&
            (src.anchorWeight > dst.anchorWeight ||
              (src.anchorWeight === dst.anchorWeight && src.sector < dst.sector)));
        if (wins) {
          dst.sector = src.sector;
          dst.anchorWeight = src.anchorWeight;
          dst.exactPos = src.exactPos;
          dst.sNorm = src.sNorm;
          dst.uNorm = src.uNorm;
          dst.phiRad = src.phiRad;
          dst.chordDistanceM = src.chordDistanceM;
        }
      };
      let mergedArch = arch;
      if (archMergePhiRad > 0 && arch.length > 1) {
        arch.sort(
          (a, b) => a.phiRad - b.phiRad || (a.sector < b.sector ? -1 : a.sector > b.sector ? 1 : 0),
        );
        mergedArch = [];
        for (const next of arch) {
          const prev = mergedArch[mergedArch.length - 1];
          if (prev && Math.abs(wrap(next.phiRad - prev.phiRad)) <= archMergePhiRad) {
            mergeInto(prev, next);
          } else {
            mergedArch.push(next);
          }
        }
        if (mergedArch.length > 1) {
          const first = mergedArch[0] as RefGroup;
          const last = mergedArch[mergedArch.length - 1] as RefGroup;
          if (Math.abs(wrap(last.phiRad - first.phiRad)) <= archMergePhiRad) {
            mergeInto(first, last);
            mergedArch.pop();
          }
        }
      }
      const combined = near.concat(mergedArch);
      combined.sort((a, b) => {
        if (a.hasRally !== b.hasRally) return a.hasRally ? -1 : 1;
        if (a.count !== b.count) return b.count - a.count;
        if (a.chordDistanceM !== b.chordDistanceM) return a.chordDistanceM - b.chordDistanceM;
        return a.sector < b.sector ? -1 : a.sector > b.sector ? 1 : 0;
      });
      return combined.slice(0, maxClusters).map((g) => {
        let primary: 'walking' | 'gliding' | 'camped' | 'rally' = 'walking';
        if (g.rallyCount > 0) primary = 'rally';
        else {
          let best = g.walkCount;
          if (g.glideCount >= best && g.glideCount > 0) {
            primary = 'gliding';
            best = g.glideCount;
          }
          if (g.campCount >= best && g.campCount > 0) primary = 'camped';
        }
        return {
          id: `${g.isOverheadArch ? 'arch' : 'near'}:${g.sector}`,
          sector: g.sector,
          count: g.count,
          repPos: g.exactPos ? { ...g.exactPos } : ringPosFromNorm(spec, g.sNorm, g.uNorm, 0),
          sNorm: g.sNorm,
          uNorm: g.uNorm,
          phiRad: g.phiRad,
          chordDistanceM: g.chordDistanceM,
          isOverheadArch: g.isOverheadArch,
          primaryActivity: primary,
          hasRally: g.hasRally,
        };
      });
    }

    // 1. Prototype keys, +-pi seam merge, >2^31 counts, >32-char sectors, and >256 dynamic scratch growth.
    const specialViewer = ringPosFromNorm(spec, 0, 0, 0);
    const specialBatch: PresenceHeartbeat[] = [
      {
        sector: '__proto__',
        sNorm: 0.4998,
        uNorm: 0,
        activity: 'walking',
        updatedSimS: nowS,
        count: 3_000_000_000,
      },
      {
        sector: 'constructor',
        sNorm: 0.5002,
        uNorm: 0,
        activity: 'gliding',
        updatedSimS: nowS,
        count: 3_000_000_000,
      },
      {
        sector: 'toString',
        sNorm: 0.001,
        uNorm: -1.5,
        activity: 'camped',
        updatedSimS: nowS,
        count: 2.9,
      },
      {
        sector: 'a',
        sNorm: -0.001,
        uNorm: 1.5,
        activity: 'walking',
        updatedSimS: nowS,
        count: 0.5,
      }, // floors to 0 -> dropped
      {
        sector: 'very-long-sector-name-exceeding-thirty-two-characters-0001',
        sNorm: 0.25,
        uNorm: 0.2,
        activity: 'rally',
        updatedSimS: nowS,
        exactPos: ringPosFromNorm(spec, 0.25, 0.2, 123),
      },
      ...Array.from({ length: 320 }, (_, i) => ({
        sector: `grow-${i}`,
        sNorm: (i + 0.25) / 320,
        uNorm: ((i % 7) - 3) / 3,
        activity: (['walking', 'gliding', 'camped', 'rally'] as const)[i % 4] as
          | 'walking'
          | 'gliding'
          | 'camped'
          | 'rally',
        updatedSimS: nowS - (i % 190),
        count: 1 + (i % 5),
      })),
    ];

    for (const filter of ['all', 'arch', 'regional'] as const) {
      for (const maxClusters of [0, 1, 8, 24, 120]) {
        const got = clusterPresenceBeacons(spec, specialViewer, specialBatch, {
          simTimeS: nowS,
          filter,
          maxClusters,
        });
        const want = referenceCluster(specialViewer, specialBatch, {
          simTimeS: nowS,
          filter,
          maxClusters,
        });
        expect(got).toHaveLength(want.length);
        for (let i = 0; i < want.length; i++) {
          expect(got[i]?.id).toBe(want[i]?.id);
          expect(got[i]?.count).toBe(want[i]?.count);
          expect(got[i]?.primaryActivity).toBe(want[i]?.primaryActivity);
          expect(got[i]?.hasRally).toBe(want[i]?.hasRally);
          expect(got[i]?.isOverheadArch).toBe(want[i]?.isOverheadArch);
          expect(got[i]?.repPos).toEqual(want[i]?.repPos);
          expect(got[i]?.phiRad).toBeCloseTo(want[i]?.phiRad ?? 0, 12);
          expect(
            Math.abs((got[i]?.chordDistanceM ?? 0) - (want[i]?.chordDistanceM ?? 0)),
          ).toBeLessThanOrEqual(Math.max(1e-6, (want[i]?.chordDistanceM ?? 0) * 1e-12));
        }
      }
    }

    // 2. Throwing getter must leave scratch clean for subsequent calls.
    const badBatch = [
      {
        sector: 'pre-throw',
        sNorm: 0.1,
        uNorm: 0,
        activity: 'walking' as const,
        updatedSimS: nowS,
      },
      {
        get sector(): string {
          throw new Error('boom');
        },
        sNorm: 0.2,
        uNorm: 0,
        activity: 'walking' as const,
        updatedSimS: nowS,
      },
    ];
    expect(() => clusterPresenceBeacons(spec, specialViewer, badBatch, { simTimeS: nowS })).toThrow(
      'boom',
    );
    const cleanAfter = clusterPresenceBeacons(
      spec,
      specialViewer,
      [
        {
          sector: 'pre-throw',
          sNorm: 0.1,
          uNorm: 0,
          activity: 'walking',
          updatedSimS: nowS,
          count: 1,
        },
        {
          sector: 'after-throw',
          sNorm: 0.2,
          uNorm: 0,
          activity: 'walking',
          updatedSimS: nowS,
          count: 1,
        },
      ],
      { simTimeS: nowS },
    );
    expect(cleanAfter.map((c) => [c.sector, c.count])).toEqual([
      ['pre-throw', 1],
      ['after-throw', 1],
    ]);

    // 3. Deterministic seeded randomized parity across 25 varied batches (seam wrap, ties, archMerge=0).
    let rng = 0x51a7f319;
    const nextU32 = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng;
    };
    const acts = ['walking', 'gliding', 'camped', 'rally'] as const;
    for (let trial = 0; trial < 25; trial++) {
      const n = nextU32() % 300;
      const pool = 1 + (nextU32() % 110);
      const viewer = ringPosFromNorm(
        spec,
        (nextU32() % 1000) / 1000,
        ((nextU32() % 200) - 100) / 100,
        0,
      );
      const hbs: PresenceHeartbeat[] = [];
      for (let i = 0; i < n; i++) {
        const act = acts[nextU32() % 4] as (typeof acts)[number];
        const sNorm = (nextU32() % 4096) / 4096;
        const uNorm = ((nextU32() % 201) - 100) / 100;
        hbs.push({
          sector: `s-${nextU32() % pool}`,
          sNorm,
          uNorm,
          activity: act,
          updatedSimS: nowS - (nextU32() % 200),
          count: 1 + (nextU32() % 4),
          exactPos:
            act === 'rally' && (nextU32() & 1) === 0
              ? ringPosFromNorm(spec, sNorm, uNorm, 15)
              : undefined,
        });
      }
      const opts = {
        simTimeS: nowS,
        filter: (['all', 'arch', 'regional'] as const)[trial % 3] as 'all' | 'arch' | 'regional',
        maxClusters: trial % 5 === 0 ? 5 : MAX_PRESENCE_CLUSTERS,
        archMergePhiRad: trial % 4 === 0 ? 0 : ARCH_CLUSTER_MERGE_PHI_RAD,
      };
      const got = clusterPresenceBeacons(spec, viewer, hbs, opts);
      const want = referenceCluster(viewer, hbs, opts);
      expect(got).toHaveLength(want.length);
      for (let i = 0; i < want.length; i++) {
        expect(got[i]?.id).toBe(want[i]?.id);
        expect(got[i]?.count).toBe(want[i]?.count);
        expect(got[i]?.primaryActivity).toBe(want[i]?.primaryActivity);
        expect(got[i]?.hasRally).toBe(want[i]?.hasRally);
        expect(got[i]?.repPos).toEqual(want[i]?.repPos);
      }
    }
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

  it('guards batchAngularOffsetsAndChords bounds, viewerSNorm/count overflow & demo-feed seed/dispose/exactPos (#1779)', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const rk = ringKey(spec);
    const viewer: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

    // 1. batchAngularOffsetsAndChords rejects NaN, non-integer, and OOB n cleanly.
    const sNorms = new Float64Array([0.1, 0.2]);
    const uNorms = new Float64Array([0, 0]);
    const outPhi = new Float64Array(2);
    const outChord = new Float64Array(2);
    expect(
      batchAngularOffsetsAndChords(spec, viewer, sNorms, uNorms, Number.NaN, outPhi, outChord),
    ).toBe(false);
    expect(batchAngularOffsetsAndChords(spec, viewer, sNorms, uNorms, 1.5, outPhi, outChord)).toBe(
      false,
    );
    expect(batchAngularOffsetsAndChords(spec, viewer, sNorms, uNorms, 5, outPhi, outChord)).toBe(
      false,
    );

    // 2. Extreme viewerPos.ts0 (1e308) must not overflow viewerSNorm to NaN, and huge counts must not overflow to Infinity.
    const extremeViewer: RingPos = { ts0: 1e308, s: 1e308, u: 0, h: 0 };
    const extremeOut = clusterPresenceBeacons(
      spec,
      extremeViewer,
      [
        {
          sector: 'huge-a',
          sNorm: 0.25,
          uNorm: 0,
          activity: 'walking',
          updatedSimS: 100,
          count: 1e308,
        },
        {
          sector: 'huge-a',
          sNorm: 0.25,
          uNorm: 0,
          activity: 'walking',
          updatedSimS: 100,
          count: 1e308,
        },
        {
          sector: 'huge-b',
          sNorm: 0.5,
          uNorm: 0,
          activity: 'camped',
          updatedSimS: 100,
          count: 1e308,
        },
      ],
      { simTimeS: 100 },
    );
    expect(extremeOut.length).toBeGreaterThanOrEqual(1);
    for (const c of extremeOut) {
      expect(Number.isFinite(c.count)).toBe(true);
      expect(Number.isFinite(c.chordDistanceM)).toBe(true);
      expect(Number.isFinite(c.phiRad)).toBe(true);
    }

    // 3. createDemoPresenceFeed handles non-bigint seed / degenerate dims without throwing TypeError.
    const partialSpec = { ...spec, seed: undefined as unknown as bigint, circumferenceM: 0 };
    expect(() => createDemoPresenceFeed(partialSpec, rk)).not.toThrow();

    // 4. publishHeartbeat rejects whitespace-only sector and strips non-finite exactPos on rally beacons.
    const feed = createDemoPresenceFeed(spec, rk, {
      initialSimTimeS: 100,
      initialVisibility: 'public',
    });
    let latest: readonly PresenceHeartbeat[] = [];
    feed.subscribe((hbs) => {
      latest = hbs;
    });
    expect(
      feed.publishHeartbeat({
        sector: '   ',
        sNorm: 0.1,
        uNorm: 0,
        activity: 'walking',
        updatedSimS: 100,
      }),
    ).toBe(false);
    expect(
      feed.publishHeartbeat({
        sector: 'rally-sec',
        sNorm: 0.1,
        uNorm: 0,
        activity: 'rally',
        updatedSimS: 100,
        exactPos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      }),
    ).toBe(true);
    const rallyHb = latest.find((h) => h.sector === 'rally-sec');
    expect(rallyHb).toBeDefined();
    expect(rallyHb?.exactPos).toBeUndefined();

    // 5. Disposing inside an earlier listener prevents subsequent listeners from firing during notify().
    const feedDisp = createDemoPresenceFeed(spec, rk, {
      initialSimTimeS: 100,
      initialVisibility: 'stealth',
    });
    let secondCalls = 0;
    let armed = false;
    feedDisp.subscribe(() => {
      if (armed) feedDisp.dispose();
    });
    feedDisp.subscribe(() => {
      if (armed) secondCalls++;
    });
    armed = true;
    feedDisp.setVisibility('public');
    expect(secondCalls).toBe(0);

    feed.dispose();
  });

  it('clones demo-feed snapshots, rejects prototype keys, and keeps extreme/WASM exactPos parity safe', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const rk = ringKey(spec);
    const feed = createDemoPresenceFeed(spec, rk, {
      initialSimTimeS: 100,
      initialVisibility: 'public',
    });

    let snapA: readonly PresenceHeartbeat[] = [];
    let snapB: readonly PresenceHeartbeat[] = [];
    const unsubA = feed.subscribe((hbs) => {
      snapA = hbs;
    });
    (snapA as PresenceHeartbeat[]).push({
      sector: 'mutated',
      sNorm: 0.5,
      uNorm: 0,
      activity: 'walking',
      updatedSimS: 100,
    });
    if (snapA[0]) {
      (snapA[0] as { sNorm: number }).sNorm = 0.9999;
    }
    const unsubB = feed.subscribe((hbs) => {
      snapB = hbs;
    });
    expect(snapB.some((h) => h.sector === 'mutated')).toBe(false);
    expect(snapB[0]?.sNorm).not.toBe(0.9999);

    expect(
      feed.publishHeartbeat({
        sector: '__proto__',
        sNorm: -0,
        uNorm: -0,
        activity: 'walking',
        updatedSimS: 100,
      }),
    ).toBe(false);
    expect(
      feed.publishHeartbeat({
        sector: 'sec-zero',
        sNorm: -0,
        uNorm: -0,
        activity: 'walking',
        updatedSimS: 100,
      }),
    ).toBe(true);
    const zeroHb = snapB.find((h) => h.sector === 'sec-zero');
    expect(Object.is(zeroHb?.sNorm, 0)).toBe(true);
    expect(Object.is(zeroHb?.uNorm, 0)).toBe(true);
    unsubA();
    unsubB();
    feed.dispose();

    // Opposite extreme ts0 (-1e308 vs +1e308) and huge radiusM (1e308) remain finite.
    const polar = angularOffsetAndChordM(
      { ...spec, radiusM: 1e308 },
      { ts0: -1e308, s: 0, u: 0, h: 0 },
      { ts0: 1e308, s: 0, u: 10, h: 0 },
    );
    expect(Number.isFinite(polar.phiRad)).toBe(true);
    expect(Number.isFinite(polar.chordDistanceM)).toBe(true);

    expect(
      clusterPresenceBeacons(
        spec,
        { ts0: 0, s: 0, u: 0, h: 0 },
        new Array(1_000_001) as unknown as PresenceHeartbeat[],
        { simTimeS: 100 },
      ),
    ).toEqual([]);
    expect(
      clusterPresenceBeacons(
        spec,
        { ts0: 0, s: 0, u: 0, h: 0 },
        null as unknown as PresenceHeartbeat[],
        {
          simTimeS: 100,
        },
      ),
    ).toEqual([]);

    // WASM batch (>= 512 groups): array items skipped and infinite exactPos du skipped identically to TS.
    const wasmBatch: PresenceHeartbeat[] = Array.from({ length: 520 }, (_, i) => ({
      sector: `w-${i}`,
      sNorm: i / 520,
      uNorm: 0,
      activity: 'walking',
      updatedSimS: 100,
    }));
    wasmBatch.push([] as unknown as PresenceHeartbeat, {
      sector: 'inf-exact',
      sNorm: 0.001,
      uNorm: 0,
      activity: 'rally',
      updatedSimS: 100,
      exactPos: { ts0: 0, s: 100, u: 1e308, h: 0 },
    });
    const out = clusterPresenceBeacons(spec, { ts0: 0, s: 0, u: -1e308, h: 0 }, wasmBatch, {
      simTimeS: 100,
      maxClusters: 600,
    });
    expect(out.some((c) => c.sector === 'inf-exact')).toBe(false);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});
