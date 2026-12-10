import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

interface RegisteredProcessor {
  readonly port: {
    onmessage: ((ev: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

type ProcessorCtor = new (options?: AudioWorkletNodeOptions) => RegisteredProcessor;

const registry = new Map<string, ProcessorCtor>();

describe('AudioWorkletProcessor defensive guards across audio modules', () => {
  const g = globalThis as unknown as {
    sampleRate?: number;
    AudioWorkletProcessor?: unknown;
    registerProcessor?: unknown;
  };
  const origSampleRate = g.sampleRate;
  const origBase = g.AudioWorkletProcessor;
  const origRegister = g.registerProcessor;

  beforeAll(async () => {
    g.sampleRate = 48_000;
    g.AudioWorkletProcessor = class FakeAudioWorkletProcessor {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
      };
    };
    g.registerProcessor = (name: string, ctor: ProcessorCtor) => {
      registry.set(name, ctor);
    };

    await Promise.all([
      import('./alpine-glacier/worklet.ts'),
      import('./aurora-choir/worklet.ts'),
      import('./beacon-chimes/worklet.ts'),
      import('./biome-ambience/worklet.ts'),
      import('./builders-gate/worklet.ts'),
      import('./building/worklet.ts'),
      import('./cave-drip/worklet.ts'),
      import('./chimes/worklet.ts'),
      import('./craft/worklet.ts'),
      import('./cylinder-resonance/worklet.ts'),
      import('./desert-canyon/worklet.ts'),
      import('./echo-stones/worklet.ts'),
      import('./excavation-bed/worklet.ts'),
      import('./fauna/worklet.ts'),
      import('./footsteps/worklet.ts'),
      import('./habitat-acoustics/worklet.ts'),
      import('./maglev-transit/worklet.ts'),
      import('./redwood-canopy/worklet.ts'),
      import('./shelter-hearth/worklet.ts'),
      import('./soaring-wind/worklet.ts'),
      import('./storm-audio/worklet.ts'),
      import('./survival/worklet.ts'),
      import('./system-space/worklet.ts'),
      import('./tidal-estuary/worklet.ts'),
      import('./transit/worklet.ts'),
      import('./traversal-audio/worklet.ts'),
      import('./unified-worklet/worklet.ts'),
      import('./volcanic-geothermal/worklet.ts'),
      import('./water-acoustics/worklet.ts'),
      import('./weather/worklet.ts'),
      import('./worklet/wind.ts'),
    ]);
  });

  afterAll(() => {
    if (origSampleRate === undefined) delete g.sampleRate;
    else g.sampleRate = origSampleRate;
    if (origBase === undefined) delete g.AudioWorkletProcessor;
    else g.AudioWorkletProcessor = origBase;
    if (origRegister === undefined) delete g.registerProcessor;
    else g.registerProcessor = origRegister;
  });

  it('registers all 31 processors and survives nullish options, nullish messages, and closed-port stats', () => {
    expect(registry.size).toBe(31);
    for (const [name, Ctor] of registry) {
      const proc = new Ctor(undefined);
      expect(() => proc.port.onmessage?.(null as unknown as MessageEvent)).not.toThrow();
      expect(() => proc.port.onmessage?.({ data: null } as unknown as MessageEvent)).not.toThrow();
      expect(() =>
        proc.port.onmessage?.({ data: 'corrupt' } as unknown as MessageEvent),
      ).not.toThrow();

      proc.port.postMessage.mockImplementationOnce(() => {
        throw new Error(`${name} port closed`);
      });
      expect(() =>
        proc.port.onmessage?.({ data: { type: 'stats', id: 1 } } as unknown as MessageEvent),
      ).not.toThrow();

      const ch0 = new Float32Array(128);
      const ch1 = new Float32Array(128);
      const ch2 = new Float32Array(128);
      expect(proc.process([], [[ch0, ch1, ch2]])).toBe(true);
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(ch0[i])).toBe(true);
        expect(Number.isFinite(ch1[i])).toBe(true);
        expect(ch2[i]).toBe(ch0[i]);
      }

      proc.port.onmessage?.({ data: { type: 'stop' } } as unknown as MessageEvent);
      expect(proc.process([], [[ch0, ch1]])).toBe(false);
    }
  });

  it('survives undersized paramsBuffer in arcward-chimes', () => {
    const Ctor = registry.get('arcward-chimes');
    expect(Ctor).toBeDefined();
    const proc = new (Ctor as ProcessorCtor)({
      processorOptions: { paramsBuffer: new ArrayBuffer(4) },
    });
    const outL = new Float32Array(128);
    expect(proc.process([], [[outL]])).toBe(true);
  });

  it('isolates throwing port.postMessage on thunderArrive in arcward-weather', () => {
    const Ctor = registry.get('arcward-weather');
    expect(Ctor).toBeDefined();
    const proc = new (Ctor as ProcessorCtor)({
      processorOptions: { initialParams: { airDensity: 1, thunderGain: 1 } },
    });
    proc.port.postMessage.mockImplementation(() => {
      throw new Error('port closed');
    });
    // Near-zero distance triggers thunder arrival on the very first render block.
    proc.port.onmessage?.({
      data: { type: 'strike', distanceM: 0, pan: 0, intensity: 1 },
    } as unknown as MessageEvent);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    expect(() => proc.process([], [[outL, outR]])).not.toThrow();
  });

  it('downmixes mono bus without clobbering left-panned cues in arcward-survival', () => {
    const Ctor = registry.get('arcward-survival');
    expect(Ctor).toBeDefined();
    // Keep bed silent (unpressurized, zero shelter) so ONLY the hard-left-panned cue plays.
    const proc = new (Ctor as ProcessorCtor)({
      processorOptions: {
        initialParams: {
          active: true,
          airDensity: 1,
          pressurized: false,
          shelterEnclosure: 0,
          mono: false,
        },
      },
    });
    // Trigger a cue hard-panned to left (-1): before the fix, right===left overwrote left with r===0!
    proc.port.onmessage?.({
      data: { type: 'trigger', kind: 'shelter-warmth', pan: -1, gain: 1 },
    } as unknown as MessageEvent);
    const mono = new Float32Array(128);
    let peak = 0;
    for (let b = 0; b < 8; b++) {
      expect(proc.process([], [[mono]])).toBe(true);
      for (let i = 0; i < mono.length; i++) {
        const a = Math.abs(mono[i] ?? 0);
        if (a > peak) peak = a;
      }
    }
    expect(peak).toBeGreaterThan(0.002);
  });
});
