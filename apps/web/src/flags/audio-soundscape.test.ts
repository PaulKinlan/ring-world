import {
  computeCraftAirspeedFactor,
  computeHighAltitudeFactor,
  computeRimWallPan,
  computeRimWallProximity,
} from '@arcward/audio';
import { type CraftTelemetry, parseFlags, type RingSpec } from '@arcward/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_A11Y_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
} from '../audio/a11y-bridge.ts';
import {
  FOOTSTEP_BASE_VOLUME,
  SOUNDSCAPE_BASE_VOLUME,
  SOUNDSCAPE_WITH_DIRECTOR_DUCK,
} from '../audio/soundscape-boot.ts';
import { computeSoundscapeSnapshotParams } from '../audio/soundscape-params.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../craft/bridge.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags } from '../skeleton/wire.ts';
import { buildRing } from '../world.ts';
import flag from './audio-soundscape.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

const mathFns = {
  computeCraftAirspeedFactor,
  computeHighAltitudeFactor,
  computeRimWallPan,
  computeRimWallProximity,
};

function fakeSpec(over: Partial<RingSpec> = {}): RingSpec {
  const { spec } = buildRing('amber-hollow', { ringClass: 'tuned' });
  return {
    ...spec,
    ...over,
  };
}

const AUDIO_CAPTIONS_STORAGE_KEY = 'arcward.ui.audioCaptions';
const AUDIO_CAPTIONS_CHANGE_EVENT = 'arcward:audio-captions-change';

function fakeEnv(
  storedA11y?: Record<string, unknown>,
  storedMuted?: string,
  storedCaptions?: string,
) {
  const winListeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const docEvents: CustomEvent[] = [];
  const docAttrs = new Map<string, string>();
  const win = {
    localStorage: {
      getItem: (key: string) => {
        if (key === AUDIO_A11Y_STORAGE_KEY && storedA11y) return JSON.stringify(storedA11y);
        if (key === AUDIO_MUTE_STORAGE_KEY && storedMuted !== undefined) return storedMuted;
        if (key === AUDIO_CAPTIONS_STORAGE_KEY && storedCaptions !== undefined) {
          return storedCaptions;
        }
        return null;
      },
    },
    addEventListener(type: string, fn: () => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn();
    },
  };
  const doc = {
    documentElement: {
      setAttribute(k: string, v: string) {
        docAttrs.set(k, v);
      },
      removeAttribute(k: string) {
        docAttrs.delete(k);
      },
      getAttribute(k: string) {
        return docAttrs.get(k) ?? null;
      },
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: CustomEvent) {
      docEvents.push(ev);
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
  const gains: { gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> } }[] = [];
  const contexts: { resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  class FakeAudioContext {
    sampleRate = 48_000;
    currentTime = 0;
    destination = {};
    createGain = () => {
      const g = {
        gain: { value: 0.6, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(g);
      return g;
    };
    audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    constructor() {
      contexts.push(this);
    }
  }
  const nodes: FakeAudioWorkletNode[] = [];
  class FakeAudioWorkletNode {
    port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
    onprocessorerror = null;
    connect = vi.fn();
    disconnect = vi.fn();
    name: string;
    options: unknown;
    constructor(_ctx: unknown, name: string, options?: unknown) {
      this.name = name;
      this.options = options;
      nodes.push(this);
    }
  }
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
  return { win, doc, docAttrs, docEvents, docListeners, contexts, nodes, gains };
}

function fakeApp(spec: RingSpec, getView: () => LiveViewPose | null): App {
  return {
    spec,
    sim: { on: () => () => {} },
    readLiveView: getView,
  } as unknown as App;
}

describe('audio-soundscape flag math and lifecycle', () => {
  // Pre-warm lazy runtime modules (including `world-probe-fallback.ts`, split out in #4618)
  // before fake-timer tests run so `startFallback()`'s dynamic `import()` resolves on microtask
  // flush instead of racing real Vite module I/O against `vi.advanceTimersByTimeAsync` (#4627).
  beforeAll(async () => {
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
      import('@arcward/worldgen'),
      import('../audio/soundscape-audio-shim.ts'),
      import('../audio/soundscape-boot.ts'),
      import('../audio/world-probe-fallback.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);
  });

  const activeDisposers: Array<() => void> = [];
  const applyTracked = (app: App): (() => void) | undefined => {
    const d = flag.apply?.(app);
    if (d) activeDisposers.push(d);
    return d;
  };

  afterEach(() => {
    while (activeDisposers.length > 0) {
      try {
        activeDisposers.pop()?.();
      } catch {
        // Ensure a failed assertion never leaks `activeSoundscapeCount` into subsequent tests.
      }
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('computes rim-wall proximity/pan, shadow-edge stillness, high altitude, and cave enclosure cleanly', () => {
    const spec = fakeSpec({ widthM: 40_000 });
    const lightDay = {
      sunDirLocal: [0, 0, 1] as [number, number, number],
      sunVisible: 1,
      skyLight: 1,
    };
    const lightShadow = {
      sunDirLocal: [0, 0, 1] as [number, number, number],
      sunVisible: 0,
      skyLight: 0.1,
    };

    // Against +u rim wall while facing spinward (+s, yaw=0) -> pan = +1 (right).
    const nearPlusWall = computeSoundscapeSnapshotParams(
      {
        spec,
        pos: { ts0: 0, s: 10, u: 19_900, h: 12 },
        yawRad: 0,
        speedMps: 6,
        airThicknessM: 30_000,
        light: lightDay,
        groundH: 10,
      },
      mathFns,
    );
    expect(nearPlusWall.rimProximity).toBeGreaterThan(0.95);
    expect(nearPlusWall.rimPan).toBeCloseTo(1, 5);
    expect(nearPlusWall.daylight).toBe(1);
    expect(nearPlusWall.enclosure).toBe(0);

    // Turning antispinward (yaw = pi) swings the same +u rim wall to left (-1).
    const facingAnti = computeSoundscapeSnapshotParams(
      {
        spec,
        pos: { ts0: 0, s: 10, u: 19_900, h: 12 },
        yawRad: Math.PI,
        speedMps: 6,
        airThicknessM: 30_000,
        light: lightShadow,
      },
      mathFns,
    );
    expect(facingAnti.rimPan).toBeCloseTo(-1, 5);
    expect(facingAnti.daylight).toBeLessThan(0.1);

    // Underground cave below terrain surface activates enclosure, caveDepth, and dripActivity.
    const inCave = computeSoundscapeSnapshotParams(
      {
        spec,
        pos: { ts0: 0, s: 10, u: 0, h: 42 },
        yawRad: 0,
        speedMps: 3,
        airThicknessM: 30_000,
        light: lightDay,
        groundH: 60,
      },
      mathFns,
    );
    expect(inCave.enclosure).toBeGreaterThan(0.8);
    expect(inCave.caveDepth).toBeGreaterThan(0.2);
    expect(inCave.dripActivity).toBeGreaterThan(0.4);
  });

  it('starts AudioContext strictly on the first user gesture while feeding captions cleanly and cleans up on dispose', async () => {
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
      import('../audio/soundscape-audio-shim.ts'),
      import('../audio/soundscape-boot.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);
    vi.useFakeTimers();
    const { win, docEvents, contexts } = fakeEnv(undefined, undefined, 'on');
    const spec = fakeSpec({ widthM: 40_000 });
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: { ts0: 0, s: 0, u: 19_500, h: 10 },
      look: [0, 0],
    }));

    const dispose = applyTracked(app);
    expect(typeof dispose).toBe('function');
    // Before any click/key gesture: AudioContext MUST NOT be constructed (31-onboarding.md).
    expect(contexts).toHaveLength(0);

    // Flush Promise.all microtasks and advance 10 Hz poll timer cleanly.
    await vi.advanceTimersByTimeAsync(250);
    expect(contexts).toHaveLength(0);
    // Accessible cues still emit before audio starts (or when muted).
    expect(docEvents.some((ev) => ev.type === 'arcward:audio-soundscape-cue')).toBe(true);

    // First user gesture wakes AudioContext once cleanly.
    win.dispatch('pointerdown');
    expect(contexts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(50);

    dispose?.();
    expect(contexts[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('resets cue hysteresis and unsubscribes cleanly on app.onRingChange (#940)', async () => {
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
      import('../audio/soundscape-audio-shim.ts'),
      import('../audio/soundscape-boot.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);
    vi.useFakeTimers();
    const { docEvents } = fakeEnv(undefined, undefined, 'on');
    const specA = fakeSpec({ widthM: 40_000 });
    const specB = fakeSpec({ widthM: 40_000 });
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const app = {
      spec: specA,
      sim: { on: () => () => {} },
      readLiveView: (): LiveViewPose => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 19_500, h: 10 },
        look: [0, 0],
      }),
      onRingChange(fn: (next: AppRingUpdate) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const dispose = applyTracked(app);
    expect(ringListeners.size).toBe(1);

    await vi.advanceTimersByTimeAsync(150);
    const rimBefore = docEvents.filter(
      (ev) => (ev.detail as { kind?: string } | undefined)?.kind === 'rim-shear',
    ).length;
    expect(rimBefore).toBe(1);

    // Hot-swap ring -> tracker resets immediately so the new ring's cues emit without waiting for old cooldown.
    (app as { spec: RingSpec }).spec = specB;
    for (const fn of ringListeners) {
      fn({ spec: specB, timeS: 0 } as unknown as AppRingUpdate);
    }
    await vi.advanceTimersByTimeAsync(150);
    const rimAfter = docEvents.filter(
      (ev) => (ev.detail as { kind?: string } | undefined)?.kind === 'rim-shear',
    ).length;
    expect(rimAfter).toBe(2);

    dispose?.();
    expect(ringListeners.size).toBe(0);
  });

  it('forwards world-probe spatial acoustics, craft slipstream, and true surface airDensity + setMotion (#1131, #1132)', async () => {
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
      import('../audio/soundscape-audio-shim.ts'),
      import('../audio/soundscape-boot.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);
    const spec = fakeSpec({ widthM: 40_000 });
    const lightDay = {
      sunDirLocal: [0, 0, 1] as [number, number, number],
      sunVisible: 1,
      skyLight: 1,
    };

    const withProbe = computeSoundscapeSnapshotParams(
      {
        spec,
        pos: { ts0: 0, s: 10, u: 0, h: 120 },
        yawRad: 0,
        speedMps: 240,
        airThicknessM: 30_000,
        light: lightDay,
        probe: {
          groundH: 100,
          submerged: 0,
          waterProximity: 0.72,
          waterFlow: 0.85,
          waterPan: -0.65,
          waterfallProximity: 0.9,
          waterfallPan: 0.75,
          shelter: 0.3,
          cliffEcho: 0.6,
          foliageRustle: 0.7,
          biomeChorus: 0.55,
          wetness: 0.8,
          surfaceMaterial: 'grass',
        },
      },
      mathFns,
    );
    expect(withProbe.waterProximity).toBe(0.72);
    expect(withProbe.waterFlow).toBe(0.85);
    expect(withProbe.waterPan).toBe(-0.65);
    expect(withProbe.waterfallProximity).toBe(0.9);
    expect(withProbe.waterfallPan).toBe(0.75);
    expect(withProbe.cliffEcho).toBe(0.6);
    expect(withProbe.foliageRustle).toBe(0.7);
    expect(withProbe.biomeChorus).toBe(0.55);
    expect(withProbe.craftAirspeed).toBeGreaterThan(0.4);

    // Live high-altitude pose streams true heightM via motion message + unmodified surface airDensity.
    vi.useFakeTimers();
    const { win, nodes } = fakeEnv();
    const highAltM = 19_500;
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: highAltM },
      look: [0, 0],
    }));

    const dispose = applyTracked(app);
    await vi.advanceTimersByTimeAsync(50);
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(150);

    const worklet = nodes[0];
    expect(worklet).toBeDefined();
    const procOpts = (
      worklet?.options as
        | {
            processorOptions?: { initialHeightM?: number; initialParams?: { airDensity?: number } };
          }
        | undefined
    )?.processorOptions;
    expect(procOpts?.initialHeightM).toBe(highAltM);
    expect(procOpts?.initialParams?.airDensity).toBeCloseTo(spec.atmosphere.density, 5);
    expect(worklet?.port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'motion', heightM: highAltM }),
    );
    dispose?.();
  });

  it('triggers material-aware footsteps when walking on terrain and stops footsteps cleanly on dispose (#1172)', async () => {
    vi.useFakeTimers();
    // Use a dry land spec so ts0=0 is guaranteed dry terrain above sea level.
    const spec = fakeSpec({ oceanFraction: 0 });
    const { win, nodes } = fakeEnv();

    const worldgen = await import('@arcward/worldgen');
    const rctx = worldgen.ringContext(spec);
    const ts0 = 0;

    let stepS = 0;
    let curTs0 = ts0;
    let extraAltM = 0;
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: {
        ts0: curTs0,
        s: stepS,
        u: 0,
        h: worldgen.heightAt(rctx, curTs0, stepS, 0) + 1.65 + extraAltM,
      },
      look: [0, 0],
    }));

    const dispose = applyTracked(app);
    await vi.advanceTimersByTimeAsync(150);
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(150);

    const footstepNode = nodes.find((n) => n.name === 'arcward-footsteps');
    expect(footstepNode).toBeDefined();

    // Walk 6 m at ~5 m/s across 12 polls (100 ms each) -> must emit stride footstep triggers.
    for (let i = 1; i <= 12; i++) {
      stepS = i * 0.5;
      await vi.advanceTimersByTimeAsync(100);
    }
    const triggerCalls =
      footstepNode?.port.postMessage.mock.calls.filter(
        (c) => (c[0] as { type?: string } | undefined)?.type === 'trigger',
      ) ?? [];
    expect(triggerCalls.length).toBeGreaterThanOrEqual(2);

    // High-altitude Atlas teleport (>50 km) directly down onto ground must reset cadence and NOT
    // fire a spurious max-intensity landing thud.
    extraAltM = 5_000;
    await vi.advanceTimersByTimeAsync(100);
    const callsBeforeTeleport = footstepNode?.port.postMessage.mock.calls.length ?? 0;
    curTs0 = 2_000; // 128 km spinward teleport
    extraAltM = 0;
    await vi.advanceTimersByTimeAsync(100);
    const landCallsAfterTeleport =
      footstepNode?.port.postMessage.mock.calls.slice(callsBeforeTeleport).filter((c) => {
        const m = c[0] as { type?: string; kind?: string } | undefined;
        return m?.type === 'trigger' && m.kind === 'land';
      }) ?? [];
    expect(landCallsAfterTeleport).toHaveLength(0);

    dispose?.();
    expect(footstepNode?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
  });

  it('couples live ?flags=craft telemetry to slipstream, water-skim spray, vacuum silence, and mounted footstep suppression (#331)', async () => {
    vi.useFakeTimers();
    const spec = fakeSpec({ oceanFraction: 0 });
    const { win, docEvents, nodes } = fakeEnv();

    const worldgen = await import('@arcward/worldgen');
    const rctx = worldgen.ringContext(spec);
    const groundAt0 = worldgen.heightAt(rctx, 0, 0, 0);

    // Snapshot math check: Flycycle boost over water boosts slipstream + skim spray,
    // while Personal Ship at 2,400 m/s in vacuum stays strictly silent (craftAirspeed === 0).
    const lightDay = { sunVisible: 1, skyLight: 1 };
    const flycycleSkim: CraftTelemetry = {
      tier: 'flycycle',
      mounted: true,
      speedMps: 110,
      velS: 110,
      velU: 0,
      velH: 0,
      altAglM: 2.0,
      energy: 0.8,
      boostActive: true,
      overWater: true,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0.05,
      reducedMotion: false,
    };
    const skimPatch = computeSoundscapeSnapshotParams(
      {
        spec,
        pos: { ts0: 0, s: 0, u: 0, h: 2 },
        yawRad: 0,
        speedMps: 0,
        airThicknessM: 30_000,
        light: lightDay,
        craft: flycycleSkim,
      },
      mathFns,
    );
    expect(skimPatch.craftAirspeed).toBeGreaterThan(0.28);
    expect(skimPatch.waterProximity).toBeGreaterThan(0.5);
    expect(skimPatch.waterFlow).toBeGreaterThan(0.6);

    const exosphereShip: CraftTelemetry = {
      ...flycycleSkim,
      tier: 'ship',
      speedMps: 2_400,
      velS: 2_400,
      altAglM: 80_000,
      overWater: false,
      airDensity: 0,
    };
    const vacuumPatch = computeSoundscapeSnapshotParams(
      {
        spec,
        pos: { ts0: 0, s: 0, u: 0, h: 80_000 },
        yawRad: 0,
        speedMps: 2_400,
        airThicknessM: 30_000,
        light: lightDay,
        craft: exosphereShip,
      },
      mathFns,
    );
    expect(vacuumPatch.craftAirspeed).toBe(0);

    // Live runtime check: hovering Flycycle at 2.1 m AGL & 10 m/s MUST NOT emit walking footsteps,
    // high-speed Flycycle boost MUST emit 'craft-slipstream' caption and stream authoritative speed,
    // and vacuum Ship MUST NOT emit 'craft-slipstream'.
    let stepS = 0;
    let altM = groundAt0 + 2.1;
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: { ts0: 0, s: stepS, u: 0, h: altM },
      look: [0, 0],
    }));

    const dispose = applyTracked(app);
    await vi.advanceTimersByTimeAsync(150);
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(150);

    const soundscapeNode = nodes.find((n) => n.name === 'arcward-soundscape');
    const footstepNode = nodes.find((n) => n.name === 'arcward-footsteps');
    expect(soundscapeNode).toBeDefined();
    expect(footstepNode).toBeDefined();

    // 1. Hovering slow Flycycle near ground -> 0 phantom footsteps.
    publishCraftTelemetry(app, {
      ...flycycleSkim,
      speedMps: 10,
      velS: 10,
      boostActive: false,
      overWater: false,
      altAglM: 2.1,
    });
    const footCallsBeforeHover = footstepNode?.port.postMessage.mock.calls.length ?? 0;
    for (let i = 1; i <= 10; i++) {
      stepS = i * 1.0;
      await vi.advanceTimersByTimeAsync(100);
    }
    const hoverFootsteps =
      footstepNode?.port.postMessage.mock.calls.slice(footCallsBeforeHover).filter((c) => {
        return (c[0] as { type?: string } | undefined)?.type === 'trigger';
      }) ?? [];
    expect(hoverFootsteps).toHaveLength(0);

    // 2. Boosting Flycycle in atmosphere with stationary pose (simulating floating-origin rebase) ->
    // authoritative craft speed still reaches SoundscapeProcessor and emits 'craft-slipstream'.
    publishCraftTelemetry(app, {
      ...flycycleSkim,
      speedMps: 210,
      velS: 210,
      boostActive: true,
      overWater: false,
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(soundscapeNode?.port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'motion', speedMps: 210 }),
    );
    expect(
      docEvents.some(
        (ev) => (ev.detail as { kind?: string } | undefined)?.kind === 'craft-slipstream',
      ),
    ).toBe(true);

    // 3. Exospheric vacuum Ship after cooldown -> 0 bogus 'craft-slipstream' captions.
    publishCraftTelemetry(app, { ...flycycleSkim, speedMps: 0, velS: 0, boostActive: false });
    await vi.advanceTimersByTimeAsync(2_800);
    const cuesBeforeVacuum = docEvents.length;
    altM = 80_000;
    publishCraftTelemetry(app, exosphereShip);
    await vi.advanceTimersByTimeAsync(250);
    const vacuumSlipstreamCues = docEvents
      .slice(cuesBeforeVacuum)
      .filter((ev) => (ev.detail as { kind?: string } | undefined)?.kind === 'craft-slipstream');
    expect(vacuumSlipstreamCues).toHaveLength(0);

    // 4. Dismount cleanly back onto ground -> no spurious landing thud on first tick, then walking steps resume.
    clearCraftTelemetry(app);
    altM = worldgen.heightAt(rctx, 0, stepS, 0) + 1.65;
    const callsBeforeDismount = footstepNode?.port.postMessage.mock.calls.length ?? 0;
    await vi.advanceTimersByTimeAsync(100);
    const dismountLands =
      footstepNode?.port.postMessage.mock.calls.slice(callsBeforeDismount).filter((c) => {
        const m = c[0] as { type?: string; kind?: string } | undefined;
        return m?.type === 'trigger' && m.kind === 'land';
      }) ?? [];
    expect(dismountLands).toHaveLength(0);

    for (let i = 1; i <= 10; i++) {
      stepS += 0.5;
      altM = worldgen.heightAt(rctx, 0, stepS, 0) + 1.65;
      await vi.advanceTimersByTimeAsync(100);
    }
    const resumedSteps =
      footstepNode?.port.postMessage.mock.calls.slice(callsBeforeDismount).filter((c) => {
        const m = c[0] as { type?: string; kind?: string } | undefined;
        return m?.type === 'trigger' && m.kind === 'step';
      }) ?? [];
    expect(resumedSteps.length).toBeGreaterThanOrEqual(2);

    dispose?.();
  });

  it('hydrates and applies live ?flags=a11y-settings monoAudio, ambienceGain, and effectsGain to soundscape and footsteps (#1537)', async () => {
    vi.useFakeTimers();
    const spec = fakeSpec({ oceanFraction: 0 });
    const { win, doc, docListeners, nodes, gains } = fakeEnv({
      monoAudio: true,
      ambienceGain: 0.5,
      effectsGain: 0.4,
      uiGain: 1,
    });
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0],
    }));

    const dispose = applyTracked(app);
    await vi.advanceTimersByTimeAsync(100);
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(150);

    // Initial startup honors persisted gains & mono without any startup blast/pop, staying within subtle ceilings.
    expect(SOUNDSCAPE_BASE_VOLUME).toBeGreaterThan(0);
    expect(SOUNDSCAPE_BASE_VOLUME).toBeLessThanOrEqual(0.22);
    expect(FOOTSTEP_BASE_VOLUME).toBeGreaterThan(0);
    expect(FOOTSTEP_BASE_VOLUME).toBeLessThanOrEqual(0.35);
    expect(gains).toHaveLength(2);
    expect(gains[0]?.gain.value).toBeCloseTo(SOUNDSCAPE_BASE_VOLUME * 0.5, 5);
    expect(gains[1]?.gain.value).toBeCloseTo(FOOTSTEP_BASE_VOLUME * 0.4, 5);

    const soundscapeNode = nodes.find((n) => n.name === 'arcward-soundscape');
    const footstepNode = nodes.find((n) => n.name === 'arcward-footsteps');
    expect(soundscapeNode).toBeDefined();
    expect(footstepNode).toBeDefined();
    expect(
      (footstepNode?.options as { processorOptions?: { initialParams?: { mono?: boolean } } })
        ?.processorOptions?.initialParams?.mono,
    ).toBe(true);

    // Live a11y settings update scales soundscape & footstep gains and flips mono cleanly.
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: false, ambienceGain: 0.25, effectsGain: 0.8, uiGain: 0.5 },
      }),
    );
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      expect.closeTo(SOUNDSCAPE_BASE_VOLUME * 0.25, 5),
      0,
      expect.any(Number),
    );
    expect(gains[1]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      expect.closeTo(FOOTSTEP_BASE_VOLUME * 0.8, 5),
      0,
      expect.any(Number),
    );
    const footstepProcOpts = (
      footstepNode?.options as
        | { processorOptions?: { paramsBuffer?: SharedArrayBuffer | null } }
        | undefined
    )?.processorOptions;
    if (footstepProcOpts?.paramsBuffer) {
      const f32 = new Float32Array(footstepProcOpts.paramsBuffer);
      // Mono slot is FLOAT_BASE + 4 = index 6 (`0` = stereo, `1` = mono).
      expect(f32[6]).toBe(0);
    } else {
      expect(footstepNode?.port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'params',
          params: expect.objectContaining({ mono: false }),
        }),
      );
    }

    dispose?.();
    expect(docListeners.get(AUDIO_A11Y_CHANGE_EVENT)?.size ?? 0).toBe(0);
  });

  it('wires Builders Hall hallResonance into computeSoundscapeSnapshotParams, soundscape worklet params, and builders-hall captions (#1750)', async () => {
    const spec = fakeSpec({ oceanFraction: 0 });
    const snapActive = computeSoundscapeSnapshotParams(
      {
        spec,
        pos: { ts0: 0, s: 10, u: 0, h: 10 },
        yawRad: 0,
        speedMps: 0,
        airThicknessM: 30_000,
        light: { sunVisible: 1, skyLight: 1 },
        hallResonance: 0.85,
      },
      mathFns,
    );
    expect(snapActive.hallResonance).toBeCloseTo(0.85, 5);

    // Vacuum / above-atmosphere heights clamp hallResonance strictly to 0.
    const vacuumSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    expect(
      computeSoundscapeSnapshotParams(
        {
          spec: vacuumSpec,
          pos: { ts0: 0, s: 10, u: 0, h: 10 },
          yawRad: 0,
          speedMps: 0,
          airThicknessM: 30_000,
          light: { sunVisible: 1, skyLight: 1 },
          hallResonance: 0.9,
        },
        mathFns,
      ).hallResonance,
    ).toBe(0);
    expect(
      computeSoundscapeSnapshotParams(
        {
          spec,
          pos: { ts0: 0, s: 10, u: 0, h: 35_000 },
          yawRad: 0,
          speedMps: 0,
          airThicknessM: 30_000,
          light: { sunVisible: 1, skyLight: 1 },
          hallResonance: 0.9,
        },
        mathFns,
      ).hallResonance,
    ).toBe(0);

    // End-to-end flag poll emits hallResonance cleanly onto soundscape worklet params near an undercroft vault.
    vi.useFakeTimers();
    const worldgen = await import('@arcward/worldgen');
    const rctx = worldgen.ringContext(spec);
    const layout = worldgen.getTransitLayout(rctx);
    const searchRadiusM = Math.hypot(layout.cellSpanS * 1.5, rctx.halfWidthM + 1000);
    const stations = worldgen.stationsNear(rctx, { ts0: 0, s: 0, u: 0, h: 10 }, searchRadiusM);
    const targetStation = stations.find((st) => st.kind === 'buried-undercroft') ?? stations[0];
    if (!targetStation) throw new Error('expected at least one transit hall station on test ring');
    const targetPos =
      targetStation.kind === 'buried-undercroft'
        ? targetStation.vaultPos
        : targetStation.surfacePos;

    const { win, docEvents, nodes } = fakeEnv();
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: targetPos,
      look: [0, 0],
    }));

    const dispose = applyTracked(app);
    await vi.advanceTimersByTimeAsync(100);
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(150);

    const audioMod = await import('@arcward/audio');
    const soundscapeNode = nodes.find((n) => n.name === 'arcward-soundscape');
    expect(soundscapeNode).toBeDefined();
    const procOpts = (
      soundscapeNode?.options as
        | { processorOptions?: { paramsBuffer?: SharedArrayBuffer | null } }
        | undefined
    )?.processorOptions;
    let observedHall = 0;
    if (procOpts?.paramsBuffer) {
      const parsed = audioMod.emptySoundscapeParams();
      audioMod.readSoundscapeParams(audioMod.soundscapeViews(procOpts.paramsBuffer), parsed);
      observedHall = parsed.hallResonance;
    } else {
      const sentHallValues =
        soundscapeNode?.port.postMessage.mock.calls
          .map(
            (c) =>
              (c[0] as { type?: string; params?: { hallResonance?: number } })?.params
                ?.hallResonance,
          )
          .filter((v): v is number => typeof v === 'number') ?? [];
      observedHall = Math.max(0, ...sentHallValues);
    }
    expect(observedHall).toBeGreaterThan(0.5);

    const hallCaption = docEvents.find(
      (e) => (e.detail as { kind?: string } | undefined)?.kind === 'builders-hall',
    );
    expect(hallCaption?.detail).toMatchObject({
      kind: 'builders-hall',
      label: "Builders' hall resonance",
      direction: 'center',
    });

    dispose?.();
  });

  it('graduates audio-soundscape to default-on in core while honoring opt-out flags, state events, and HUD mute (#10443)', async () => {
    expect(flag.defaultEnabled).toBe(true);
    const registered = allFlags();
    const bareDefaults = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(flagsOn(bareDefaults, registered).some((f) => f.name === 'audio-soundscape')).toBe(true);
    expect(
      flagsOn([...parseFlags('?flags=no-audio-soundscape'), ...bareDefaults], registered).some(
        (f) => f.name === 'audio-soundscape',
      ),
    ).toBe(false);
    expect(
      flagsOn([...parseFlags('?flags=-audio-soundscape'), ...bareDefaults], registered).some(
        (f) => f.name === 'audio-soundscape',
      ),
    ).toBe(false);

    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/ui'),
      import('../audio/soundscape-audio-shim.ts'),
      import('../audio/soundscape-boot.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);
    vi.useFakeTimers();
    const { win, doc, docAttrs, docEvents, contexts, gains } = fakeEnv(undefined, 'muted', 'on');
    const spec = fakeSpec({ widthM: 40_000 });
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: { ts0: 0, s: 0, u: 19_500, h: 10 },
      look: [0, 0],
    }));

    const dispose = applyTracked(app);
    expect(docAttrs.get(AUDIO_SOUNDSCAPE_ACTIVE_ATTR)).toBe('on');
    expect(docAttrs.get('data-arcward-audio-controls')).toBe('off');
    expect(
      docEvents.some(
        (ev) =>
          ev.type === AUDIO_SOUNDSCAPE_STATE_EVENT &&
          (ev.detail as { active?: boolean; showControls?: boolean } | undefined)?.active ===
            true &&
          (ev.detail as { showControls?: boolean } | undefined)?.showControls === false,
      ),
    ).toBe(true);
    // Zero AudioContext before first gesture even when default-on.
    expect(contexts).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(150);
    // Captions still emit while muted before gesture.
    expect(docEvents.some((ev) => ev.type === 'arcward:audio-soundscape-cue')).toBe(true);

    // First user gesture unlocks AudioContext, starting muted (gain = 0) per persisted preference.
    win.dispatch('pointerdown');
    expect(contexts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(gains.length).toBeGreaterThanOrEqual(2);
    for (const g of gains) {
      expect(g.gain.value).toBe(0);
    }

    // Unmuting via HUD event restores non-zero gain smoothly; re-muting zeroes gain again.
    doc.dispatchEvent(
      new CustomEvent(AUDIO_MUTE_CHANGE_EVENT, { detail: { muted: false } }) as CustomEvent,
    );
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenCalledWith(
      SOUNDSCAPE_BASE_VOLUME,
      expect.any(Number),
      expect.any(Number),
    );
    expect(gains[1]?.gain.setTargetAtTime).toHaveBeenCalledWith(
      FOOTSTEP_BASE_VOLUME,
      expect.any(Number),
      expect.any(Number),
    );

    doc.dispatchEvent(
      new CustomEvent(AUDIO_MUTE_CHANGE_EVENT, { detail: { muted: true } }) as CustomEvent,
    );
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
      expect.any(Number),
    );
    expect(gains[1]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
      expect.any(Number),
    );

    dispose?.();
    expect(docAttrs.has(AUDIO_SOUNDSCAPE_ACTIVE_ATTR)).toBe(false);
    expect(docAttrs.has('data-arcward-audio-controls')).toBe(false);
    expect(
      docEvents.some(
        (ev) =>
          ev.type === AUDIO_SOUNDSCAPE_STATE_EVENT &&
          (ev.detail as { active?: boolean } | undefined)?.active === false,
      ),
    ).toBe(true);

    // Explicit `?flags=audio-soundscape` sets data-arcward-audio-controls="on" and showControls: true.
    const explicitApp = {
      ...app,
      address: { ring: 'amber-hollow', overrides: {}, flags: ['audio-soundscape'] },
    } as unknown as App;
    const disposeExplicit = applyTracked(explicitApp);
    expect(docAttrs.get('data-arcward-audio-controls')).toBe('on');
    expect(docEvents.at(-1)?.detail).toMatchObject({ active: true, showControls: true });
    disposeExplicit?.();
    expect(docAttrs.has('data-arcward-audio-controls')).toBe(false);
  });

  it('cross-ducks ambient soundscape bed by 40% when audio-director is active without muting footsteps (#6305)', async () => {
    expect(SOUNDSCAPE_WITH_DIRECTOR_DUCK).toBeCloseTo(0.6, 5);
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('../audio/soundscape-audio-shim.ts'),
      import('../audio/soundscape-boot.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);
    vi.useFakeTimers();
    const { win, doc, docListeners, gains } = fakeEnv(undefined, 'on');
    const spec = fakeSpec({ widthM: 40_000 });
    const appWithDirector = {
      ...fakeApp(spec, () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] })),
      flags: ['audio-soundscape', 'audio-director'],
    } as unknown as App;

    const dispose = applyTracked(appWithDirector);
    await vi.advanceTimersByTimeAsync(100);
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(150);

    expect(gains).toHaveLength(2);
    expect(gains[0]?.gain.value).toBeCloseTo(
      SOUNDSCAPE_BASE_VOLUME * SOUNDSCAPE_WITH_DIRECTOR_DUCK,
      5,
    );
    expect(gains[1]?.gain.value).toBeCloseTo(FOOTSTEP_BASE_VOLUME, 5);
    dispose?.();
    expect(docListeners.get('arcward:audio-director-status')?.size ?? 0).toBe(0);

    // Live director activation/deactivation ducks and restores smoothly without app.flags.
    gains.length = 0;
    const standalone = fakeApp(spec, () => ({
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0],
    }));
    const disposeLive = applyTracked(standalone);
    await vi.advanceTimersByTimeAsync(100);
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(150);

    expect(gains[0]?.gain.value).toBeCloseTo(SOUNDSCAPE_BASE_VOLUME, 5);
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-director-status', { detail: { active: true } }),
    );
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      expect.closeTo(SOUNDSCAPE_BASE_VOLUME * SOUNDSCAPE_WITH_DIRECTOR_DUCK, 5),
      expect.any(Number),
      expect.any(Number),
    );
    // No second set of footfalls when traversal starts. Restore the fallback
    // even if traversal fails while the rest of the director remains active.
    for (const active of [true, false, true]) {
      doc.dispatchEvent(
        new CustomEvent('arcward:audio-director-status', {
          detail: { active: true, traversal: { active } },
        }),
      );
      expect(gains[1]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
        active ? 0 : FOOTSTEP_BASE_VOLUME,
        expect.any(Number),
        expect.any(Number),
      );
    }
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-director-status', { detail: { active: false } }),
    );
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      expect.closeTo(SOUNDSCAPE_BASE_VOLUME, 5),
      expect.any(Number),
      expect.any(Number),
    );
    expect(gains[1]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      FOOTSTEP_BASE_VOLUME,
      expect.any(Number),
      expect.any(Number),
    );
    disposeLive?.();
  });

  it('defers soundscape-boot on bare / until captions enable or gesture and cleans up on early stop (#6849)', async () => {
    vi.useFakeTimers();
    const { win, doc, docEvents, contexts } = fakeEnv();
    const spec = fakeSpec({ widthM: 40_000 });
    const readLiveView = vi.fn(
      (): LiveViewPose => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 19_500, h: 10 },
        look: [0, 0],
      }),
    );
    const app = fakeApp(spec, readLiveView);

    const dispose = applyTracked(app);
    await vi.advanceTimersByTimeAsync(250);
    expect(contexts).toHaveLength(0);
    expect(readLiveView).not.toHaveBeenCalled();
    expect(docEvents.some((ev) => ev.type === 'arcward:audio-soundscape-cue')).toBe(false);

    // Turning Audio Captions on wakes soundscape-boot pre-gesture while keeping AudioContext closed.
    doc.dispatchEvent(
      new CustomEvent(AUDIO_CAPTIONS_CHANGE_EVENT, { detail: { enabled: true } }) as CustomEvent,
    );
    await vi.advanceTimersByTimeAsync(250);
    expect(contexts).toHaveLength(0);
    expect(readLiveView).toHaveBeenCalled();
    expect(docEvents.some((ev) => ev.type === 'arcward:audio-soundscape-cue')).toBe(true);
    dispose?.();

    // Early stop before gesture or captions enable tears down cleanly and stays dormant.
    readLiveView.mockClear();
    const disposeEarly = applyTracked(app);
    disposeEarly?.();
    doc.dispatchEvent(
      new CustomEvent(AUDIO_CAPTIONS_CHANGE_EVENT, { detail: { enabled: true } }) as CustomEvent,
    );
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(250);
    expect(contexts).toHaveLength(0);
    expect(readLiveView).not.toHaveBeenCalled();
  });
});
