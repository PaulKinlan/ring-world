import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_BUS_CATEGORIES,
  acquireSharedAudioContext,
  createAcousticCueBus,
  createAudioDirector,
  DEFAULT_AUDIO_LIMITER_CONFIG,
  DEFAULT_CATEGORY_GAINS,
  DEFAULT_MASTER_VOLUME,
  getSharedAudioDirector,
  isAcousticCueKind,
  isAudioBusCategory,
  MAX_BUS_GAIN,
  MAX_CUE_CAPTION_CHARS,
  MIN_DUCK_GAIN_SCALE,
  resetSharedAudioDirector,
  resumeSharedAudioContext,
} from './public.ts';

interface MockAudioParam {
  value: number;
  targets: Array<{ value: number; startTime: number; tau: number }>;
  setTargetAtTime(value: number, startTime: number, tau: number): void;
  cancelScheduledValues(startTime: number): void;
}

function makeParam(initial: number): MockAudioParam {
  return {
    value: initial,
    targets: [],
    setTargetAtTime(value: number, startTime: number, tau: number) {
      this.value = value;
      this.targets.push({ value, startTime, tau });
    },
    cancelScheduledValues() {},
  };
}

interface MockGainNode {
  gain: MockAudioParam;
  channelCount: number;
  channelCountMode: ChannelCountMode;
  channelInterpretation: ChannelInterpretation;
  connectedTo: unknown[];
  disconnected: boolean;
  connect(dest: unknown): void;
  disconnect(): void;
}

interface MockCompressorNode {
  threshold: MockAudioParam;
  knee: MockAudioParam;
  ratio: MockAudioParam;
  attack: MockAudioParam;
  release: MockAudioParam;
  connectedTo: unknown[];
  disconnected: boolean;
  connect(dest: unknown): void;
  disconnect(): void;
}

function makeMockAudioContext(initialState: AudioContextState = 'running') {
  const gains: MockGainNode[] = [];
  const compressors: MockCompressorNode[] = [];
  const destination = { kind: 'destination' };
  let closed = initialState === 'closed';
  let state: AudioContextState = initialState;

  const ctx = {
    get state(): AudioContextState {
      return state;
    },
    currentTime: 1.5,
    destination,
    gains,
    compressors,
    createGain(): MockGainNode {
      const node: MockGainNode = {
        gain: makeParam(1),
        channelCount: 2,
        channelCountMode: 'max',
        channelInterpretation: 'speakers',
        connectedTo: [],
        disconnected: false,
        connect(dest: unknown) {
          this.connectedTo.push(dest);
        },
        disconnect() {
          this.disconnected = true;
        },
      };
      gains.push(node);
      return node;
    },
    createDynamicsCompressor(): MockCompressorNode {
      const node: MockCompressorNode = {
        threshold: makeParam(-24),
        knee: makeParam(30),
        ratio: makeParam(12),
        attack: makeParam(0.003),
        release: makeParam(0.25),
        connectedTo: [],
        disconnected: false,
        connect(dest: unknown) {
          this.connectedTo.push(dest);
        },
        disconnect() {
          this.disconnected = true;
        },
      };
      compressors.push(node);
      return node;
    },
    async resume() {
      if (!closed) state = 'running';
    },
    async close() {
      closed = true;
      state = 'closed';
    },
  };
  return ctx as unknown as BaseAudioContext & {
    gains: MockGainNode[];
    compressors: MockCompressorNode[];
    close(): Promise<void>;
  };
}

afterEach(() => {
  resetSharedAudioDirector(true);
  vi.useRealTimers();
});

describe('audio/bus — shared AudioContext singleton & AudioDirector graph', () => {
  it('reuses one shared AudioContext across callers, resumes suspended contexts, and recreates if closed', async () => {
    let created = 0;
    const factory = () => {
      created++;
      return makeMockAudioContext('suspended');
    };

    const ctx1 = acquireSharedAudioContext(factory);
    const ctx2 = acquireSharedAudioContext(factory);
    expect(ctx1).toBe(ctx2);
    expect(created).toBe(1);
    expect(ctx1?.state).toBe('suspended');

    expect(await resumeSharedAudioContext()).toBe(true);
    expect(ctx1?.state).toBe('running');

    await (ctx1 as unknown as { close(): Promise<void> }).close();
    const ctx3 = acquireSharedAudioContext(factory);
    expect(ctx3).not.toBe(ctx1);
    expect(created).toBe(2);
  });

  it('wires category -> duck -> mix -> mono fold-down -> limiter -> master -> destination and guards inputs', () => {
    const ctx = makeMockAudioContext('running');
    const dir = createAudioDirector({ context: ctx, masterVolume: 0.7, mono: false });

    expect(dir.context).toBe(ctx);
    expect(dir.limiter).not.toBeNull();
    expect(dir.masterOutput).not.toBeNull();
    expect(ctx.compressors.length).toBe(1);
    expect(ctx.compressors[0]?.threshold.value).toBe(DEFAULT_AUDIO_LIMITER_CONFIG.thresholdDb);
    expect(ctx.compressors[0]?.ratio.value).toBe(DEFAULT_AUDIO_LIMITER_CONFIG.ratio);

    // Every closed category has a live GainNode input.
    for (const cat of AUDIO_BUS_CATEGORIES) {
      expect(dir.categoryInput(cat)).not.toBeNull();
    }
    expect(isAudioBusCategory('ambience')).toBe(true);
    expect(isAudioBusCategory('__proto__')).toBe(false);
    expect(dir.categoryInput('__proto__' as never)).toBeNull();

    // Connect a synthetic source into 'soundscape'.
    const src = ctx.createGain();
    expect(dir.connect(src as unknown as AudioNode, 'soundscape')).toBe(true);
    expect((src as unknown as MockGainNode).connectedTo).toContain(dir.categoryInput('soundscape'));

    // Mono fold-down toggles monoBus (gains[1]) channelCount between 1/explicit and 2/max.
    const monoBus = ctx.gains[1];
    expect(monoBus?.channelCount).toBe(2);
    expect(monoBus?.channelCountMode).toBe('max');
    dir.setMono(true);
    expect(monoBus?.channelCount).toBe(1);
    expect(monoBus?.channelCountMode).toBe('explicit');
    expect(dir.getMixState().mono).toBe(true);

    // Master volume clamping & mute preservation.
    dir.setMasterVolume(5.0);
    expect(dir.getMixState().master).toBe(MAX_BUS_GAIN);
    dir.setMasterVolume(Number.NaN);
    expect(dir.getMixState().master).toBe(MAX_BUS_GAIN);
    dir.setMuted(true);
    expect(dir.getMixState().muted).toBe(true);
    expect((dir.masterOutput as unknown as MockGainNode).gain.value).toBe(0);
    dir.setMuted(false);
    expect((dir.masterOutput as unknown as MockGainNode).gain.value).toBe(MAX_BUS_GAIN);

    // Category gain clamping.
    dir.setCategoryGain('weather', -3);
    expect(dir.getMixState().categories.weather).toBe(0);
    dir.setCategoryGain('weather', 1.25);
    expect(dir.getMixState().categories.weather).toBe(1.25);

    // Dispose disconnects every node cleanly.
    dir.dispose();
    expect(dir.disposed).toBe(true);
    expect(dir.categoryInput('ambience')).toBeNull();
    expect(ctx.compressors[0]?.disconnected).toBe(true);
  });

  it('composes overlapping sidechain duckers via min() and auto-releases holdMs timers cleanly', () => {
    vi.useFakeTimers();
    const ctx = makeMockAudioContext('running');
    const dir = createAudioDirector({ context: ctx });

    expect(
      dir.duck({
        id: 'echo-stone',
        targets: ['ambience', 'soundscape'],
        gainScale: 0.35,
      }),
    ).toBe(true);
    expect(dir.getMixState().duckFactors.ambience).toBeCloseTo(0.35, 5);
    expect(dir.getMixState().duckFactors.soundscape).toBeCloseTo(0.35, 5);
    expect(dir.getMixState().duckFactors.craft).toBe(1);

    // Second stronger ducker with auto-release holdMs overlaps on 'ambience'.
    expect(
      dir.duck({
        id: 'discovery-sting',
        targets: ['ambience'],
        gainScale: 0.01, // clamped to MIN_DUCK_GAIN_SCALE (0.05)
        holdMs: 500,
      }),
    ).toBe(true);
    expect(dir.getMixState().duckFactors.ambience).toBeCloseTo(MIN_DUCK_GAIN_SCALE, 5);

    // After 500 ms, sting auto-releases back to echo-stone's 0.35!
    vi.advanceTimersByTime(500);
    expect(dir.getMixState().duckFactors.ambience).toBeCloseTo(0.35, 5);

    // Manual unduck restores unity 1.0.
    expect(dir.unduck('echo-stone')).toBe(true);
    expect(dir.getMixState().duckFactors.ambience).toBe(1);
    expect(dir.getMixState().duckFactors.soundscape).toBe(1);

    // Reject malformed duck requests cleanly.
    expect(dir.duck({ id: '', targets: ['ambience'], gainScale: 0.5 })).toBe(false);
    expect(dir.duck({ id: 'bad', targets: ['__proto__' as never], gainScale: 0.5 })).toBe(false);

    // Singleton helper reuses and resets cleanly.
    const s1 = getSharedAudioDirector({ context: ctx });
    const s2 = getSharedAudioDirector({ context: ctx });
    expect(s1).toBe(s2);
    resetSharedAudioDirector(false);
    expect(s1.disposed).toBe(true);
  });

  it('uses cancelAndHoldAtTime for click-free mid-ramp transitions, clamps out-of-spec limiter configs, isolates partial-init failures, and recreates closed shared directors', async () => {
    vi.useFakeTimers();
    const held: number[] = [];
    const ctx = makeMockAudioContext('running');
    const dir = createAudioDirector({
      context: ctx,
      limiter: {
        thresholdDb: 18, // out of [-100, 0] -> clamped to 0
        kneeDb: -12, // out of [0, 40] -> clamped to 0
        ratio: 0.2, // out of [1, 20] -> clamped to 1
        attackS: -0.5, // out of [0, 1] -> clamped to 0
        releaseS: 5, // out of [0, 1] -> clamped to 1
      },
    });
    expect(dir.limiter).not.toBeNull();
    expect(ctx.compressors[0]?.threshold.value).toBe(0);
    expect(ctx.compressors[0]?.knee.value).toBe(0);
    expect(ctx.compressors[0]?.ratio.value).toBe(1);
    expect(ctx.compressors[0]?.attack.value).toBe(0);
    expect(ctx.compressors[0]?.release.value).toBe(1);

    const masterParam = (dir.masterOutput as unknown as MockGainNode).gain as MockAudioParam & {
      cancelAndHoldAtTime?: (t: number) => void;
    };
    masterParam.cancelAndHoldAtTime = (t: number) => {
      held.push(t);
    };
    dir.setMasterVolume(0.5, 40);
    expect(held).toEqual([1.5]);

    // Fractional sub-ms holdMs clamps to >= 1 ms (never 0 ms immediate fire).
    expect(dir.duck({ id: 'micro', targets: ['ambience'], gainScale: 0.4, holdMs: 0.25 })).toBe(
      true,
    );
    expect(dir.getMixState().duckFactors.ambience).toBeCloseTo(0.4, 5);
    vi.advanceTimersByTime(1);
    expect(dir.getMixState().duckFactors.ambience).toBe(1);

    // Nullish constructor options never throw.
    const nullDir = createAudioDirector(null as unknown as undefined);
    expect(nullDir.disposed).toBe(false);
    nullDir.dispose();

    // Partial-init failure disconnects already-created nodes and falls back cleanly to headless mode.
    const partialNodes: MockGainNode[] = [];
    let calls = 0;
    const flakyCtx = {
      state: 'running' as AudioContextState,
      currentTime: 0,
      destination: {},
      createGain() {
        calls++;
        if (calls === 3) throw new Error('context closed mid-init');
        const node = makeMockAudioContext('running').createGain();
        partialNodes.push(node as unknown as MockGainNode);
        return node;
      },
    } as unknown as BaseAudioContext;
    const fallbackDir = createAudioDirector({ context: flakyCtx });
    expect(fallbackDir.masterOutput).toBeNull();
    expect(fallbackDir.categoryInput('ambience')).toBeNull();
    expect(partialNodes.length).toBe(2);
    expect(partialNodes.every((n) => n.disconnected)).toBe(true);
    fallbackDir.dispose();

    // Shared director recreates cleanly if its bound context closes externally.
    const sCtx1 = makeMockAudioContext('running');
    const sCtx2 = makeMockAudioContext('running');
    const shared1 = getSharedAudioDirector({ context: sCtx1 });
    await sCtx1.close();
    const shared2 = getSharedAudioDirector({ context: sCtx2 });
    expect(shared2).not.toBe(shared1);
    expect(shared1.disposed).toBe(true);
    expect(shared2.context).toBe(sCtx2);

    dir.dispose();
  });
});

describe('audio/bus — AcousticCueBus spatial hearing & WCAG caption stream', () => {
  it('validates kinds, sanitizes captions, normalizes bearings, expires TTLs, and isolates throwing listeners', () => {
    let clockMs = 10_000;
    const bus = createAcousticCueBus({ nowMs: () => clockMs, maxHistory: 12, defaultTtlMs: 3_000 });

    const seen: string[] = [];
    bus.subscribe(() => {
      throw new Error('faulty UI listener');
    });
    const unsub = bus.subscribe((cue) => {
      seen.push(`${cue.kind}:${cue.caption}`);
    });

    expect(isAcousticCueKind('waterfall')).toBe(true);
    expect(isAcousticCueKind('constructor')).toBe(false);
    expect(bus.emit({ kind: 'constructor' as never, caption: 'bad', intensity: 0.5 })).toBeNull();
    expect(bus.emit({ kind: 'wind', caption: '   \n\t  ', intensity: 0.5 })).toBeNull();
    expect(bus.emit({ kind: 'wind', caption: 'silent', intensity: 0 })).toBeNull();

    const longCaption = `  Waterfall\u0007\troaring ${'x'.repeat(200)}  `;
    const c1 = bus.emit({
      id: 'wf-main',
      kind: 'waterfall',
      caption: longCaption,
      intensity: 0.65,
      bearingDeg: -90, // -> 270
      distM: 124.46,
      pos: { ts0: 4, s: 12, u: -30, h: 15 },
      ttlMs: 2_000,
    });
    expect(c1).not.toBeNull();
    expect(c1?.bearingDeg).toBe(270);
    expect(c1?.distM).toBe(124.5);
    expect(c1?.caption.length).toBeLessThanOrEqual(MAX_CUE_CAPTION_CHARS);
    expect(c1?.caption.includes('\u0007')).toBe(false);

    const c2 = bus.emit({
      kind: 'thunder',
      caption: 'Distant thunder crack',
      intensity: 0.95,
      bearingDeg: 725, // -> 5
      distM: 3_400,
      ttlMs: 5_000,
    });
    expect(c2?.bearingDeg).toBe(5);
    expect(seen.length).toBe(2);

    // Active cues sort by descending intensity (thunder 0.95 before waterfall 0.65).
    const activeNow = bus.activeCues();
    expect(activeNow.map((c) => c.kind)).toEqual(['thunder', 'waterfall']);

    // Filter by kind and minIntensity.
    expect(bus.activeCues(clockMs, { kinds: ['waterfall'] }).length).toBe(1);
    expect(bus.activeCues(clockMs, { minIntensity: 0.8 }).map((c) => c.kind)).toEqual(['thunder']);

    // Advance past waterfall TTL (2 s) -> only thunder remains active.
    clockMs += 2_500;
    expect(bus.activeCues().map((c) => c.kind)).toEqual(['thunder']);

    // Unsubscribe stops further callbacks cleanly.
    unsub();
    bus.emit({ kind: 'chime', caption: 'Echo chime', intensity: 0.5 });
    expect(seen.length).toBe(2);
  });

  it('normalizes 359.96 deg bearings to 0 (never 360), strips C1 controls, rejects inherited RingPos, snapshots listeners, and guards nullish args', () => {
    const bus = createAcousticCueBus(null as unknown as undefined);
    const edgeCue = bus.emit({
      kind: 'wind',
      caption: 'High\u0085ridge\u009bwind',
      intensity: 0.6,
      bearingDeg: 359.96,
      distM: 0.01,
      pos: Object.create({ ts0: 1, s: 2, u: 3, h: 4 }) as {
        ts0: number;
        s: number;
        u: number;
        h: number;
      },
    });
    expect(edgeCue).not.toBeNull();
    expect(edgeCue?.bearingDeg).toBe(0);
    expect(Object.is(edgeCue?.bearingDeg, -0)).toBe(false);
    expect(edgeCue?.distM).toBe(0);
    expect(Object.is(edgeCue?.distM, -0)).toBe(false);
    expect(edgeCue?.caption).toBe('Highridgewind');
    expect(edgeCue?.pos).toBeNull();

    const negEdge = bus.emit({
      kind: 'wind',
      caption: 'North gust',
      intensity: 0.5,
      bearingDeg: -0.04,
    });
    expect(negEdge?.bearingDeg).toBe(0);

    // Reject array input and guard nullish query safely.
    expect(bus.emit([] as unknown as never)).toBeNull();
    expect(bus.activeCues(undefined, null as unknown as undefined).length).toBe(2);

    // Re-entrant subscribe inside a listener does not fire during the same emission pass.
    let lateCalls = 0;
    bus.subscribe(() => {
      bus.subscribe(() => {
        lateCalls++;
      });
    });
    bus.emit({ kind: 'chime', caption: 'Snapshot check', intensity: 0.7 });
    expect(lateCalls).toBe(0);
    bus.emit({ kind: 'chime', caption: 'Second pass', intensity: 0.7 });
    expect(lateCalls).toBe(1);
  });

  it('meets Rule-9 CPU budget for 1,000 cue emissions (< 1 ms real budget; 10x CI cap 10 ms)', async () => {
    let t = 0;
    const bus = createAcousticCueBus({ nowMs: () => ++t, maxHistory: 64 });
    const m = await measureBudget(() => {
      for (let i = 0; i < 1_000; i++) {
        bus.emit({
          kind: 'wind',
          caption: 'High ridge wind gust',
          intensity: 0.4,
          bearingDeg: i * 17,
          distM: 25,
        });
      }
    });
    console.log(
      `[audio-bus] 1000 AcousticCue emissions: ${m.normalisedMs.toFixed(3)} ms (factor ${m.runnerFactor.toFixed(2)}, real budget 1 ms)`,
    );
    expect(bus.recentCues().length).toBe(64);
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('rejects prototype-inherited AcousticCueInput fields and array options across bus and director', () => {
    const dir = createAudioDirector([] as unknown as undefined);
    expect(dir.duck([] as unknown as Parameters<typeof dir.duck>[0])).toBe(false);
    dir.dispose();

    const bus = createAcousticCueBus([] as unknown as undefined);
    const protoInput = Object.create({
      kind: 'waterfall',
      caption: 'Spoofed waterfall',
      intensity: 0.9,
      bearingDeg: 45,
      distM: 12,
    });
    expect(bus.emit(protoInput)).toBeNull();

    const partialProto = Object.assign(
      Object.create({ bearingDeg: 90, distM: 15, id: 'spoof-id' }),
      { kind: 'wind' as const, caption: 'Own wind', intensity: 0.5 },
    );
    const emitted = bus.emit(partialProto);
    expect(emitted).not.toBeNull();
    expect(emitted?.bearingDeg).toBeNull();
    expect(emitted?.distM).toBeNull();
    expect(emitted?.id).toBe('wind:1');
    expect(bus.activeCues(undefined, [] as unknown as undefined)).toHaveLength(1);
    bus.dispose();
  });

  it('keeps subtle default bus gains, master volume, and limiter ceiling (#5231)', () => {
    expect(DEFAULT_MASTER_VOLUME).toBeGreaterThan(0);
    expect(DEFAULT_MASTER_VOLUME).toBeLessThanOrEqual(0.7);
    expect(DEFAULT_AUDIO_LIMITER_CONFIG.thresholdDb).toBeLessThanOrEqual(-6);
    expect(DEFAULT_CATEGORY_GAINS.ambience).toBeLessThanOrEqual(0.45);
    expect(DEFAULT_CATEGORY_GAINS.soundscape).toBeLessThanOrEqual(0.45);
    expect(DEFAULT_CATEGORY_GAINS.weather).toBeLessThanOrEqual(0.5);
    expect(DEFAULT_CATEGORY_GAINS.fauna).toBeLessThanOrEqual(0.5);
    expect(DEFAULT_CATEGORY_GAINS.stings).toBeLessThanOrEqual(0.6);

    const ctx = makeMockAudioContext('running');
    const dir = createAudioDirector({ context: ctx });
    const state = dir.getMixState();
    expect(state.master).toBe(DEFAULT_MASTER_VOLUME);
    for (const cat of AUDIO_BUS_CATEGORIES) {
      expect(state.categories[cat]).toBe(DEFAULT_CATEGORY_GAINS[cat]);
    }
    dir.dispose();
  });
});
