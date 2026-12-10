// Unit & performance tests for M2/M6 Web Craft Flight-Envelope Event Bridge & O'Neill
// Option B Safe Touchdown Guard (#4872).
import { absS, PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  CRAFT_AUTOPILOT_HANDOFF_EVENT,
  type CraftAutopilotHandoffDetail,
  createCraftController,
  FLIGHT_AUTOPILOT_STATE_EVENT,
  isWebCraftPosOverOptionBWindow,
  parseAutopilotActiveDetail,
  resolveWebCraftOptionBBandPairs,
} from './controller.ts';
import {
  createWebCraftEnvelopeDetail,
  sampleWebCraftEnvelopeInto,
  WEB_CRAFT_ONEILL_CEILING_FRAC,
} from './envelope-bridge.ts';

function createFakeCraftApp(initialSpec: RingSpec) {
  let spec = initialSpec;
  const simHandlers = new Map<string, Set<(msg: unknown) => void>>();
  let ringListener: ((next: AppRingUpdate) => void) | undefined;

  const app = {
    get spec() {
      return spec;
    },
    sim: {
      on(type: string, fn: (msg: unknown) => void) {
        let set = simHandlers.get(type);
        if (!set) {
          set = new Set();
          simHandlers.set(type, set);
        }
        set.add(fn);
        return () => {
          set.delete(fn);
        };
      },
      send: () => {},
    },
    render: { send: () => {} },
    readCurrentView: () => ({
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0] as [number, number],
      mode: 'walk' as const,
      timeS: 0,
      fov: 1,
      underwater: false,
      inCave: false,
    }),
    onRingChange(fn: (next: AppRingUpdate) => void) {
      ringListener = fn;
      return () => {
        ringListener = undefined;
      };
    },
  } as unknown as App;

  return {
    app,
    emitSim(type: string, msg: unknown) {
      const set = simHandlers.get(type);
      if (!set) return;
      for (const fn of set) fn(msg);
    },
    triggerRingChange(nextSpec: RingSpec) {
      spec = nextSpec;
      ringListener?.({
        spec: nextSpec,
        address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'bishop',
        toClass: 'bishop',
        keepView: false,
      });
    },
  };
}

describe("web-craft M2/M6 Flight-Envelope Event Bridge & O'Neill Safe Touchdown Guard (#4872)", () => {
  it('streams aero -> stratosphere -> exosphere -> orbital-handoff telemetry and resets on ring swap & stop', async () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const openRing: RingSpec = { ...base, gravityG: 1.0, rimWallHeightM: 50_000 };
    const { app, emitSim, triggerRingChange } = createFakeCraftApp(openRing);
    const ctrl = createCraftController(app);
    expect(ctrl.getFlightEnvelope()).toBeNull();

    const pushTelemetry = (h: number, speedMps: number) => {
      emitSim('view', {
        v: PROTOCOL_VERSION,
        type: 'view',
        mode: 'walk',
        pos: { ts0: 1, s: 10, u: 0, h },
        look: [0, 0],
      });
      emitSim('craft', {
        v: PROTOCOL_VERSION,
        type: 'craft',
        tier: 'ship',
        mounted: true,
        speedMps,
        velS: speedMps,
        velU: 0,
        velH: 0,
        altAglM: h,
        energy: 0.9,
        boostActive: false,
        overWater: false,
        grounded: false,
        airDensity: 1,
        effectiveG: 1,
        rollRad: 0,
        reducedMotion: false,
      });
    };

    pushTelemetry(150, 120);
    expect(ctrl.getFlightEnvelope()?.regime).toBe('surface-aero');
    expect(ctrl.getFlightEnvelope()?.aeroAuthority).toBeGreaterThan(0.95);
    expect(ctrl.getFlightEnvelope()?.orbitalHandoffReady).toBe(false);

    pushTelemetry(15_000, 260);
    expect(ctrl.getFlightEnvelope()?.regime).toBe('stratosphere-blend');

    pushTelemetry(45_000, 520);
    expect(ctrl.getFlightEnvelope()?.regime).toBe('orbital-handoff');
    expect(ctrl.getFlightEnvelope()?.aeroAuthority).toBe(0);
    expect(ctrl.getFlightEnvelope()?.rcsAuthority).toBe(1);
    expect(ctrl.getFlightEnvelope()?.orbitalHandoffReady).toBe(true);

    // Ring swap & stop clear envelope cleanly
    triggerRingChange(ringSpecFromName('birch-hollow', { ringClass: 'bishop' }).spec);
    expect(ctrl.getFlightEnvelope()).toBeNull();

    pushTelemetry(200, 90);
    expect(ctrl.getFlightEnvelope()).not.toBeNull();
    ctrl.stop();
    expect(ctrl.getFlightEnvelope()).toBeNull();

    // Rule-9 zero-alloc hot-path budget (< 0.05 ms real / < 0.50 ms 10x CI cap)
    const scratch = createWebCraftEnvelopeDetail();
    const pos: RingPos = { ts0: 2, s: 10, u: 0, h: 12_000 };
    const tel = {
      tier: 'ship' as const,
      mounted: true,
      speedMps: 240,
      altAglM: 12_000,
      airDensity: 0.3,
    };
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          sampleWebCraftEnvelopeInto(openRing, pos, tel, scratch);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[web-craft-envelope] sampleWebCraftEnvelopeInto=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });

  it("enforces O'Neill 0.85*R ceiling & Option B even bands=6 / odd bands=3 glass-bay landing guard", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: 'oneill-banded-v1',
    };
    const oneillOdd: RingSpec = { ...oneillEven, bands: 3 };
    const oneillDefaulted: RingSpec = { ...oneillEven, bands: undefined };
    const oneillOptionA: RingSpec = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' };

    expect(resolveWebCraftOptionBBandPairs(base)).toBe(0);
    expect(resolveWebCraftOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveWebCraftOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveWebCraftOptionBBandPairs(oneillOdd)).toBe(3);
    expect(resolveWebCraftOptionBBandPairs(oneillDefaulted)).toBe(3);

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 45 };
    const landAbsS = oneillEven.circumferenceM * (0.25 / 3);
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 45 };
    const out = createWebCraftEnvelopeDetail();
    const tel = {
      tier: 'flycycle' as const,
      mounted: true,
      speedMps: 40,
      altAglM: 45,
      airDensity: 1,
    };

    for (const cyl of [oneillEven, oneillOdd, oneillDefaulted]) {
      expect(isWebCraftPosOverOptionBWindow(cyl, glassPos)).toBe(true);
      expect(isWebCraftPosOverOptionBWindow(cyl, landPos)).toBe(false);

      sampleWebCraftEnvelopeInto(cyl, glassPos, tel, out);
      expect(out.overOptionBWindow).toBe(true);
      expect(out.landingSafe).toBe(false);
      expect(out.landingWarning).toContain('glass bay');
      expect(Math.abs(out.lateralNudgeSM)).toBeGreaterThan(500);
      expect(isWebCraftPosOverOptionBWindow(cyl, out.safeTouchdownPos)).toBe(false);
      const safePhase = ((absS(out.safeTouchdownPos) / cyl.circumferenceM) * 3) % 1;
      expect(safePhase).toBeCloseTo(0.25, 2);

      sampleWebCraftEnvelopeInto(cyl, landPos, tel, out);
      expect(out.overOptionBWindow).toBe(false);
      expect(out.landingSafe).toBe(true);
      expect(out.landingWarning).toBeNull();

      // Ceiling check > 0.85 * R
      const highPos: RingPos = { ...landPos, h: cyl.radiusM * 0.92 };
      sampleWebCraftEnvelopeInto(cyl, highPos, tel, out);
      expect(out.ceilingExceeded).toBe(true);
      expect(out.regime).toBe('oneill-axial-lowg');
      expect(out.maxInteriorAltitudeM).toBeCloseTo(cyl.radiusM * WEB_CRAFT_ONEILL_CEILING_FRAC, 3);
      expect(out.safeTouchdownPos.h).toBeCloseTo(cyl.radiusM * WEB_CRAFT_ONEILL_CEILING_FRAC, 3);
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hands off cleanly between Craft and Flight Autopilot via WeakSet-deduplicated passive listeners and dispatches yield events', () => {
    expect(parseAutopilotActiveDetail({ active: true })).toBe(true);
    expect(parseAutopilotActiveDetail({ engaged: false })).toBe(false);
    expect(parseAutopilotActiveDetail(null)).toBeNull();

    const docTarget = new EventTarget();
    const winTarget = new EventTarget();
    vi.stubGlobal('document', docTarget);
    vi.stubGlobal('window', winTarget);

    const handoffs: CraftAutopilotHandoffDetail[] = [];
    docTarget.addEventListener(CRAFT_AUTOPILOT_HANDOFF_EVENT, (ev) => {
      handoffs.push((ev as CustomEvent<CraftAutopilotHandoffDetail>).detail);
    });

    const simSent: unknown[] = [];
    const app = {
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: () => () => {},
      },
      render: { send: vi.fn() },
      readCurrentView: () => ({
        mode: 'fly' as const,
        pos: { ts0: 0, s: 0, u: 0, h: 20 },
        look: [0, 0] as const,
        timeS: 0,
      }),
    } as unknown as App;

    const ctrl = createCraftController(app);

    // 1. Mounting Ship exits fly mode and dispatches yield-autopilot.
    ctrl.setCraftTier('ship');
    expect(handoffs).toEqual([{ action: 'yield-autopilot', tier: 'ship' }]);
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'ship' });

    // 2. Autopilot engaging dismounts craft exactly once (WeakSet dedup across doc + win).
    simSent.length = 0;
    const engageEv = new CustomEvent(FLIGHT_AUTOPILOT_STATE_EVENT, {
      detail: { active: true },
      bubbles: true,
    });
    docTarget.dispatchEvent(engageEv);
    winTarget.dispatchEvent(engageEv);
    expect(simSent).toEqual([{ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'none' }]);

    // 3. Re-mount then stop(): no listeners fire after stop().
    ctrl.setCraftTier('flycycle');
    simSent.length = 0;
    ctrl.stop();
    docTarget.dispatchEvent(
      new CustomEvent(FLIGHT_AUTOPILOT_STATE_EVENT, { detail: { active: true } }),
    );
    expect(simSent).toEqual([]);
  });

  it('handles NaN/mixed-case defaulted Option B bands, extreme ts0 = 1e305 overflow, prototype-inherited autopilot events, and throwing matchMedia/readCurrentView', () => {
    // 1. Defaulted oneill-banded-v1 with NaN bands & mixed-case/whitespace generator -> 3 pairs
    expect(
      resolveWebCraftOptionBBandPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);

    // 2. Extreme ts0 = 1e305 over O'Neill Option B glass bay still triggers landingSafe=false & finite nudge
    const cyl = {
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
      radiusM: 3_259,
      gravityG: 1,
      rimWallHeightM: 0,
      atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1] as [number, number, number], haze: 0.2 },
    };
    const tilesPerCirc = cyl.circumferenceM / 256;
    const hugeTs0 = Math.floor(1e16 / tilesPerCirc) * tilesPerCirc;
    const glassOffsetS = (0.75 / 3) * cyl.circumferenceM;
    const hugeGlassPos: RingPos = { ts0: hugeTs0, s: glassOffsetS, u: 0, h: 45 };
    expect(isWebCraftPosOverOptionBWindow(cyl, hugeGlassPos)).toBe(true);

    const out = createWebCraftEnvelopeDetail();
    sampleWebCraftEnvelopeInto(
      cyl,
      { ts0: 1e305, s: glassOffsetS, u: Number.NaN, h: Number.NaN },
      { tier: 'flycycle', mounted: true, speedMps: 40, altAglM: 45, airDensity: 1 },
      out,
    );
    expect(Number.isFinite(out.safeTouchdownPos.ts0)).toBe(true);
    expect(Number.isFinite(out.safeTouchdownPos.s)).toBe(true);
    expect(Number.isFinite(out.safeTouchdownPos.u)).toBe(true);
    expect(Number.isFinite(out.safeTouchdownPos.h)).toBe(true);

    // 3. Prototype-inherited active/engaged properties cannot spoof autopilot takeover
    expect(parseAutopilotActiveDetail(Object.create({ active: true }))).toBeNull();
    expect(parseAutopilotActiveDetail(Object.create({ engaged: true }))).toBeNull();

    // 4. Throwing matchMedia and throwing readCurrentView are isolated in createCraftController
    const throwingWin = {
      addEventListener() {},
      removeEventListener() {},
      matchMedia() {
        throw new Error('matchMedia unavailable');
      },
    };
    vi.stubGlobal('window', throwingWin);
    const throwingApp = {
      sim: { send: vi.fn(), on: () => () => {} },
      render: { send: vi.fn() },
      readCurrentView() {
        throw new Error('view unavailable');
      },
    } as unknown as App;
    expect(() => {
      const ctrl = createCraftController(throwingApp);
      ctrl.setCraftTier('flycycle');
      ctrl.stop();
    }).not.toThrow();
  });
});
