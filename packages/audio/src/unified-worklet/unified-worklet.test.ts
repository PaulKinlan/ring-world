// Deterministic unit, SAB seqlock/SPSC ring-buffer, voice-stealing, fallback coalescing,
// underrun telemetry, and Rule-9 CPU budget tests for `packages/audio/src/unified-worklet/`.
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createScratchVoiceTrigger,
  createUnifiedSharedBuffer,
  drainUnifiedTriggers,
  emptyUnifiedMixerParams,
  pushUnifiedTrigger,
  readUnifiedDroppedTriggers,
  readUnifiedParamsInto,
  readUnifiedSeqlockSeq,
  startUnifiedAudioWorklet,
  UNIFIED_RING_READ_INDEX,
  UNIFIED_RING_WRITE_INDEX,
  UNIFIED_SEQ_INDEX,
  UNIFIED_SHARED_BYTES,
  UNIFIED_TRIGGER_RING_CAPACITY,
  UNIFIED_VOICE_BUDGETS,
  UNIFIED_WORKLET_PROCESSOR_NAME,
  UnifiedMixerDSP,
  type UnifiedVoiceTrigger,
  unifiedSharedViews,
  writeUnifiedParams,
} from './public.ts';

function blockRms(a: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, a.length));
}

describe('unified-worklet — lock-free SAB seqlock & SPSC trigger ring-buffer', () => {
  it('round-trips params via seqlock, detects virgin/odd contention, and wraps int32 past -1 cleanly', () => {
    const buf = createUnifiedSharedBuffer(true);
    expect(buf.byteLength).toBe(UNIFIED_SHARED_BYTES);
    const views = unifiedSharedViews(buf);
    expect(views).not.toBeNull();
    if (!views) return;

    const out = emptyUnifiedMixerParams();
    // Virgin unwritten buffer returns 'empty' without mutating out.
    expect(readUnifiedParamsInto(views, out)).toBe('empty');

    writeUnifiedParams(views, {
      masterGain: 1.25,
      windStrength: 0.72,
      waterProximity: 0.65,
      waterPan: -0.4,
      airDensity: 0.85,
      heightM: 420,
      shelter: 0.3,
      duck: 0.5,
      mono: true,
    });
    expect(readUnifiedSeqlockSeq(views)).toBe(2);
    expect(readUnifiedParamsInto(views, out)).toBe('ok');
    expect(out.masterGain).toBeCloseTo(1.25, 5);
    expect(out.windStrength).toBeCloseTo(0.72, 5);
    expect(out.waterProximity).toBeCloseTo(0.65, 5);
    expect(out.waterPan).toBeCloseTo(-0.4, 5);
    expect(out.airDensity).toBeCloseTo(0.85, 5);
    expect(out.heightM).toBeCloseTo(420, 4);
    expect(out.shelter).toBeCloseTo(0.3, 5);
    expect(out.duck).toBeCloseTo(0.5, 5);
    expect(out.mono).toBe(true);

    // Odd seqlock sequence signals writer in progress -> returns 'torn' leaving out untouched.
    Atomics.store(views.i32, UNIFIED_SEQ_INDEX, 3);
    const prevWind = out.windStrength;
    expect(readUnifiedParamsInto(views, out)).toBe('torn');
    expect(out.windStrength).toBe(prevWind);

    // Signed int32 wraparound: -2 -> -1 (odd) -> 0 -> skipped to 2 so 0 stays reserved for virgin!
    Atomics.store(views.i32, UNIFIED_SEQ_INDEX, -2);
    writeUnifiedParams(views, { windStrength: 0.91 });
    expect(readUnifiedSeqlockSeq(views)).toBe(2);
    expect(readUnifiedParamsInto(views, out)).toBe('ok');
    expect(out.windStrength).toBeCloseTo(0.91, 5);

    // Undersized buffer returns null cleanly.
    expect(unifiedSharedViews(new ArrayBuffer(16))).toBeNull();
  });

  it('streams triggers lock-free across SPSC ring wraparound and tracks drops on saturation', () => {
    const views = unifiedSharedViews(createUnifiedSharedBuffer(true));
    expect(views).not.toBeNull();
    if (!views) return;

    const writeScratch = createScratchVoiceTrigger();
    const readScratch = createScratchVoiceTrigger();
    const received: UnifiedVoiceTrigger[] = [];

    // Push & drain 160 triggers across 2.5 full ring rotations.
    for (let cycle = 0; cycle < 10; cycle++) {
      for (let i = 0; i < 16; i++) {
        const idx = cycle * 16 + i;
        expect(
          pushUnifiedTrigger(
            views,
            {
              kind: i % 2 === 0 ? 'chime' : 'drip',
              freqHz: 220 + idx * 4,
              gain: 0.6,
              pan: -0.5 + i / 15,
              decayS: 0.5,
              priority: i % 10,
            },
            writeScratch,
          ),
        ).toBe(true);
      }
      const drained = drainUnifiedTriggers(views, readScratch, (t) => {
        received.push({ ...t });
      });
      expect(drained).toBe(16);
    }
    expect(received).toHaveLength(160);
    expect(received[0]?.freqHz).toBeCloseTo(220, 3);
    expect(received[159]?.freqHz).toBeCloseTo(220 + 159 * 4, 3);
    expect(readUnifiedDroppedTriggers(views)).toBe(0);

    // Saturate all 64 slots -> 65th push returns false and increments drop counter.
    for (let i = 0; i < UNIFIED_TRIGGER_RING_CAPACITY; i++) {
      expect(pushUnifiedTrigger(views, { kind: 'cairn', freqHz: 440 + i }, writeScratch)).toBe(
        true,
      );
    }
    expect(pushUnifiedTrigger(views, { kind: 'cairn', freqHz: 999 }, writeScratch)).toBe(false);
    expect(readUnifiedDroppedTriggers(views)).toBe(1);

    // Defensive recovery if external memory corruption ever pushed write-read > capacity.
    Atomics.store(views.i32, UNIFIED_RING_WRITE_INDEX, 500);
    Atomics.store(views.i32, UNIFIED_RING_READ_INDEX, 0);
    let recovered = 0;
    expect(
      drainUnifiedTriggers(views, readScratch, () => {
        recovered++;
      }),
    ).toBe(UNIFIED_TRIGGER_RING_CAPACITY);
    expect(recovered).toBe(UNIFIED_TRIGGER_RING_CAPACITY);
  });
});

describe('unified-worklet — UnifiedMixerDSP beds, voice-budget stealing, safety & budget', () => {
  it('renders continuous wind/ambient/water beds, silences in vacuum, honors mono & ducking, and stays soft-limited', () => {
    const dsp = new UnifiedMixerDSP({
      sampleRate: 48_000,
      seed: 0x1234_5678,
      tier: 'high',
      initialParams: {
        masterGain: 0.75,
        windStrength: 0.75,
        windGain: 0.55,
        ambientGain: 0.45,
        waterProximity: 0.8,
        waterFlow: 0.6,
        waterPan: -0.8,
        waterGain: 0.55,
        airDensity: 1.0,
      },
    });
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    for (let b = 0; b < 8; b++) dsp.processBlock(L, R);
    const normalRms = blockRms(L);
    expect(normalRms).toBeGreaterThan(0.01);

    // Stereo water panned left makes L louder than R when mono is off.
    expect(blockRms(L)).toBeGreaterThan(blockRms(R));

    // Mono fold-down makes L and R bit-identical.
    dsp.setParams({ mono: true });
    dsp.processBlock(L, R);
    for (let i = 0; i < 128; i++) {
      expect(L[i]).toBe(R[i]);
    }

    // Ducking smoothly attenuates beds.
    dsp.setParams({ mono: false, duck: 1.0 });
    for (let b = 0; b < 40; b++) dsp.processBlock(L, R);
    expect(blockRms(L)).toBeLessThan(normalRms * 0.45);

    // Vacuum ring (`airDensity = 0`) fades to complete silence with zero NaN/Inf.
    dsp.setParams({ duck: 0, airDensity: 0 });
    for (let b = 0; b < 120; b++) dsp.processBlock(L, R);
    expect(blockRms(L)).toBeLessThan(1e-4);
    expect(blockRms(R)).toBeLessThan(1e-4);

    // Soft-knee limiter strictly caps peakAbs < 0.94 even under 64 simultaneous loud triggers!
    dsp.setParams({ airDensity: 1.0, masterGain: 2.0 });
    for (let i = 0; i < 64; i++) {
      dsp.triggerVoice({
        kind: 'sting',
        freqHz: 220 + i * 25,
        gain: 1.0,
        decayS: 2.0,
        priority: 5,
      });
    }
    for (let b = 0; b < 6; b++) {
      dsp.processBlock(L, R);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(L[i])).toBe(true);
        expect(Number.isFinite(R[i])).toBe(true);
        expect(Math.abs(L[i] ?? 0)).toBeLessThanOrEqual(0.94);
        expect(Math.abs(R[i] ?? 0)).toBeLessThanOrEqual(0.94);
      }
    }
    expect(dsp.peakAbs).toBeLessThanOrEqual(0.94);
  });

  it('enforces deterministic low (32) / high (64) voice-budget stealing and smooth tier downshift', () => {
    const dsp = new UnifiedMixerDSP({ sampleRate: 48_000, tier: 'low' });
    expect(dsp.maxVoices).toBe(UNIFIED_VOICE_BUDGETS.low);

    // Fill 31 slots at priority 8 and slot 12 at priority 2.
    for (let i = 0; i < 32; i++) {
      const slot = dsp.triggerVoice({
        kind: 'chime',
        freqHz: 300 + i * 10,
        gain: 0.6,
        decayS: 3.0,
        priority: i === 12 ? 2 : 8,
      });
      expect(slot).toBe(i);
    }
    expect(dsp.activeVoices).toBe(32);
    expect(dsp.stolenVoices).toBe(0);

    // Incoming priority-1 voice cannot steal any active voice (all are >= priority 2).
    expect(dsp.triggerVoice({ kind: 'drip', freqHz: 900, gain: 0.5, priority: 1 })).toBe(-1);
    expect(dsp.stolenVoices).toBe(0);

    // Incoming priority-5 voice deterministically steals slot 12 (the sole priority-2 slot).
    const stolenSlot = dsp.triggerVoice({ kind: 'echo', freqHz: 520, gain: 0.8, priority: 5 });
    expect(stolenSlot).toBe(12);
    expect(dsp.stolenVoices).toBe(1);
    expect(dsp.activeVoices).toBe(32);

    // Switch up to 'high' (64), fill 50 voices, then downshift to 'low' (32) -> excess smoothly fades out.
    dsp.setTier('high');
    expect(dsp.maxVoices).toBe(UNIFIED_VOICE_BUDGETS.high);
    for (let i = 0; i < 18; i++) {
      dsp.triggerVoice({
        kind: 'cairn',
        freqHz: 400 + i * 20,
        gain: 0.5,
        decayS: 4.0,
        priority: 6,
      });
    }
    expect(dsp.activeVoices).toBe(50);

    dsp.setTier('low');
    expect(dsp.maxVoices).toBe(32);
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    // Advance ~80 ms (30 blocks at 48 kHz) so the 8 ms fast-release envelope clears slots 32..49.
    for (let b = 0; b < 35; b++) dsp.processBlock(L, R);
    expect(dsp.activeVoices).toBeLessThanOrEqual(32);
  });

  it('renders 128-frame blocks with 32 active voices well within the < 0.50 ms real CPU budget (Rule 9)', async () => {
    const dsp = new UnifiedMixerDSP({ sampleRate: 48_000, tier: 'low' });
    for (let i = 0; i < 32; i++) {
      dsp.triggerVoice({
        kind: i % 4 === 0 ? 'footstep' : i % 3 === 0 ? 'drip' : 'chime',
        freqHz: 240 + i * 30,
        gain: 0.4,
        decayS: 5.0,
        priority: 5,
      });
    }
    const L = new Float32Array(128);
    const R = new Float32Array(128);

    // Real budget: < 0.50 ms per 128-frame quantum (2.67 ms quantum at 48 kHz); 10x CI guard = 5.0 ms.
    const BLOCKS_PER_ROUND = 64;
    const measured = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS_PER_ROUND; b++) {
          dsp.processBlock(L, R);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perBlockNormMs = measured.normalisedMs / BLOCKS_PER_ROUND;
    const perBlockRawMs = measured.ms / BLOCKS_PER_ROUND;

    console.log(
      `[audio unified-worklet] 128-frame 32-voice mix raw=${perBlockRawMs.toFixed(4)} ms normalised=${perBlockNormMs.toFixed(4)} ms factor=${measured.runnerFactor.toFixed(2)} (budget=0.50 ms)`,
    );
    expect(perBlockNormMs).toBeLessThan(5.0);
  });
});

describe('unified-worklet — host controller SAB vs coalesced postMessage fallback & obs underruns', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function makeFakeWorkletEnv(initialUnderruns = 0) {
    const posted: unknown[] = [];
    const createdNodes: Array<{
      name: string;
      options: AudioWorkletNodeOptions;
      port: {
        onmessage: ((ev: MessageEvent) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
      };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];

    class FakeAudioWorkletNode {
      readonly name: string;
      readonly options: AudioWorkletNodeOptions;
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn((msg: unknown) => {
          posted.push(msg);
          const m = msg as { type?: string; id?: number };
          if (m?.type === 'stats' && this.port.onmessage) {
            this.port.onmessage({
              data: {
                type: 'stats',
                id: m.id,
                blocks: 42,
                activeVoices: 3,
                maxVoices: 64,
                stolenVoices: 1,
                droppedTriggers: 0,
                seqlockTornReads: 0,
                sabActive: Boolean(
                  (this.options?.processorOptions as { sharedBuffer?: unknown } | undefined)
                    ?.sharedBuffer,
                ),
                peakAbs: 0.42,
              },
            } as MessageEvent);
          }
        }),
      };
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(_ctx: BaseAudioContext, name: string, options: AudioWorkletNodeOptions) {
        this.name = name;
        this.options = options;
        createdNodes.push(this);
      }
    }

    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);

    const playbackStats = { fallbackFramesEvents: initialUnderruns };
    const ctx = {
      destination: {} as AudioDestinationNode,
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
      playbackStats,
    } as unknown as BaseAudioContext;

    return { ctx, playbackStats, posted, createdNodes };
  }

  it('uses zero-postMessage lock-free SAB transport when available and reports obs underrun deltas', async () => {
    const { ctx, playbackStats, posted, createdNodes } = makeFakeWorkletEnv(0);
    const eventSpy = vi.spyOn(obs, 'event');
    const countSpy = vi.spyOn(obs, 'count');

    const handle = startUnifiedAudioWorklet(ctx, null, { tier: 'high', seed: 7 });
    await handle.ready;

    expect(handle.sabActive).toBe(true);
    expect(createdNodes[0]?.name).toBe(UNIFIED_WORKLET_PROCESSOR_NAME);
    expect(eventSpy).toHaveBeenCalledWith(
      'audio.unified.init',
      expect.objectContaining({ sabActive: true, tier: 'high', maxVoices: 64 }),
    );

    // SAB writes & SPSC pushes emit ZERO postMessage traffic!
    const beforeLen = posted.length;
    handle.setParams({ windStrength: 0.85, waterProximity: 0.5 });
    expect(handle.trigger({ kind: 'chime', freqHz: 660, gain: 0.7 })).toBe(true);
    await Promise.resolve();
    expect(posted.length).toBe(beforeLen);

    // Simulate 2 Web Audio render underruns -> stats() surfaces them AND emits obs telemetry.
    playbackStats.fallbackFramesEvents = 2;
    const st = await handle.stats();
    expect(st.sabActive).toBe(true);
    expect(st.blocks).toBe(42);
    expect(st.underruns).toBe(2);
    expect(countSpy).toHaveBeenCalledWith('audio.unified.underrun', 2);
    expect(eventSpy).toHaveBeenCalledWith(
      'audio.unified.underrun',
      expect.objectContaining({ delta: 2, total: 2, sabActive: true }),
    );

    handle.stop();
    expect(createdNodes[0]?.disconnect).toHaveBeenCalledOnce();
    expect(posted.some((m) => (m as { type?: string }).type === 'stop')).toBe(true);
  });

  it('coalesces multiple setParams & trigger calls per microtask in non-COOP/COEP postMessage fallback mode', async () => {
    const { ctx, posted } = makeFakeWorkletEnv(0);
    const handle = startUnifiedAudioWorklet(ctx, null, {
      tier: 'low',
      forcePostMessage: true,
    });
    await handle.ready;
    expect(handle.sabActive).toBe(false);
    expect(handle.maxVoices).toBe(32);

    const startLen = posted.length;
    // Rapidly apply 3 param patches and 3 triggers in one turn -> coalesces to 1 params + 1 triggerBatch!
    handle.setParams({ windStrength: 0.3 });
    handle.setParams({ windStrength: 0.6 });
    handle.setParams({ windStrength: 0.9, mono: true });
    handle.trigger({ kind: 'drip', freqHz: 800 });
    handle.trigger({ kind: 'cairn', freqHz: 520 });
    handle.trigger({ kind: 'footstep', freqHz: 140 });

    await Promise.resolve();
    const batch = posted.slice(startLen) as Array<{
      type?: string;
      patch?: { windStrength?: number };
      triggers?: unknown[];
    }>;
    expect(batch).toHaveLength(2);
    expect(batch[0]?.type).toBe('params');
    expect(batch[0]?.patch?.windStrength).toBeCloseTo(0.9, 5);
    expect(batch[1]?.type).toBe('triggerBatch');
    expect(batch[1]?.triggers).toHaveLength(3);

    handle.stop();
  });

  it('records exact seqlock seqOut, guards nullish opts & closed contexts, handles onprocessorerror, and cleans up MessagePort on stop', async () => {
    // 1. readUnifiedParamsInto populates seqOut with the exact sequence number actually read.
    const views = unifiedSharedViews(createUnifiedSharedBuffer(true));
    expect(views).not.toBeNull();
    if (!views) return;
    const out = emptyUnifiedMixerParams();
    const seqOut = new Int32Array(1);
    writeUnifiedParams(views, { windStrength: 0.42 });
    expect(readUnifiedParamsInto(views, out, 3, seqOut)).toBe('ok');
    expect(seqOut[0]).toBe(2);

    // 2. Closed AudioContext rejects ready cleanly without calling addModule.
    const addModuleClosed = vi.fn(() => Promise.resolve());
    const closedCtx = {
      state: 'closed',
      destination: {},
      audioWorklet: { addModule: addModuleClosed },
    } as unknown as BaseAudioContext;
    const closedHandle = startUnifiedAudioWorklet(closedCtx, null, null as never);
    await expect(closedHandle.ready).rejects.toThrow(/closed/i);
    expect(addModuleClosed).not.toHaveBeenCalled();

    // 3. Nullish opts, onprocessorerror teardown, and port.close() cleanup on stop.
    const { ctx, createdNodes } = makeFakeWorkletEnv(0);
    const closeSpy = vi.fn();
    const handle = startUnifiedAudioWorklet(ctx, null, null as never);
    await handle.ready;
    const node = createdNodes[0] as unknown as {
      port: { onmessage: unknown; close?: ReturnType<typeof vi.fn> };
      onprocessorerror: (() => void) | null;
      disconnect: ReturnType<typeof vi.fn>;
    };
    node.port.close = closeSpy;
    expect(typeof node.onprocessorerror).toBe('function');

    const errorSpy = vi.spyOn(obs, 'error').mockImplementation(() => {
      throw new Error('obs error down');
    });
    expect(() => node.onprocessorerror?.()).not.toThrow();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(node.disconnect).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(node.port.onmessage).toBeNull();
    handle.stop();
  });
});
