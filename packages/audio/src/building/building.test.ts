// Deterministic acoustic contrast, lazy gate, vacuum silence & CPU budget tests (#1453).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startBuildingAudio } from './start.ts';
import {
  BUDGET_BUILDING_AUDIO_BLOCK_MS,
  BUILDING_PART_AUDIO_KINDS,
  type BuildingAudioCueEvent,
  emptyBuildingAudioParams,
  formatBuildingCue,
  isBuildingPartAudioKind,
} from './types.ts';
import { BuildingVoice } from './voice.ts';

const RATE = 48_000;
const BLOCK = 128;

function renderBlocks(
  voice: BuildingVoice,
  blocks: number,
  params = emptyBuildingAudioParams(),
): { left: Float32Array; right: Float32Array } {
  const total = blocks * BLOCK;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(BLOCK);
  const br = new Float32Array(BLOCK);
  for (let b = 0; b < blocks; b++) {
    voice.render(bl, br, BLOCK, params);
    left.set(bl, b * BLOCK);
    right.set(br, b * BLOCK);
  }
  return { left, right };
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / count);
}

function highFreqRatio(buf: Float32Array): number {
  let diffSum = 0;
  let totalSum = 0;
  for (let i = 1; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    const prev = buf[i - 1] ?? 0;
    const d = v - prev;
    diffSum += d * d;
    totalSum += v * v;
  }
  return totalSum > 1e-12 ? Math.sqrt(diffSum / totalSum) : 0;
}

describe('BuildingVoice modular placement & shelter wind muffling (#1453)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces spectrally distinct transients per structural part and silences in vacuum', () => {
    const base = emptyBuildingAudioParams();
    const timber = new BuildingVoice(RATE, 11, base);
    const alloy = new BuildingVoice(RATE, 11, base);
    timber.trigger('timber-beam', 'place', 0, 1);
    alloy.trigger('alloy-strut', 'place', 0, 1);

    const outTimber = renderBlocks(timber, 90, base);
    const outAlloy = renderBlocks(alloy, 90, base);
    expect(rms(outTimber.left)).toBeGreaterThan(0.05);
    expect(rms(outAlloy.left)).toBeGreaterThan(0.05);
    expect(highFreqRatio(outAlloy.left)).toBeGreaterThan(highFreqRatio(outTimber.left) * 2.0);

    // Mono collapses left & right identically.
    const monoParams = { ...base, mono: true };
    const monoVoice = new BuildingVoice(RATE, 11, monoParams);
    monoVoice.trigger('shelter-beacon', 'place', 0.85, 0.9);
    const outMono = renderBlocks(monoVoice, 60, monoParams);
    for (let i = 0; i < outMono.left.length; i++) {
      expect(outMono.left[i]).toBe(outMono.right[i]);
    }

    // Vacuum yields exact zero silence.
    const vacParams = { ...base, windStrength: 0.9, airDensity: 0 };
    const vacVoice = new BuildingVoice(RATE, 11, vacParams);
    vacVoice.trigger('stone-wall', 'place', 0, 1);
    const outVac = renderBlocks(vacVoice, 40, vacParams);
    expect(rms(outVac.left)).toBe(0);
    expect(rms(outVac.right)).toBe(0);
  });

  it('muffles exterior wind inside enclosed shelters and emits directional cues lazily', async () => {
    const windyOpen = { ...emptyBuildingAudioParams(), windStrength: 0.9, shelterEnclosure: 0 };
    const windyShelter = {
      ...emptyBuildingAudioParams(),
      windStrength: 0.9,
      shelterEnclosure: 1,
    };
    const vOpen = new BuildingVoice(RATE, 77, windyOpen);
    const vShelter = new BuildingVoice(RATE, 77, windyShelter);
    const outOpen = renderBlocks(vOpen, 120, windyOpen);
    const outShelter = renderBlocks(vShelter, 120, windyShelter);
    expect(rms(outOpen.left)).toBeGreaterThan(rms(outShelter.left) * 1.8);
    expect(highFreqRatio(outOpen.left)).toBeGreaterThan(highFreqRatio(outShelter.left) * 1.4);

    // Inactive handle creates zero AudioWorkletNodes until explicitly triggered.
    const original = globalThis.AudioWorkletNode;
    let nodesCreated = 0;
    class FakeNode {
      port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodesCreated++;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;
    const cues: BuildingAudioCueEvent[] = [];

    try {
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => ({
          gain: { value: 0.55, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
      } as unknown as BaseAudioContext;

      const idle = startBuildingAudio(ctx, { active: false, onCue: (c) => cues.push(c) });
      await idle.ready;
      expect(nodesCreated).toBe(0);
      expect(idle.active).toBe(false);

      idle.triggerPlacement('roof-slate', -0.7, true, 0.9);
      await idle.ready;
      expect(nodesCreated).toBe(1);
      expect(idle.active).toBe(true);
      expect(cues).toEqual([formatBuildingCue('roof-slate', 'place', -0.7, true)]);
      idle.stop();
      expect(idle.active).toBe(false);
    } finally {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    }
  });

  it('meets <= 0.25 ms 128-frame stereo block CPU budget via measureBudget', async () => {
    const params = {
      ...emptyBuildingAudioParams(),
      windStrength: 0.8,
      shelterEnclosure: 0.65,
      beaconWarmth: 0.5,
    };
    const voice = new BuildingVoice(RATE, 901, params);
    voice.trigger('timber-beam', 'place', -0.5, 0.9);
    voice.trigger('alloy-strut', 'place', 0.4, 0.85);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const QUANTA = 200;

    // Real budget: <= 0.25 ms/block; CI guard 10x = 2.5 ms per AGENTS.md rule 9.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < QUANTA; i++) {
          if (i % 60 === 0) voice.trigger('stone-wall', 'place', 0.2, 0.9);
          voice.render(left, right, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perBlockNormMs = m.normalisedMs / QUANTA;
    console.info(
      `[building audio bench] 128-frame stereo parts+shelter raw=${(m.ms / QUANTA).toFixed(4)} ms normalised=${perBlockNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (budget <= ${BUDGET_BUILDING_AUDIO_BLOCK_MS} ms)`,
    );
    expect(perBlockNormMs).toBeLessThanOrEqual(BUDGET_BUILDING_AUDIO_BLOCK_MS * 10);
  });

  it('preserves volume across setActive(false)->setActive(true), smooths enclosure on quantum timebase, clears stale triggers in vacuum, and guards frames/right bounds (#1580)', async () => {
    // 1. Enclosure smoothing converges within ~250 ms (94 quanta at 48 kHz), not 10+ s.
    const open = { ...emptyBuildingAudioParams(), windStrength: 1, shelterEnclosure: 0 };
    const closed = { ...emptyBuildingAudioParams(), windStrength: 1, shelterEnclosure: 1 };
    const voice = new BuildingVoice(RATE, 313, open);
    const openAudio = renderBlocks(voice, 60, open);
    // Transition from open (0) to enclosed (1) for 94 quanta (~250 ms = 3 time constants).
    renderBlocks(voice, 94, closed);
    const closedAudio = renderBlocks(voice, 60, closed);
    expect(rms(openAudio.left)).toBeGreaterThan(rms(closedAudio.left) * 1.7);

    // 2. Vacuum clears stale in-flight triggers so returning to atmosphere does not replay frozen hits.
    const vacVoice = new BuildingVoice(RATE, 314, emptyBuildingAudioParams());
    vacVoice.trigger('alloy-strut', 'place', 0, 1);
    expect(vacVoice.activeTriggers).toBe(1);
    renderBlocks(vacVoice, 2, { ...emptyBuildingAudioParams(), airDensity: 0 });
    expect(vacVoice.activeTriggers).toBe(0);
    const afterReturn = renderBlocks(vacVoice, 10, {
      ...emptyBuildingAudioParams(),
      airDensity: 1,
      windStrength: 0,
      beaconWarmth: 0,
    });
    expect(rms(afterReturn.left)).toBe(0);

    // 3. Non-finite frames and shorter right buffer are clamped safely without throwing or writing NaN.
    const l = new Float32Array(128).fill(0.25);
    const shortR = new Float32Array(32).fill(0.25);
    vacVoice.render(l, shortR, Number.NaN, open);
    expect(l[0]).toBe(0.25);
    vacVoice.trigger('timber-beam', 'place', 0, 1);
    vacVoice.render(l, shortR, 128.9, open);
    expect(Number.isFinite(shortR[31])).toBe(true);
    expect(l[32]).toBe(0.25); // Untouched beyond min(left.length, right.length)

    // 4. setActive(false) ramps to 0 without destroying targetVolume; setActive(true) restores it.
    const original = globalThis.AudioWorkletNode;
    class FakeNode {
      port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;
    try {
      const setTargetAtTime = vi.fn();
      const ctx = {
        sampleRate: RATE,
        currentTime: 1.25,
        destination: {},
        createGain: () => ({
          gain: { value: 0.8, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
      } as unknown as BaseAudioContext;

      const handle = startBuildingAudio(ctx, { volume: 0.8, active: true });
      await handle.ready;

      handle.setActive(false);
      expect(setTargetAtTime).toHaveBeenLastCalledWith(0, 1.25, 0.02);

      // Volume change while inactive is remembered without unmuting the dormant output.
      const callsWhileInactive = setTargetAtTime.mock.calls.length;
      handle.setVolume(0.65);
      expect(setTargetAtTime.mock.calls.length).toBe(callsWhileInactive);

      // Re-activating restores the remembered volume smoothly.
      handle.setActive(true);
      expect(setTargetAtTime).toHaveBeenLastCalledWith(0.65, 1.25, 0.02);

      handle.stop();
      expect(handle.output).toBeNull();
    } finally {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    }
  });

  it('guards prototype part keys, right===null mono downmix, inactive setParams sync, pre-boot coalescing, and port/onCue throws (#2057)', async () => {
    // 1. Prototype keys must never leak native function strings into WCAG captions.
    const badCue = formatBuildingCue('toString' as never, 'place', 0, false);
    expect(badCue.caption).not.toContain('function');
    expect(badCue.caption).toContain('Building part');

    // 2. Hard-right panned trigger remains audible on mono (right === null) output, and null params don't throw.
    const monoOutVoice = new BuildingVoice(RATE, 55, emptyBuildingAudioParams());
    monoOutVoice.trigger('alloy-strut', 'place', 1, 1);
    const monoBuf = new Float32Array(BLOCK * 20);
    const block = new Float32Array(BLOCK);
    for (let b = 0; b < 20; b++) {
      monoOutVoice.render(block, null, BLOCK, emptyBuildingAudioParams());
      monoBuf.set(block, b * BLOCK);
    }
    expect(rms(monoBuf)).toBeGreaterThan(0.05);
    expect(() =>
      monoOutVoice.render(
        block,
        null,
        BLOCK,
        null as unknown as ReturnType<typeof emptyBuildingAudioParams>,
      ),
    ).not.toThrow();

    // 3. Inactive setParams syncs on reactivation, invalid kind stays dormant, pre-boot params coalesce,
    //    throwing onCue is isolated, and closed port rejects stats() cleanly.
    const original = globalThis.AudioWorkletNode;
    let nodesCreated = 0;
    const posted: unknown[] = [];
    let throwOnPost = false;
    let resolveAddModule!: () => void;
    class FakeNode {
      port = {
        onmessage: null,
        postMessage: vi.fn((msg: unknown) => {
          if (throwOnPost) throw new Error('port closed');
          posted.push(msg);
        }),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodesCreated++;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;
    try {
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => ({
          gain: { value: 0.55, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: {
          addModule: vi.fn(
            () =>
              new Promise<void>((res) => {
                resolveAddModule = res;
              }),
          ),
        },
      } as unknown as BaseAudioContext;

      const idle = startBuildingAudio(ctx, {
        active: false,
        onCue: () => {
          throw new Error('ui caption crash');
        },
      });
      // Invalid / prototype kind must NOT wake the dormant worklet.
      idle.triggerPlacement('toString' as never, 0, false, 1);
      expect(nodesCreated).toBe(0);
      expect(idle.active).toBe(false);

      // Wake lazily and enqueue rapid pre-boot params; they must coalesce to a single message.
      idle.setActive(true);
      idle.setParams({ windStrength: 0.2 });
      idle.setParams({ windStrength: 0.7, shelterEnclosure: 0.9 });
      resolveAddModule();
      await idle.ready;
      expect(nodesCreated).toBe(1);
      const preBootParams = posted.filter((m) => (m as { type?: string }).type === 'params');
      expect(preBootParams.length).toBe(1);

      // Update params while inactive -> must sync to the booted node on setActive(true).
      posted.length = 0;
      idle.setActive(false);
      idle.setParams({ shelterEnclosure: 0.25, beaconWarmth: 0.8 });
      expect(posted.length).toBe(0);
      idle.setActive(true);
      const synced = posted.find((m) => (m as { type?: string }).type === 'params') as
        | { type: string; params: { shelterEnclosure: number; beaconWarmth: number } }
        | undefined;
      expect(synced?.params.shelterEnclosure).toBeCloseTo(0.25, 5);
      expect(synced?.params.beaconWarmth).toBeCloseTo(0.8, 5);

      // Throwing onCue must not escape triggerPlacement.
      expect(() => idle.triggerPlacement('timber-beam', 0, true, 0.9)).not.toThrow();

      // Closed port must reject stats() immediately instead of hanging forever.
      throwOnPost = true;
      await expect(idle.stats()).rejects.toThrow(/port|not running/i);

      idle.stop();
    } finally {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    }
  });

  it('guards nullish opts, closed contexts, malformed port replies, click-free cancelAndHoldAtTime & negative currentTime, and throwing obs', async () => {
    const { obs } = await import('@arcward/obs');
    const original = globalThis.AudioWorkletNode;
    let lastNode: {
      port: {
        onmessage: ((ev: unknown) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
      onprocessorerror: (() => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    } | null = null;
    let nodesCreated = 0;

    class FakeNode {
      port = {
        onmessage: null as ((ev: unknown) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror: (() => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        nodesCreated++;
        lastNode = this;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;

    try {
      // 1. Closed context must short-circuit without allocating nodes or throwing.
      const createGainClosed = vi.fn();
      const closedCtx = {
        state: 'closed',
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: createGainClosed,
        audioWorklet: { addModule: vi.fn() },
      } as unknown as BaseAudioContext;
      const closedHandle = startBuildingAudio(closedCtx, null as never);
      await closedHandle.ready;
      expect(createGainClosed).not.toHaveBeenCalled();
      expect(nodesCreated).toBe(0);
      expect(closedHandle.active).toBe(false);

      // 2. Active context with nullish opts, negative currentTime, cancelAndHoldAtTime,
      //    malformed port replies, and throwing obs callbacks stays completely crash-free.
      const cancelAndHoldAtTime = vi.fn();
      const setTargetAtTime = vi.fn();
      const ctx = {
        state: 'running',
        sampleRate: RATE,
        currentTime: -5,
        destination: {},
        createGain: () => ({
          gain: { value: 0.55, cancelAndHoldAtTime, setTargetAtTime },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
      } as unknown as BaseAudioContext;

      vi.spyOn(obs, 'event').mockImplementation(() => {
        throw new Error('obs event down');
      });
      vi.spyOn(obs, 'error').mockImplementation(() => {
        throw new Error('obs error down');
      });

      const handle = startBuildingAudio(ctx, null as never);
      await handle.ready;
      expect(nodesCreated).toBe(1);

      handle.setVolume(0.7);
      expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
      expect(setTargetAtTime).toHaveBeenCalledWith(0.7, 0, 0.05);

      // Malformed port events must not throw.
      expect(() => lastNode?.port.onmessage?.(null)).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: null })).not.toThrow();
      expect(() => lastNode?.port.onmessage?.({ data: { id: 'bad' } })).not.toThrow();

      // Stopping must isolate throwing obs.event.
      expect(() => handle.stop()).not.toThrow();
      expect(handle.active).toBe(false);
    } finally {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    }
  });

  it('supports all 20 building catalogue kinds with part-specific captions and material-family voices (#7301)', () => {
    expect(BUILDING_PART_AUDIO_KINDS).toEqual([
      'timber-beam',
      'stone-wall',
      'roof-slate',
      'alloy-strut',
      'shelter-beacon',
      'floor',
      'stair',
      'door-frame',
      'window-wall',
      'arch',
      'post',
      'fence',
      'railing',
      'bridge-deck',
      'lamp',
      'roof-ridge',
      'ramp',
      'column',
      'platform',
      'canopy',
    ]);

    expect(isBuildingPartAudioKind('arch')).toBe(true);
    expect(isBuildingPartAudioKind('lamp')).toBe(true);
    expect(isBuildingPartAudioKind('canopy')).toBe(true);
    expect(isBuildingPartAudioKind('unknown-part')).toBe(false);
    expect(isBuildingPartAudioKind('toString')).toBe(false);
    expect(isBuildingPartAudioKind('__proto__')).toBe(false);

    // Every catalogue part produces a distinct human-readable caption for place and remove.
    const seenPlaceCaptions = new Set<string>();
    const seenRemoveCaptions = new Set<string>();
    const base = emptyBuildingAudioParams();
    for (const kind of BUILDING_PART_AUDIO_KINDS) {
      expect(isBuildingPartAudioKind(kind)).toBe(true);
      const placeCue = formatBuildingCue(kind, 'place', 0, false);
      const removeCue = formatBuildingCue(kind, 'remove', -0.5, false);
      expect(placeCue.caption).not.toContain('Building part');
      expect(removeCue.caption).not.toContain('Building part');
      seenPlaceCaptions.add(placeCue.caption);
      seenRemoveCaptions.add(removeCue.caption);

      const voice = new BuildingVoice(RATE, 31, base);
      voice.trigger(kind, 'place', 0, 1);
      const out = renderBlocks(voice, 32, base);
      expect(rms(out.left)).toBeGreaterThan(0.05);
    }
    expect(seenPlaceCaptions.size).toBe(20);
    expect(seenRemoveCaptions.size).toBe(20);

    // Compare arch captions directly to stone-wall (#7301).
    expect(formatBuildingCue('arch', 'place', 0, false).caption).toBe('Arch placed (ahead)');
    expect(formatBuildingCue('arch', 'remove', 0.6, false).caption).toBe('Arch removed (right)');
    expect(formatBuildingCue('arch', 'place', -0.6, true).caption).toBe(
      'Arch placed (left) — shelter enclosed',
    );
    expect(formatBuildingCue('stone-wall', 'place', 0, false).caption).toBe(
      'Stone wall placed (ahead)',
    );
    expect(formatBuildingCue('bridge-deck', 'place', 0, false).caption).toBe(
      'Bridge deck placed (ahead)',
    );
    expect(formatBuildingCue('lamp', 'remove', 0, false).caption).toBe('Lamp removed (ahead)');

    // Metallic railing vs wooden floor keeps distinct acoustic material contrast.
    const floorVoice = new BuildingVoice(RATE, 17, base);
    const railingVoice = new BuildingVoice(RATE, 17, base);
    floorVoice.trigger('floor', 'place', 0, 1);
    railingVoice.trigger('railing', 'place', 0, 1);
    const floorOut = renderBlocks(floorVoice, 90, base);
    const railingOut = renderBlocks(railingVoice, 90, base);
    expect(highFreqRatio(railingOut.left)).toBeGreaterThan(highFreqRatio(floorOut.left) * 2.0);
  });
});
