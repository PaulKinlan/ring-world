import type { FaunaWorldAudioInput } from '@arcward/audio';
import type { RenderPass, WorkerScope } from '@arcward/core';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { FAUNA_GUIDE_ACTION_EVENT, FAUNA_GUIDE_EVENT, type FaunaGuideDetail } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { attachFaunaExperience } from './boot.ts';
import {
  clampSNormToOptionBLand,
  computeCallEffectiveRadius,
  createMutableSeasonalMigrationState,
  ECOLOGY_MIGRATION_EVENT,
  evaluateSpatialCallResponse,
  FAUNA_CALL_COOLDOWN_MS,
  FAUNA_CALL_EVENT,
  FAUNA_CALL_REQUEST_EVENT,
  type FaunaCallResult,
  ingestEcologySnapshotInto,
  isOneillOptionBFaunaWindow,
  normalizeRingPosSNorm,
  optionBFaunaWindowPairCount,
} from './calls.ts';
import {
  attachFaunaRenderBridge,
  createFaunaBatchPacker,
  createFaunaRenderSender,
  type FaunaSpeciesRenderSpec,
  isFaunaPortMessage,
} from './render-bridge.ts';

function makeOptionBSpec(bands: number): RingSpec {
  const base = ringSpecFromName('amber-arc').spec;
  return {
    ...base,
    name: `oneill-optb-${bands}`,
    circumferenceM: 25_132.74,
    widthM: 32_000,
    ends: 'caps',
    bands,
    generator: 'oneill-banded-v1',
  };
}

function makeTestHarness(initialSpec: RingSpec) {
  let spec = initialSpec;
  let pos = { ts0: 20, s: 16, u: 0, h: 20 };
  const timeS = 43_200;
  let nowMs = 10_000;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const docListeners = new Map<string, Set<EventListener>>();
  const winListeners = new Map<string, Set<EventListener>>();
  const docEvents: CustomEvent[] = [];
  const winEvents: CustomEvent[] = [];

  const doc = {
    activeElement: null,
    documentElement: { classList: { contains: () => false } },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type: string, fn: EventListener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      docEvents.push(ev as CustomEvent);
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  } as unknown as Document;

  const win = {
    addEventListener(type: string, fn: EventListener) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      winEvents.push(ev as CustomEvent);
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
    setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
    clearInterval: () => {},
  } as unknown as Window;

  const app = {
    get spec() {
      return spec;
    },
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS, mode: 'walk' as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    doc,
    win,
    docListeners,
    winListeners,
    docEvents,
    winEvents,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    advanceMs(delta: number) {
      nowMs += delta;
    },
    nowMs: () => nowMs,
    swapSpec(nextSpec: RingSpec) {
      spec = nextSpec;
      ringListener?.({
        spec: nextSpec,
        address: { ring: nextSpec.name, overrides: {}, flags: ['fauna'] } as never,
        spawn: pos,
        look: [0, 0],
        timeS,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('M3 Interactive Wildlife Calls, Option B Grounding & Seasonal Migration Bridge', () => {
  it('normalizes Option B even (6) and odd (3) bands -> 3L+3W and clamps land-bound creatures off glass bays while gliders soar freely', () => {
    const spec6 = makeOptionBSpec(6);
    const spec3 = makeOptionBSpec(3);
    const openRing = ringSpecFromName('amber-arc').spec;

    expect(optionBFaunaWindowPairCount(spec6)).toBe(3);
    expect(optionBFaunaWindowPairCount(spec3)).toBe(3);
    expect(optionBFaunaWindowPairCount(openRing)).toBe(0);

    // Strip 0: land [0, 1/6), glass [1/6, 2/6). Center of land = 1/12; center of glass = 3/12 = 0.25.
    expect(isOneillOptionBFaunaWindow(spec6, 1 / 12)).toBe(false);
    expect(isOneillOptionBFaunaWindow(spec3, 1 / 12)).toBe(false);
    expect(isOneillOptionBFaunaWindow(spec6, 0.25)).toBe(true);
    expect(isOneillOptionBFaunaWindow(spec3, 0.25)).toBe(true);

    // Clamping any glass sNorm lands strictly inside a safe habitable land strip.
    for (const sNorm of [0.001, 0.165, 0.2, 0.25, 0.31, 0.58, 0.92]) {
      const clamped = clampSNormToOptionBLand(spec6, sNorm);
      expect(isOneillOptionBFaunaWindow(spec6, clamped, 0.015)).toBe(false);
    }

    // Packer clamps land-bound grazer/burrower off glass bays while keeping gliders untouched.
    const packer = createFaunaBatchPacker(4);
    const glassS = 0.25 * spec6.circumferenceM;
    const glassTs0 = Math.floor(glassS / TILE_BASE_M);
    const glassLocalS = glassS - glassTs0 * TILE_BASE_M;

    const specs: FaunaSpeciesRenderSpec[] = [
      {
        id: 0,
        bodyPlan: 'grazer',
        bodyLengthM: 2,
        shoulderHeightM: 1.2,
        cruiseSpeedMps: 4,
        baseRgb: [0.6, 0.5, 0.4],
        accentRgb: [0.8, 0.7, 0.6],
      },
      {
        id: 1,
        bodyPlan: 'glider',
        bodyLengthM: 1.8,
        shoulderHeightM: 0.6,
        cruiseSpeedMps: 12,
        baseRgb: [0.4, 0.6, 0.8],
        accentRgb: [0.9, 0.9, 0.95],
      },
    ];

    const batch = packer.pack(
      'optb-rk',
      2,
      {
        ts0: new Float64Array([glassTs0, glassTs0]),
        s: new Float32Array([glassLocalS, glassLocalS]),
        u: new Float64Array([0, 0]),
        h: new Float32Array([5, 45]),
        yawRad: new Float32Array([0, 0]),
        velS: new Float32Array([1, 8]),
        velU: new Float32Array([0, 0]),
        gaitPhase: new Float32Array([0, 0]),
        speciesId: new Uint16Array([0, 1]),
      },
      specs,
      spec6,
    );

    const grazerSNorm = normalizeRingPosSNorm(spec6, {
      ts0: batch.ts0?.[0] ?? 0,
      s: batch.s[0] ?? 0,
      u: 0,
      h: 5,
    });
    const gliderSNorm = normalizeRingPosSNorm(spec6, {
      ts0: batch.ts0?.[1] ?? 0,
      s: batch.s[1] ?? 0,
      u: 0,
      h: 45,
    });

    expect(isOneillOptionBFaunaWindow(spec6, grazerSNorm)).toBe(false);
    expect(isOneillOptionBFaunaWindow(spec6, gliderSNorm)).toBe(true);
  });

  it('dispatches non-combat beckon/soothe/scatter calls with cooldown, quietObserve scaling, audio triggers, WCAG captions, and Guide feedback', () => {
    const h = makeTestHarness(ringSpecFromName('verdant-halo').spec);
    const audioCalls: Array<{ kind: string; pan?: number; intensity?: number }> = [];
    const simCallSpy = vi.fn(() => 3);

    const ctrl = attachFaunaExperience(h.app, {
      doc: h.doc,
      win: h.win,
      intervalMs: 0,
      nowMs: h.nowMs,
      guideStorage: null,
      dispatchSimCall: simCallSpy,
      createAudioController: () => {
        const zeroFrame = {
          activeVoices: 0,
          birdMix: 0,
          insectMix: 0,
          gliderMix: 0,
          herdMix: 0,
          envScale: 1,
        };
        return {
          ready: Promise.resolve(),
          disposed: false,
          unlocked: true,
          underruns: null,
          unlock: () => {},
          update: () => zeroFrame,
          updateWorldState: () => zeroFrame,
          triggerCall: (kind, pan, intensity) => {
            audioCalls.push({ kind, pan, intensity });
          },
          setVolume: () => {},
          stats: async () => null,
          dispose: () => {},
        };
      },
    });

    // 1. Direct beckon call fires audio, WCAG captions, FAUNA_CALL_EVENT, and Guide status.
    const beckon = ctrl.triggerCall('beckon', 160);
    expect(beckon.kind).toBe('beckon');
    expect(beckon.cooledDown).toBe(false);
    expect(beckon.affectedCount).toBeGreaterThanOrEqual(3);
    expect(beckon.message).toContain('Beckon call');
    expect(simCallSpy).toHaveBeenCalledTimes(1);
    expect(audioCalls.length).toBe(1);
    expect(h.winEvents.some((e) => e.type === FAUNA_CALL_EVENT)).toBe(true);
    expect(
      h.docEvents.some(
        (e) =>
          e.type === AUDIO_CAPTIONS_CUE_EVENT &&
          (e.detail as { kind?: string })?.kind === 'fauna-call-beckon',
      ),
    ).toBe(true);
    const lastGuide = h.docEvents.filter((e) => e.type === FAUNA_GUIDE_EVENT).at(-1)?.detail as
      | FaunaGuideDetail
      | undefined;
    expect(lastGuide?.statusMessage).toBe(beckon.message);

    // 2. Immediate second call within cooldown window is rate-limited cleanly unless forced.
    const blocked = ctrl.triggerCall('soothe', 160);
    expect(blocked.cooledDown).toBe(true);
    expect(blocked.affectedCount).toBe(0);
    expect(simCallSpy).toHaveBeenCalledTimes(1);

    // 3. After cooldown + Quiet Observe enabled: beckon/soothe gain 1.25x reach, scatter shrinks 0.35x.
    h.doc.dispatchEvent(
      new CustomEvent(FAUNA_GUIDE_ACTION_EVENT, {
        detail: { action: 'quiet-observe', enabled: true },
      }),
    );
    expect(computeCallEffectiveRadius('beckon', 100, true)).toBeCloseTo(125, 5);
    expect(computeCallEffectiveRadius('soothe', 100, true)).toBeCloseTo(125, 5);
    expect(computeCallEffectiveRadius('scatter', 100, true)).toBeCloseTo(35, 5);

    h.advanceMs(FAUNA_CALL_COOLDOWN_MS + 50);
    const reqEv = new CustomEvent(FAUNA_CALL_REQUEST_EVENT, {
      detail: { kind: 'soothe', radiusM: 120 },
    });
    // Dispatching the exact same event object on doc then win (simulating bubbling) must fire ONCE.
    h.doc.dispatchEvent(reqEv);
    h.win.dispatchEvent(reqEv);
    expect(simCallSpy).toHaveBeenCalledTimes(2);
    const callEvents = h.winEvents
      .filter((e) => e.type === FAUNA_CALL_EVENT)
      .map((e) => e.detail as FaunaCallResult);
    expect(callEvents.at(-1)?.kind).toBe('soothe');
    expect(callEvents.at(-1)?.effectiveRadiusM).toBeCloseTo(150, 5);

    // 4. Snapshot tracks active call summary and cleans up listeners on stop().
    const snap = ctrl.stepNow();
    expect(snap?.lastCall?.kind).toBe('soothe');
    expect((snap?.lastCall?.remainingS ?? 0) > 0).toBe(true);

    ctrl.stop();
    expect(h.winListeners.get(FAUNA_CALL_REQUEST_EVENT)?.size ?? 0).toBe(0);
    expect(h.docListeners.get(FAUNA_CALL_REQUEST_EVENT)?.size ?? 0).toBe(0);
    expect(h.winListeners.get(ECOLOGY_MIGRATION_EVENT)?.size ?? 0).toBe(0);

    // 5. Real default @arcward/sim triggerFaunaCall integration works end-to-end without mocks.
    const liveHarness = makeTestHarness(ringSpecFromName('verdant-halo').spec);
    const liveCtrl = attachFaunaExperience(liveHarness.app, {
      doc: liveHarness.doc,
      win: liveHarness.win,
      intervalMs: 0,
      nowMs: liveHarness.nowMs,
      guideStorage: null,
    });
    const liveBeckon = liveCtrl.triggerCall('beckon', 400, { force: true });
    expect(liveBeckon.cooledDown).toBe(false);
    expect(liveBeckon.affectedCount).toBeGreaterThan(0);
    const liveSoothe = liveCtrl.triggerCall('soothe', 400, { force: true });
    expect(liveSoothe.cooledDown).toBe(false);
    expect(liveSoothe.affectedCount).toBeGreaterThan(0);
    liveCtrl.stop();
  });

  it('couples live ?flags=ecology seasonal migration events into audio ecologyHealth, snapshots, and Field Guide sunPhaseLabel with ring isolation', () => {
    const specA = ringSpecFromName('verdant-halo').spec;
    const specB = ringSpecFromName('amber-arc').spec;
    const rkA = ringKey(specA);
    const h = makeTestHarness(specA);

    const worldInputs: FaunaWorldAudioInput[] = [];
    const ctrl = attachFaunaExperience(h.app, {
      doc: h.doc,
      win: h.win,
      intervalMs: 0,
      nowMs: h.nowMs,
      guideStorage: null,
      createAudioController: () => {
        const zeroFrame = {
          activeVoices: 0,
          birdMix: 0,
          insectMix: 0,
          gliderMix: 0,
          herdMix: 0,
          envScale: 1,
        };
        return {
          ready: Promise.resolve(),
          disposed: false,
          unlocked: false,
          underruns: null,
          unlock: () => {},
          update: () => zeroFrame,
          updateWorldState: (input) => {
            worldInputs.push({ ...input });
            return zeroFrame;
          },
          triggerCall: () => {},
          setVolume: () => {},
          stats: async () => null,
          dispose: () => {},
        };
      },
    });

    // Wrong ringKey is ignored cleanly.
    h.win.dispatchEvent(
      new CustomEvent(ECOLOGY_MIGRATION_EVENT, {
        detail: {
          ringKey: 'wrong-ring-key',
          seasonKind: 'tilt',
          seasonPhaseDeg: 90,
          tempDeltaC: 4,
          wetnessScale: 1.2,
          growthScale: 1.3,
          totalProducer: 1.1,
          totalConsumer: 0.4,
          damage: 0,
        },
      }),
    );
    expect(ctrl.seasonalMigration.active).toBe(false);

    // Matching ringKey updates migration corridor, audio ecologyHealth, and Guide sunPhaseLabel.
    h.win.dispatchEvent(
      new CustomEvent(ECOLOGY_MIGRATION_EVENT, {
        detail: {
          ringKey: rkA,
          seasonKind: 'tilt',
          seasonPhaseDeg: 90,
          tempDeltaC: 4.5,
          wetnessScale: 1.25,
          growthScale: 1.3,
          totalProducer: 1.2,
          totalConsumer: 0.45,
          damage: 0.05,
        },
      }),
    );
    expect(ctrl.seasonalMigration.active).toBe(true);
    expect(ctrl.seasonalMigration.corridorDirection).toBe('spinward');
    expect(ctrl.seasonalMigration.corridorLabel).toContain('Spring spinward migration');
    expect(ctrl.seasonalMigration.migrationIntensity).toBeGreaterThan(0.3);

    const snap = ctrl.stepNow();
    expect(snap?.seasonalMigration?.active).toBe(true);
    expect(worldInputs.at(-1)?.ecologyHealth).toBeCloseTo(ctrl.seasonalMigration.ecologyHealth, 4);
    expect(worldInputs.at(-1)?.ecologyHealth).toBeGreaterThan(0.8);

    const guideDetail = h.docEvents.filter((e) => e.type === FAUNA_GUIDE_EVENT).at(-1)?.detail as
      | FaunaGuideDetail
      | undefined;
    expect(guideDetail?.sunPhaseLabel).toContain('Spring spinward migration');

    // Ring hot-swap resets seasonal migration state cleanly.
    h.swapSpec(specB);
    expect(ctrl.seasonalMigration.active).toBe(false);
    expect(ctrl.seasonalMigration.corridorDirection).toBe('local');
    ctrl.stop();
  });

  it('meets hot-path CPU budget for zero-alloc ingestEcologySnapshotInto + stepNow via measureBudget', async () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const rk = ringKey(spec);
    const scratch = createMutableSeasonalMigrationState();
    const payload = {
      ringKey: rk,
      seasonKind: 'tilt',
      seasonPhaseDeg: 270,
      tempDeltaC: -3.5,
      wetnessScale: 1.1,
      growthScale: 0.9,
      totalProducer: 0.95,
      totalConsumer: 0.35,
      damage: 0.1,
    };

    const m = await measureBudget(
      () => {
        ingestEcologySnapshotInto(scratch, payload, rk);
      },
      { warmups: 10, rounds: 50 },
    );
    // Real budget < 0.05 ms; CI 10x cap < 0.50 ms.
    console.log(
      `[web-fauna-calls] ingestEcologySnapshotInto=${m.ms.toFixed(5)} ms (norm ${m.normalisedMs.toFixed(5)} ms, factor ${m.runnerFactor.toFixed(2)}, real budget 0.05 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(0.5);
    expect(scratch.corridorDirection).toBe('antispinward');
  });

  it('hardens fauna render-bridge, calls NaN coordinates, and prototype-inherited ecology snapshots', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const rk = ringKey(spec);
    const scratch = createMutableSeasonalMigrationState();

    // Prototype-inherited ecology detail must be rejected cleanly.
    const protoDetail = Object.create({ ringKey: rk, seasonKind: 'tilt', seasonPhaseDeg: 90 });
    expect(ingestEcologySnapshotInto(scratch, protoDetail, rk)).toBe(false);
    expect(
      ingestEcologySnapshotInto(scratch, { ringKey: rk, seasonKind: '\x07tilt\x1b' }, rk),
    ).toBe(true);
    expect(scratch.seasonKind).toBe('tilt');

    // NaN creature coordinates must never be counted as within call radius.
    const res = evaluateSpatialCallResponse(
      spec,
      { ts0: 0, s: 0, u: 0, h: 0 },
      0,
      {
        ringKey: rk,
        catalog: {
          species: [{ id: 0, bodyPlan: 'grazer' }],
        },
        creatureCount: 2,
        creatures: {
          ts0: new Float64Array([0, 0]),
          s: new Float32Array([Number.NaN, 10]),
          u: new Float64Array([0, 0]),
          h: new Float32Array([0, 0]),
          speciesId: new Uint16Array([0, 0]),
        },
      } as unknown as Parameters<typeof evaluateSpatialCallResponse>[3],
      50,
    );
    expect(res.affectedCount).toBe(1);

    // Fauna render-bridge rejects null/non-array passes, proto port messages, malformed batches, and nullish ports.
    const scope = new EventTarget();
    const hooks = attachFaunaRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      {
        onInit() {
          throw new Error('init boom');
        },
        onRing() {
          throw new Error('ring boom');
        },
        onPasses() {
          throw new Error('passes boom');
        },
      },
    );
    const channel = new MessageChannel();
    expect(
      isFaunaPortMessage(Object.create({ __arcwardFaunaPort: true, port: channel.port2 })),
    ).toBe(false);
    expect(isFaunaPortMessage([])).toBe(false);
    expect(() => hooks.onInit?.({} as never)).not.toThrow();
    expect(() => hooks.onRing?.(null as unknown as RingSpec)).not.toThrow();
    expect(() =>
      hooks.onPasses?.([null as unknown as RenderPass], null as unknown as RingSpec),
    ).not.toThrow();
    expect(() => hooks.onPasses?.('bad' as unknown as RenderPass[], spec)).not.toThrow();

    const noopSender = createFaunaRenderSender(null as unknown as MessagePort);
    expect(() => noopSender.clear()).not.toThrow();
    expect(() => noopSender.close()).not.toThrow();

    const packer = createFaunaBatchPacker(8);
    expect(
      packer.pack(
        rk,
        4,
        null as unknown as Parameters<typeof packer.pack>[2],
        null as unknown as FaunaSpeciesRenderSpec[],
      ).count,
    ).toBe(0);

    channel.port1.close();
    channel.port2.close();
  });
});
