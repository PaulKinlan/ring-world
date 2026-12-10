// Unit tests, Rule-9 measureBudget compliance, vacuum cutoff, mono collapse,
// tunnel echo, and dormant lifecycle tests for `packages/audio/src/transit` (#1598).
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_TRANSIT_FLAG,
  BUDGET_TRANSIT_AUDIO_BLOCK_MS,
  emptyTransitAudioParams,
  formatTransitCue,
  mergeTransitAudioParams,
  sanitizeTransitAudioParams,
  startTransitAudio,
  TRANSIT_AUDIO_CUE_EVENT,
  TRANSIT_VACUUM_AIR_DENSITY,
  type TransitAudioCueEvent,
  TransitVoice,
  transitParamsFromSnapshot,
} from './index.ts';

const SR = 48_000;
const BLOCK = 128;

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / buf.length);
}

function maxAbs(buf: Float32Array): number {
  let m = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i] ?? 0);
    if (a > m) m = a;
  }
  return m;
}

describe('audio-transit (#1598)', () => {
  it('sanitizes, maps transit snapshots, and formats directional WCAG captions', () => {
    expect(AUDIO_TRANSIT_FLAG).toBe('transit');
    expect(TRANSIT_AUDIO_CUE_EVENT).toBe('arcward:audio-transit-cue');

    const p = sanitizeTransitAudioParams({
      active: true,
      riding: true,
      speedNormalized: 2,
      viaductExposure: -0.5,
      tunnelMix: Number.NaN,
      rimExpress: 0.8,
      directionPan: -4,
      airDensity: Number.POSITIVE_INFINITY,
      mono: true,
    });
    expect(p.speedNormalized).toBe(1);
    expect(p.viaductExposure).toBe(0);
    expect(p.tunnelMix).toBe(0);
    expect(p.rimExpress).toBe(0.8);
    expect(p.directionPan).toBe(-1);
    expect(p.airDensity).toBe(1);
    expect(p.mono).toBe(true);

    mergeTransitAudioParams(p, { tunnelMix: 0.6, directionPan: 0.4 });
    expect(p.tunnelMix).toBe(0.6);
    expect(p.directionPan).toBe(0.4);

    const undercroftRide = transitParamsFromSnapshot({
      enabled: true,
      airDensity: 0.9,
      ride: {
        phase: 'riding',
        direction: 'anti-spinward',
        isRimExpress: false,
        visualSpeedMps: 12_000,
        altitudeM: -14,
      },
    });
    expect(undercroftRide.active).toBe(true);
    expect(undercroftRide.riding).toBe(true);
    expect(undercroftRide.directionPan).toBe(-0.35);
    expect(undercroftRide.tunnelMix).toBeGreaterThan(0.5);
    expect(undercroftRide.speedNormalized).toBeGreaterThan(0.7);

    const viaductRimRide = transitParamsFromSnapshot({
      enabled: true,
      ride: {
        phase: 'riding',
        direction: 'spinward',
        isRimExpress: true,
        physicalSpeedMps: 20_000,
        altitudeM: 50,
      },
    });
    expect(viaductRimRide.directionPan).toBe(0.35);
    expect(viaductRimRide.viaductExposure).toBeGreaterThan(0.5);
    expect(viaductRimRide.rimExpress).toBeGreaterThan(0.5);

    const leftCue = formatTransitCue('departure-chime', -0.8, 0.9, 'undercroft-vault');
    expect(leftCue.direction).toBe('left');
    expect(leftCue.caption).toContain('Undercroft Vault');
    expect(leftCue.caption).toContain('(left)');

    const rightCue = formatTransitCue('arrival-chime', 0.75, 0.8, 'rim-wall-terminal');
    expect(rightCue.direction).toBe('right');
    expect(rightCue.caption).toContain('Rim-Wall Terminal');
    expect(rightCue.caption).toContain('(right)');
  });

  it('synthesizes maglev traction hum, viaduct wind, tunnel echo tail, stereo pan, and mono collapse', () => {
    const activeParams = sanitizeTransitAudioParams({
      active: true,
      riding: true,
      speedNormalized: 0.85,
      viaductExposure: 0.7,
      tunnelMix: 0.1,
      rimExpress: 0.6,
      directionPan: 0.5,
      airDensity: 1,
      mono: false,
    });
    const voice = new TransitVoice(SR, 42, activeParams);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);

    for (let b = 0; b < 32; b++) voice.render(left, right, BLOCK, activeParams);
    expect(rms(right)).toBeGreaterThan(rms(left));
    expect(rms(left)).toBeGreaterThan(0.005);

    // Mono collapse sets L === R identically.
    const monoParams = { ...activeParams, mono: true };
    voice.render(left, right, BLOCK, monoParams);
    for (let i = 0; i < BLOCK; i++) {
      expect(left[i]).toBe(right[i]);
    }

    // Tunnel echo produces a reverberant tail after a trigger even once riding pauses.
    const dryBase = { ...emptyTransitAudioParams(), active: true, tunnelMix: 0, airDensity: 1 };
    const wetBase = { ...emptyTransitAudioParams(), active: true, tunnelMix: 0.95, airDensity: 1 };
    const dryVoice = new TransitVoice(SR, 99, dryBase);
    const wetVoice = new TransitVoice(SR, 99, wetBase);
    dryVoice.trigger('departure-chime', 0, 1);
    wetVoice.trigger('departure-chime', 0, 1);
    const dL = new Float32Array(BLOCK);
    const dR = new Float32Array(BLOCK);
    const wL = new Float32Array(BLOCK);
    const wR = new Float32Array(BLOCK);
    // Run ~1.25s so chimes decay and only tunnel echo remains.
    for (let b = 0; b < 460; b++) {
      dryVoice.render(dL, dR, BLOCK, dryBase);
      wetVoice.render(wL, wR, BLOCK, wetBase);
    }
    expect(rms(wL) + rms(wR)).toBeGreaterThan(rms(dL) + rms(dR));
  });

  it('enforces exact 0 silence in vacuum and drains stale triggers without replay', () => {
    const vacuumParams = sanitizeTransitAudioParams({
      active: true,
      riding: true,
      speedNormalized: 1,
      airDensity: TRANSIT_VACUUM_AIR_DENSITY,
    });
    const voice = new TransitVoice(SR, 7, vacuumParams);
    voice.trigger('arrival-chime', 0, 1);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    voice.render(left, right, BLOCK, vacuumParams);
    expect(maxAbs(left)).toBe(0);
    expect(maxAbs(right)).toBe(0);
    expect(voice.activeTriggers).toBe(0);

    // Triggering in idle vacuum and returning to idle air produces zero stale replay.
    const idleVac = sanitizeTransitAudioParams({
      active: true,
      riding: false,
      airDensity: TRANSIT_VACUUM_AIR_DENSITY,
    });
    const idleVoice = new TransitVoice(SR, 8, idleVac);
    idleVoice.trigger('departure-chime', 0, 1);
    idleVoice.render(left, right, BLOCK, idleVac);
    expect(idleVoice.activeTriggers).toBe(0);

    const airIdle = sanitizeTransitAudioParams({
      active: true,
      riding: false,
      airDensity: 1,
    });
    idleVoice.render(left, right, BLOCK, airIdle);
    expect(maxAbs(left)).toBe(0);
    expect(maxAbs(right)).toBe(0);
  });

  it('meets <= 0.25 ms 128-frame CPU budget via measureBudget (Rule-9 10x ceiling)', async () => {
    const params = sanitizeTransitAudioParams({
      active: true,
      riding: true,
      speedNormalized: 0.9,
      viaductExposure: 0.6,
      tunnelMix: 0.5,
      rimExpress: 0.75,
      airDensity: 1,
    });
    const voice = new TransitVoice(SR, 123, params);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const QUANTA = 200;

    const m = await measureBudget(
      () => {
        for (let i = 0; i < QUANTA; i++) {
          if (i % 60 === 0) voice.trigger('departure-chime', 0.1, 0.9, 'surface-halt');
          voice.render(left, right, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const blockNormMs = m.normalisedMs / QUANTA;
    const blockRawMs = m.ms / QUANTA;
    // eslint-disable-next-line no-console
    console.log(
      `[audio-transit] 128-frame stereo render raw=${blockRawMs.toFixed(4)} ms norm=${blockNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (real budget <= ${BUDGET_TRANSIT_AUDIO_BLOCK_MS} ms)`,
    );
    // Real budget: <= 0.25 ms per 128-frame stereo quantum; CI Rule-9 10x limit: <= 2.5 ms.
    expect(blockNormMs).toBeLessThanOrEqual(BUDGET_TRANSIT_AUDIO_BLOCK_MS * 10);
  });

  it('starts dormant with 0 nodes when active=false, restores gain on setActive(false)->setActive(true), and emits cues cleanly', async () => {
    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    let nodesCreated = 0;
    g.AudioWorkletNode = class FakeWorkletNode {
      port = { onmessage: null as unknown, postMessage() {} };
      onprocessorerror = null;
      connect() {}
      disconnect() {}
      constructor() {
        nodesCreated++;
      }
    };
    let gainCreates = 0;
    const gainNode = {
      gain: {
        value: 0,
        setTargetAtTime(v: number) {
          gainNode.gain.value = v;
        },
      },
      connect() {},
      disconnect() {},
    };
    const fakeCtx = {
      sampleRate: SR,
      currentTime: 0,
      destination: {},
      audioWorklet: {
        async addModule() {},
      },
      createGain() {
        gainCreates++;
        return gainNode;
      },
    } as unknown as BaseAudioContext;

    try {
      const cues: TransitAudioCueEvent[] = [];
      const handle = startTransitAudio(fakeCtx, {
        active: false,
        volume: 0.72,
        onCue: (c) => cues.push(c),
      });

      expect(handle.active).toBe(false);
      expect(handle.output).toBeNull();
      expect(gainCreates).toBe(0);
      expect(nodesCreated).toBe(0);
      expect(await handle.stats()).toEqual({
        blocks: 0,
        activeTriggers: 0,
        totalTriggers: 0,
        underruns: null,
      });

      // Idle snapshot keeps handle dormant.
      handle.applySnapshot({ enabled: true, ride: { phase: 'idle' } });
      expect(handle.active).toBe(false);
      expect(gainCreates).toBe(0);
      expect(nodesCreated).toBe(0);

      // Triggering a cue lazily boots the worklet and preserves targetVolume.
      handle.triggerCue('departure-chime', 0.4, 0.9, 'surface-halt');
      await handle.ready;
      expect(handle.active).toBe(true);
      expect(gainCreates).toBe(1);
      expect(nodesCreated).toBe(1);
      expect(gainNode.gain.value).toBeCloseTo(0.72, 6);
      expect(cues).toHaveLength(1);
      expect(cues[0]?.kind).toBe('departure-chime');

      // Toggling inactive -> active restores volume rather than leaving muted at 0.
      handle.setActive(false);
      expect(handle.active).toBe(false);
      expect(gainNode.gain.value).toBe(0);

      handle.setActive(true);
      expect(handle.active).toBe(true);
      expect(gainNode.gain.value).toBeCloseTo(0.72, 6);

      handle.stop();
      expect(handle.active).toBe(false);
    } finally {
      g.AudioWorkletNode = origNode;
    }
  });

  it('guards prototype/unknown stationKind & kind against NaN poisoning, downmixes right===null, clamps non-finite/huge frames, and isolates port/callback throws (#2000)', async () => {
    const base = sanitizeTransitAudioParams({ active: true, riding: false, airDensity: 1 });
    const voice = new TransitVoice(SR, 314, base);
    const L = new Float32Array(BLOCK);
    const R = new Float32Array(BLOCK);

    // Unknown / prototype kind must be ignored without incrementing totalTriggers.
    voice.trigger('toString' as never, 0, 1);
    expect(voice.totalTriggers).toBe(0);

    // Unknown / prototype stationKind must fall back to pitchScale=1.0 (never NaN!).
    voice.trigger('departure-chime', 1, 1, 'toString' as never);
    expect(voice.totalTriggers).toBe(1);

    // right === null must still downmix hard-right panned chimes (pan=+1) into left instead of dropping to 0.
    voice.render(L, null, BLOCK, base);
    expect(rms(L)).toBeGreaterThan(0.01);
    for (let i = 0; i < BLOCK; i++) {
      expect(Number.isFinite(L[i])).toBe(true);
    }

    // Huge / non-finite frames values must clamp cleanly without int32 wrap bugs.
    L.fill(0);
    R.fill(0);
    voice.render(L, R, 0x8000_0000, base);
    expect(rms(L) + rms(R)).toBeGreaterThan(0);
    L.fill(0);
    voice.render(L, R, Number.NaN, base);
    expect(maxAbs(L)).toBe(0);

    // formatTransitCue guards unknown / prototype keys cleanly.
    const safeCue = formatTransitCue('toString' as never, 0, 0.5, 'constructor' as never);
    expect(safeCue.kind).toBe('station-beacon');
    expect(safeCue.stationKind).toBeUndefined();
    expect(safeCue.caption).not.toContain('undefined');

    // startTransitAudio: coalesces pre-boot params, preserves setActive(false) across addModule(), rejects stats on closed port, and isolates throwing onCue.
    const g = globalThis as unknown as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    const posted: unknown[] = [];
    let throwOnPost = false;
    g.AudioWorkletNode = class FakeWorkletNode {
      port = {
        onmessage: null as unknown,
        postMessage(msg: unknown) {
          if (throwOnPost) throw new Error('port closed');
          posted.push(msg);
        },
      };
      onprocessorerror = null;
      connect() {}
      disconnect() {}
    };
    let resolveAddModule!: () => void;
    const fakeCtx = {
      sampleRate: SR,
      currentTime: 0,
      destination: {},
      audioWorklet: {
        addModule: () =>
          new Promise<void>((r) => {
            resolveAddModule = r;
          }),
      },
      createGain: () => ({
        gain: { value: 0, setTargetAtTime() {} },
        connect() {},
        disconnect() {},
      }),
    } as unknown as BaseAudioContext;

    try {
      const handle = startTransitAudio(fakeCtx, {
        active: true,
        onCue() {
          throw new Error('caption crash');
        },
      });
      // Multiple pre-boot setParams coalesce to a single params message, and mid-boot setActive(false) overrides active=false.
      handle.setParams({ speedNormalized: 0.4 });
      handle.setParams({ speedNormalized: 0.9 });
      handle.setActive(false);
      resolveAddModule();
      await handle.ready;

      const paramMsgs = posted.filter(
        (m): m is { type: string; params?: { active?: boolean } } =>
          typeof m === 'object' && m !== null && (m as { type?: string }).type === 'params',
      );
      expect(paramMsgs).toHaveLength(1);
      expect(paramMsgs[0]?.params?.active).toBe(false);

      // Invalid cue kind is ignored; valid cue with throwing onCue does not throw.
      handle.triggerCue('bogus' as never);
      expect(() => handle.triggerCue('arrival-chime', 0.2, 0.8, 'surface-halt')).not.toThrow();

      // Closed port rejects stats() cleanly instead of hanging forever.
      throwOnPost = true;
      await expect(handle.stats()).rejects.toThrow(/port closed/);
      handle.stop();
    } finally {
      g.AudioWorkletNode = origNode;
    }
  });

  it('guards nullish opts, closed contexts, malformed port replies, click-free cancelAndHoldAtTime & negative currentTime, and throwing obs', async () => {
    const { obs } = await import('@arcward/obs');
    const g = globalThis as { AudioWorkletNode?: unknown };
    const origNode = g.AudioWorkletNode;
    let lastNode: {
      port: {
        onmessage: ((ev: unknown) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
    } | null = null;
    let nodesCreated = 0;
    g.AudioWorkletNode = class {
      port = {
        onmessage: null as ((ev: unknown) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodesCreated++;
        lastNode = this;
      }
    };

    try {
      const createGainClosed = vi.fn();
      const closedCtx = {
        state: 'closed',
        sampleRate: SR,
        currentTime: 0,
        destination: {},
        createGain: createGainClosed,
        audioWorklet: { addModule: vi.fn() },
      } as unknown as BaseAudioContext;
      const closedHandle = startTransitAudio(closedCtx, null);
      await closedHandle.ready;
      expect(createGainClosed).not.toHaveBeenCalled();
      expect(nodesCreated).toBe(0);
      expect(closedHandle.active).toBe(false);

      const cancelAndHoldAtTime = vi.fn();
      const setTargetAtTime = vi.fn();
      const ctx = {
        state: 'running',
        sampleRate: SR,
        currentTime: -4,
        destination: {},
        createGain: () => ({
          gain: { value: 0.55, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn(async () => {}) },
      } as unknown as BaseAudioContext;

      vi.spyOn(obs, 'event').mockImplementation(() => {
        throw new Error('obs event down');
      });
      vi.spyOn(obs, 'error').mockImplementation(() => {
        throw new Error('obs error down');
      });

      const handle = startTransitAudio(ctx, null);
      await handle.ready;
      expect(nodesCreated).toBe(1);
      handle.setVolume(0.7);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.7, 0, 0.04);

      expect(() => lastNode?.port.onmessage?.(null)).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: null })).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: { id: 'bad' } })).not.toThrow();
      expect(() => handle.stop()).not.toThrow();
    } finally {
      g.AudioWorkletNode = origNode;
      vi.restoreAllMocks();
    }
  });
});
