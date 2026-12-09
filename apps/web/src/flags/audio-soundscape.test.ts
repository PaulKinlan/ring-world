import {
  computeCraftAirspeedFactor,
  computeHighAltitudeFactor,
  computeRimWallPan,
  computeRimWallProximity,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import { buildRing } from '../world.ts';
import flag, { computeSoundscapeSnapshotParams } from './audio-soundscape.ts';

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

function fakeEnv() {
  const winListeners = new Map<string, Set<() => void>>();
  const docEvents: CustomEvent[] = [];
  const win = {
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
    dispatchEvent(ev: CustomEvent) {
      docEvents.push(ev);
      return true;
    },
  };
  const contexts: { resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  class FakeAudioContext {
    sampleRate = 48_000;
    currentTime = 0;
    destination = {};
    createGain = () => ({
      gain: { value: 0.6, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    });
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
  return { win, docEvents, contexts, nodes };
}

function fakeApp(spec: RingSpec, getView: () => LiveViewPose | null): App {
  return {
    spec,
    sim: { on: () => () => {} },
    readLiveView: getView,
  } as unknown as App;
}

describe('audio-soundscape flag math and lifecycle', () => {
  afterEach(() => {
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
    await Promise.all([import('@arcward/audio'), import('@arcward/light'), import('@arcward/ui')]);
    vi.useFakeTimers();
    const { win, docEvents, contexts } = fakeEnv();
    const spec = fakeSpec({ widthM: 40_000 });
    const app = fakeApp(spec, () => ({
      tick: 1,
      pos: { ts0: 0, s: 0, u: 19_500, h: 10 },
      look: [0, 0],
    }));

    const dispose = flag.apply?.(app);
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
    await Promise.all([import('@arcward/audio'), import('@arcward/light'), import('@arcward/ui')]);
    vi.useFakeTimers();
    const { docEvents } = fakeEnv();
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

    const dispose = flag.apply?.(app);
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
    await Promise.all([import('@arcward/audio'), import('@arcward/light'), import('@arcward/ui')]);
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

    const dispose = flag.apply?.(app);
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

    const dispose = flag.apply?.(app);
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
});
