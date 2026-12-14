// AudioWorkletProcessor wrapping `BiomeAmbienceEngine` (`arcward-biome-ambience`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { BiomeAmbienceEngine } from './engine.ts';
import { BIOME_AMBIENCE_PROCESSOR_NAME, type BiomeAmbienceSample } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const BiomeAmbienceProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<Partial<BiomeAmbienceSample>> } | undefined)
      ?.initialSample;
    const engine = new BiomeAmbienceEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.patch as Readonly<Partial<BiomeAmbienceSample>> | undefined);
        } else if (msg.type === 'reset') {
          engine.reset();
        } else if (msg.type === 'stats') {
          post({ type: 'stats', id: finiteWorkletNum(msg.id, 0), ...engine.getStats() });
        }
      },
      processStereo(outL, outR) {
        engine.processBlock(outL, outR ?? outL);
      },
      dispose() {
        engine.reset();
      },
    };
  },
});

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(BIOME_AMBIENCE_PROCESSOR_NAME, BiomeAmbienceProcessor);
  } catch {
    // Already registered.
  }
}
