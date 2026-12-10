import {
  deltaPosS,
  type Feature,
  type Ground,
  type RingPos,
  TILE_BASE_M,
  type Water,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { groundFor, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { placeWorldCairn } from '../cairns/state.ts';
import { SIGNAL_CAIRNS_FLAG } from '../cairns/types.ts';
import { TICK_S } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import type { World } from '../core/types.ts';
import { createWorld, setRing } from '../core/world.ts';
import { placeWorldEchoStone } from '../echo-stones/state.ts';
import { ECHO_STONES_FLAG } from '../echo-stones/types.ts';
import { createFlatGround, createHeightFieldGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import type { PresenceCluster } from '../presence/types.ts';
import {
  AGENT_API_VERSION,
  createAutopilotState,
  isAgentPosOnOptionBWindow,
  observeSurroundings,
  probeForwardStuckHint,
  resolveAgentOptionBBandPairs,
  runAutopilotSimulation,
  sampleLocalGrid,
  scoutCandidates,
  stepAutopilot,
  wrapAgentAbsS,
  wrapAgentDeltaS,
} from './public.ts';

const SMALL_PRESET = presets.small;
if (!SMALL_PRESET) throw new Error('missing small ring preset');
const { spec: SMALL_RING } = ringSpecFromName('agent-api-test', SMALL_PRESET);
const C = SMALL_RING.circumferenceM;

describe('sim/agent-api — Channel 1 observeSurroundings & scoutCandidates', () => {
  it('aggregates pose, environment, landmarks, explorers, cairns, echo-stones, and acoustic cues across the s=0 seam', () => {
    const world = createWorld([SIGNAL_CAIRNS_FLAG, ECHO_STONES_FLAG, 'no-sim-water']);
    const flat = createFlatGround(C, 10);
    setPlayerGround(world, flat);

    // Place explorer 4 m before the s=0 wrap seam facing +s (yaw = 0).
    const tilesAround = C / TILE_BASE_M;
    const startPos: RingPos = { ts0: tilesAround - 1, s: 60, u: 0, h: 10 + EYE_HEIGHT_M };
    setRing(world, SMALL_RING, startPos, [0, 0]);
    world.clock.timeS = 12_000;

    // Place a Signal Cairn and an Echo-Stone within reach across the seam.
    const cairnRes = placeWorldCairn(world, {
      kind: 'trail',
      pos: { ts0: 0, s: 4, u: 0, h: 10 },
      phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'compass' },
      author: 'agent:test:1',
    });
    expect(cairnRes.ok).toBe(true);

    const echoRes = placeWorldEchoStone(world, {
      pos: { ts0: 0, s: 2, u: 3, h: 10 },
      timbre: 'crystal',
      cadence: 'welcome',
      phrase: { direction: 'here', subject: 'water', distance: 'near', glyph: 'wave' },
      author: 'agent:test:1',
    });
    expect(echoRes.ok).toBe(true);

    const features: Feature[] = [
      {
        id: 101,
        kind: 'peak',
        pos: { ts0: 0, s: 96, u: 0, h: 160 },
        score: 0.92,
        sizeM: 220,
        nameSeed: 101,
      },
      {
        id: 202,
        kind: 'waterfall',
        pos: { ts0: 0, s: 46, u: 50, h: 45 },
        score: 0.85,
        sizeM: 80,
        nameSeed: 202,
      },
    ];
    const clusters: Array<PresenceCluster & { actorKind: 'human' | 'agent' }> = [
      {
        id: 'p-human-1',
        sector: 'A0',
        count: 1,
        repPos: { ts0: 0, s: 26, u: 0, h: 10 },
        sNorm: 0,
        uNorm: 0,
        phiRad: 0,
        chordDistanceM: 30,
        isOverheadArch: false,
        primaryActivity: 'walking',
        hasRally: false,
        actorKind: 'human',
      },
      {
        id: 'p-agent-2',
        sector: 'A0',
        count: 1,
        repPos: { ts0: 0, s: 36, u: -40, h: 10 },
        sNorm: 0,
        uNorm: 0,
        phiRad: 0,
        chordDistanceM: 56,
        isOverheadArch: false,
        primaryActivity: 'gliding',
        hasRally: false,
        actorKind: 'agent',
      },
    ];

    const obs = observeSurroundings(world, {
      ground: flat,
      water: null,
      featuresOverride: features,
      presenceClusters: clusters,
      acousticCues: [
        {
          id: 'wf-1',
          kind: 'waterfall',
          pos: { ts0: 0, s: 46, u: 50, h: 45 },
          intensity: 0.8,
          caption: 'Rushing waterfall ahead-right',
        },
      ],
      radiusM: 500,
    });

    expect(obs.version).toBe(AGENT_API_VERSION);
    expect(obs.pose.yawDeg).toBe(0);
    expect(obs.pose.aglM).toBeCloseTo(0, 1);
    expect(obs.environment.effectiveG).toBeGreaterThan(0.5);
    expect(obs.environment.airDensity).toBeGreaterThan(0);
    expect(obs.stuckHint.blockedAhead).toBe(false);

    // Distances must be monotonically sorted and wrap-accurate across s=0.
    for (let i = 1; i < obs.radar.length; i++) {
      expect(obs.radar[i]?.distM).toBeGreaterThanOrEqual(obs.radar[i - 1]?.distM ?? 0);
    }

    const peakContact = obs.radar.find((r) => r.id === 'feature:peak:101');
    expect(peakContact).toBeDefined();
    expect(peakContact?.distM).toBeCloseTo(100, 0);
    expect(peakContact?.bearingDeg).toBeCloseTo(0, 1);
    expect(peakContact?.relBearingDeg).toBeCloseTo(0, 1);
    expect(peakContact?.elevDeltaM).toBeCloseTo(150, 0);

    const humanContact = obs.radar.find((r) => r.id === 'p-human-1');
    expect(humanContact?.actorKind).toBe('human');
    expect(humanContact?.distM).toBeCloseTo(30, 0);

    const agentContact = obs.radar.find((r) => r.id === 'p-agent-2');
    expect(agentContact?.actorKind).toBe('agent');
    expect(agentContact?.relBearingDeg).toBeLessThan(0); // port/left (-u)

    expect(obs.radar.some((r) => r.kind === 'cairn')).toBe(true);
    expect(obs.radar.some((r) => r.kind === 'echo_stone')).toBe(true);
    expect(obs.radar.some((r) => r.kind === 'acoustic')).toBe(true);

    // Goal-directed scouting ranks overlook, waterfall, and nearest explorer cleanly.
    const overlooks = scoutCandidates(world, 'overlook', {
      ground: flat,
      water: null,
      featuresOverride: features,
      presenceClusters: clusters,
    });
    expect(overlooks[0]?.id).toBe('feature:peak:101');

    const waterfalls = scoutCandidates(world, 'waterfall', {
      ground: flat,
      water: null,
      featuresOverride: features,
    });
    expect(waterfalls[0]?.id).toBe('feature:waterfall:202');

    const explorers = scoutCandidates(world, 'nearest_explorer', {
      ground: flat,
      water: null,
      featuresOverride: [],
      presenceClusters: clusters,
    });
    expect(explorers[0]?.id).toBe('p-human-1');
  });

  it('detects steep cliffs and deep water in stuckHint and isolates throwing/nullish inputs', () => {
    const world = createWorld(['no-sim-water']);
    // Steep 20 m cliff wall starting at s >= 3 m (only on the right + forward, clear on the left -u).
    const cliffGround = createHeightFieldGround((_ts0, s, u) => (s >= 2.5 && u >= -1 ? 20 : 0), C);
    setRing(world, SMALL_RING, { ts0: 5, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);

    const cliffObs = observeSurroundings(world, {
      ground: cliffGround,
      water: null,
      featuresOverride: [],
    });
    expect(cliffObs.stuckHint.blockedAhead).toBe(true);
    expect(cliffObs.stuckHint.slopeDegAhead).toBeGreaterThan(42);
    expect(cliffObs.stuckHint.suggest).toBe('sidestep_left');

    const flat = createFlatGround(C, 0);
    const deepWater: Water = {
      waterAt: (_ts0, s) =>
        s >= 2
          ? { kind: 'sea', surfaceM: 5, depthM: 8, flowS: 0, flowU: 0 }
          : { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 },
    };
    const waterObs = observeSurroundings(world, {
      ground: flat,
      water: deepWater,
      featuresOverride: [],
    });
    expect(waterObs.stuckHint.blockedAhead).toBe(true);
    expect(waterObs.stuckHint.waterDepthAheadM).toBeGreaterThan(2);

    // Nullish world & throwing providers must never crash.
    expect(() => observeSurroundings(null as unknown as World)).not.toThrow();
    const throwingGround: Ground = {
      heightAt: () => {
        throw new Error('height boom');
      },
      sweepCapsule: () => {
        throw new Error('sweep boom');
      },
    };
    const throwingWater: Water = {
      waterAt: () => {
        throw new Error('water boom');
      },
    };
    const safeObs = observeSurroundings(world, {
      ground: throwingGround,
      water: throwingWater,
      featuresOverride: [null as unknown as Feature],
    });
    expect(Number.isFinite(safeObs.pose.aglM)).toBe(true);
    expect(Number.isFinite(safeObs.stuckHint.slopeDegAhead)).toBe(true);
  });
});

describe('sim/agent-api — Channel 2 sampleLocalGrid', () => {
  it('rotates ego-oriented grid to yaw, marks cliffs/water/overlays, and clamps odd grid dimensions', () => {
    const world = createWorld(['no-sim-water']);
    // Gentle slope rising strictly along +u (starboard) at 2 m per 4 m step (elevDeltaDm = +20 per +u cell).
    const slopedGround = createHeightFieldGround((_ts0, _s, u) => u * 0.5, C);
    // Face +u (yaw = +PI/2): now "ahead" (row 0) is +u (higher), and "right" (col N-1) is -s (flat).
    setRing(world, SMALL_RING, { ts0: 10, s: 10, u: 0, h: EYE_HEIGHT_M }, [Math.PI / 2, 0]);

    const grid = sampleLocalGrid(world, {
      size: 16, // even -> clamped to odd 17
      stepM: 4,
      ground: slopedGround,
      water: {
        waterAt: (_ts0, _s, u) =>
          u <= -8
            ? { kind: 'lake', surfaceM: 2, depthM: 3, flowS: 0, flowU: 0 }
            : { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 },
      },
      featuresOverride: [
        {
          id: 55,
          kind: 'peak',
          pos: { ts0: 10, s: 10, u: 16, h: 8 }, // 16 m ahead (+u) -> row = 8 - 4 = 4, col = 8
          score: 0.9,
          sizeM: 40,
          nameSeed: 55,
        },
      ],
    });

    expect(grid.size).toBe(17);
    expect(grid.elevDeltaDm.length).toBe(289);
    expect(grid.surface.length).toBe(289);
    expect(grid.walkable.length).toBe(289);

    const center = 8 * 17 + 8;
    expect(grid.elevDeltaDm[center]).toBe(0);
    // Row 0, col 8 is 32 m ahead (+u = +32 -> h = +16 m -> +160 dm).
    expect(grid.elevDeltaDm[0 * 17 + 8]).toBe(160);
    // Row 16, col 8 is 32 m behind (-u = -32 -> submerged deep water 'W', unwalkable '0').
    expect(grid.surface[16 * 17 + 8]).toBe('W');
    expect(grid.walkable[16 * 17 + 8]).toBe('0');

    // Landmark 16 m ahead projects to exact cell (row 4, col 8).
    expect(grid.overlays).toContainEqual({
      row: 4,
      col: 8,
      kind: 'landmark',
      id: 'feature:peak:55',
      label: 'peak',
    });

    // Dimension clamping bounds [5, 33].
    expect(sampleLocalGrid(world, { size: 2, ground: slopedGround, water: null }).size).toBe(5);
    expect(sampleLocalGrid(world, { size: 99, ground: slopedGround, water: null }).size).toBe(33);
    expect(() => sampleLocalGrid(null as unknown as World)).not.toThrow();
  });

  it('samples a real worldgen RingContext 17×17 grid well under budget (< 10 ms real, 10x CI cap)', async () => {
    const ctx = ringContext(SMALL_RING);
    const ground = groundFor(ctx);
    const world = createWorld(['no-sim-water']);
    const startH = ground.heightAt(12, 16, 0);
    setRing(world, SMALL_RING, { ts0: 12, s: 16, u: 0, h: startH + EYE_HEIGHT_M }, [0.3, 0]);

    let lastGrid = sampleLocalGrid(world, { ctx, ground, water: null, size: 17, stepM: 4 });
    const iters = 20;
    const m = await measureBudget(() => {
      for (let i = 0; i < iters; i++) {
        lastGrid = sampleLocalGrid(world, { ctx, ground, water: null, size: 17, stepM: 4 });
      }
    });
    const perCallMs = m.normalisedMs / iters;
    console.log(
      `[sim-agent-api] sampleLocalGrid 17x17 worldgen: ${perCallMs.toFixed(3)} ms/call (factor ${m.runnerFactor.toFixed(2)}, real budget 5 ms)`,
    );
    expect(lastGrid.surface.length).toBe(289);
    expect(lastGrid.elevDeltaDm.every(Number.isFinite)).toBe(true);
    // Real budget: 5 ms for full 289-point worldgen terrain+material grid; 10x CI cap = 50 ms.
    expect(perCallMs).toBeLessThan(50);
  });
});

describe('sim/agent-api — Autopilot (move_to) & stuck recovery', () => {
  it('walks across the s=0 seam via real stepWorld physics without teleporting and arrives cleanly', () => {
    const systems = discoverSystems();
    const world = createWorld(['no-sim-water']);
    const flat = createFlatGround(C, 0);
    setPlayerGround(world, flat);

    const tilesAround = C / TILE_BASE_M;
    setRing(world, SMALL_RING, { ts0: tilesAround - 1, s: 54, u: 0, h: EYE_HEIGHT_M }, [
      Math.PI,
      0,
    ]);

    const res = runAutopilotSimulation(
      world,
      systems,
      {
        target: { kind: 'pos', pos: { ts0: 0, s: 10, u: 4, h: 0 } },
        mode: 'walk',
        run: true,
        arrivalRadiusM: 2.5,
        maxDurationS: 15,
        ground: flat,
        water: null,
      },
      TICK_S,
    );

    expect(res.status).toBe('arrived');
    expect(res.distanceRemainingM).toBeLessThanOrEqual(2.5);
    // Real walking/running (~20 m at 5 m/s) must take multiple seconds of real sim ticks (not teleport!).
    expect(res.ticksRun).toBeGreaterThan(150);
    expect(Math.abs(deltaPosS(res.finalPos, { ts0: 0, s: 10, u: 4, h: 0 }, C))).toBeLessThanOrEqual(
      3,
    );
  });

  it('supports bearing-relative navigation and respects timeout budgets', () => {
    const systems = discoverSystems();
    const world = createWorld(['no-sim-water']);
    const flat = createFlatGround(C, 0);
    setPlayerGround(world, flat);
    setRing(world, SMALL_RING, { ts0: 10, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);

    const arrived = runAutopilotSimulation(
      world,
      systems,
      {
        target: { kind: 'bearing', bearingDeg: 90, distM: 12 },
        arrivalRadiusM: 2,
        maxDurationS: 10,
        ground: flat,
        water: null,
      },
      TICK_S,
    );
    expect(arrived.status).toBe('arrived');
    expect(arrived.finalPos.u).toBeGreaterThan(9.5);

    // 500 m walk with 2 s budget must terminate cleanly with status: 'timeout'.
    const timedOut = runAutopilotSimulation(
      world,
      systems,
      {
        target: { kind: 'bearing', bearingDeg: 0, distM: 500 },
        maxDurationS: 2,
        ground: flat,
        water: null,
      },
      TICK_S,
    );
    expect(timedOut.status).toBe('timeout');
    expect(timedOut.ticksRun).toBe(120);
  });

  it('steers around a partial cliff pillar ahead and arrives cleanly on the far side', () => {
    const systems = discoverSystems();
    const world = createWorld(['no-sim-water']);
    // 20 m tall cliff block directly between start (s=10, u=0) and target (s=32, u=0), open past |u| > 3.
    const pillarGround = createHeightFieldGround(
      (_ts0, s, u) => (s >= 14 && s <= 18 && u >= -2 && u <= 4 ? 20 : 0),
      C,
    );
    setPlayerGround(world, pillarGround);
    setRing(world, SMALL_RING, { ts0: 5, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);

    const res = runAutopilotSimulation(
      world,
      systems,
      {
        target: { kind: 'pos', pos: { ts0: 5, s: 32, u: 0, h: 0 } },
        arrivalRadiusM: 2.5,
        maxDurationS: 15,
        ground: pillarGround,
        water: null,
      },
      TICK_S,
    );

    expect(res.status).toBe('arrived');
    expect(res.distanceRemainingM).toBeLessThanOrEqual(2.5);
  });

  it('executes multi-stage stuck recovery and returns status: stuck cleanly when completely boxed in', () => {
    const systems = discoverSystems();
    const world = createWorld(['no-sim-water']);
    // 20 m vertical box pit trapping the explorer inside |s - 10| <= 1 && |u| <= 1.
    const pitGround = createHeightFieldGround(
      (_ts0, s, u) => (Math.abs(s - 10) <= 1.0 && Math.abs(u) <= 1.0 ? 0 : 20),
      C,
    );
    setPlayerGround(world, pitGround);
    setRing(world, SMALL_RING, { ts0: 5, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);

    const res = runAutopilotSimulation(
      world,
      systems,
      {
        target: { kind: 'pos', pos: { ts0: 5, s: 40, u: 0, h: 0 } },
        maxDurationS: 15,
        ground: pitGround,
        water: null,
      },
      TICK_S,
    );

    expect(res.status).toBe('stuck');
    expect(res.recoveryAttempts).toBe(3);
    expect(res.surroundings.stuckHint.blockedAhead).toBe(true);

    // Degenerate inputs never throw.
    const badState = createAutopilotState(null as unknown as World, {
      target: { kind: 'bearing', bearingDeg: Number.NaN, distM: Number.NaN },
    });
    expect(badState.active).toBe(false);
    expect(stepAutopilot(null as unknown as World, badState, Number.NaN).status).toBe('stuck');
  });

  it('hardens Option B glass-bay walkability & stuck probing (including defaulted oneill-banded-v1), overflow-safe ts0 wrap, malformed contacts & nullish options', () => {
    const base = ringSpecFromName('oneill-agent-hardening', { ringClass: 'bishop' }).spec;
    const optionBDefaulted = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: '  ONEILL-BANDED-V1  ' as unknown as typeof base.generator,
    };
    const optionA = { ...optionBDefaulted, bands: 1 };
    const flat = createFlatGround(optionBDefaulted.circumferenceM, 5);

    expect(resolveAgentOptionBBandPairs(SMALL_RING)).toBe(0);
    expect(resolveAgentOptionBBandPairs(optionA)).toBe(0);
    expect(resolveAgentOptionBBandPairs(optionBDefaulted)).toBe(3);
    expect(resolveAgentOptionBBandPairs({ ...optionBDefaulted, bands: 6 })).toBe(3);
    expect(resolveAgentOptionBBandPairs({ ...optionBDefaulted, bands: 3 })).toBe(3);
    expect(resolveAgentOptionBBandPairs(null)).toBe(0);

    // Strip 0 is solid land [0, C/6); strip 1 is glass skylight [C/6, 2C/6).
    const borderS = optionBDefaulted.circumferenceM / 6;
    const beforeGlassS = borderS - 2;
    const beforeGlassPos: RingPos = {
      ts0: Math.floor(beforeGlassS / TILE_BASE_M),
      s: beforeGlassS % TILE_BASE_M,
      u: 0,
      h: 5,
    };
    const onGlassS = borderS + 10;
    const onGlassPos: RingPos = {
      ts0: Math.floor(onGlassS / TILE_BASE_M),
      s: onGlassS % TILE_BASE_M,
      u: 0,
      h: 5,
    };

    expect(isAgentPosOnOptionBWindow(optionBDefaulted, beforeGlassPos)).toBe(false);
    expect(isAgentPosOnOptionBWindow(optionBDefaulted, onGlassPos)).toBe(true);
    expect(isAgentPosOnOptionBWindow(optionA, onGlassPos)).toBe(false);

    // Forward probe facing +s (yaw = 0) into the Option B glass skylight boundary must flag blockedAhead!
    const stuck = probeForwardStuckHint(optionBDefaulted, beforeGlassPos, 0, flat, null, null);
    expect(stuck.blockedAhead).toBe(true);
    expect(stuck.suggest).not.toBeNull();
    // Facing -s (yaw = pi) back onto solid land is unblocked.
    expect(
      probeForwardStuckHint(optionBDefaulted, beforeGlassPos, Math.PI, flat, null, null)
        .blockedAhead,
    ).toBe(false);

    // Local grid marks glass skylight cells ahead as boundary ('B') and unwalkable ('0').
    const world = createWorld(['no-sim-water']);
    setPlayerGround(world, flat);
    setRing(
      world,
      optionBDefaulted,
      { ...beforeGlassPos, h: beforeGlassPos.h + EYE_HEIGHT_M },
      [0, 0],
    );
    const grid = sampleLocalGrid(world, { size: 7, stepM: 4, ground: flat, water: null });
    // Row 0 is farthest ahead (+s, inside the glass skylight strip); center cell (3,3) is on solid land.
    expect(grid.surface[3]).toBe('B');
    expect(grid.walkable[3]).toBe('0');
    expect(grid.walkable[3 * 7 + 3]).toBe('1');

    // Overflow-safe wrapAgentAbsS and wrapAgentDeltaS on extreme ts0 = 1e308.
    const hugePos: RingPos = { ts0: 1e308, s: 16, u: 0, h: 5 };
    const absS = wrapAgentAbsS(hugePos, SMALL_RING.circumferenceM);
    expect(Number.isFinite(absS)).toBe(true);
    expect(absS).toBeGreaterThanOrEqual(0);
    expect(absS).toBeLessThan(SMALL_RING.circumferenceM);
    expect(
      Number.isFinite(wrapAgentDeltaS(hugePos, beforeGlassPos, SMALL_RING.circumferenceM)),
    ).toBe(true);

    // Malformed contacts (non-string id / NaN count) and nullish opts/config/ring never throw.
    const obs = observeSurroundings(world, {
      ground: flat,
      water: null,
      presenceClusters: [
        {
          id: 123 as unknown as string,
          sector: 'bad-id',
          count: Number.NaN,
          repPos: beforeGlassPos,
          sNorm: 0,
          uNorm: 0,
          phiRad: 0,
          chordDistanceM: 0,
          isOverheadArch: false,
          primaryActivity: 'walking',
          hasRally: false,
        },
        {
          id: 'good-explorer',
          sector: 'ok',
          count: Number.NaN,
          repPos: beforeGlassPos,
          sNorm: 0,
          uNorm: 0,
          phiRad: 0,
          chordDistanceM: 0,
          isOverheadArch: false,
          primaryActivity: 'walking',
          hasRally: false,
        },
      ],
      acousticCues: [
        {
          id: null as unknown as string,
          kind: 'wind',
          pos: beforeGlassPos,
          intensity: 0.5,
          caption: 'bad',
        },
      ],
    });
    expect(obs.radar.some((r) => r.id === 'good-explorer')).toBe(true);
    expect(() =>
      observeSurroundings(world, null as unknown as Parameters<typeof observeSurroundings>[1]),
    ).not.toThrow();
    expect(() =>
      scoutCandidates(world, 'overlook', null as unknown as Parameters<typeof scoutCandidates>[2]),
    ).not.toThrow();
    expect(() =>
      sampleLocalGrid(world, null as unknown as Parameters<typeof sampleLocalGrid>[1]),
    ).not.toThrow();
    expect(() =>
      probeForwardStuckHint(
        null as unknown as typeof optionBDefaulted,
        beforeGlassPos,
        Number.NaN,
        null,
        null,
        null,
      ),
    ).not.toThrow();
    expect(() =>
      createAutopilotState(world, null as unknown as Parameters<typeof createAutopilotState>[1]),
    ).not.toThrow();
    expect(() =>
      runAutopilotSimulation(
        null as unknown as World,
        [],
        null as unknown as Parameters<typeof runAutopilotSimulation>[2],
      ),
    ).not.toThrow();
  });
});
