// AudioWorkletProcessor wrapper for `SoaringWindEngine` (`arcward-soaring-wind`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { SoaringWindEngine } from './engine.ts';
import { SOARING_WIND_PROCESSOR_NAME, type SoaringWindSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const SoaringWindProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<SoaringWindSampleInput> } | undefined)
      ?.initialSample;
    const engine = new SoaringWindEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.sample as Readonly<SoaringWindSampleInput> | undefined);
        } else if (msg.type === 'gust') {
          engine.triggerThermalGust(
            finiteWorkletNum(msg.strength, 0.75),
            finiteWorkletNum(msg.pan, 0),
          );
        } else if (msg.type === 'reset') {
          engine.reset();
        } else if (msg.type === 'stats') {
          post({ type: 'stats', id: finiteWorkletNum(msg.id, 0), stats: engine.stats() });
        }
      },
      processStereo(outL, outR) {
        engine.render(outL, outR ?? outL);
      },
      dispose() {
        engine.reset();
      },
    };
  },
});

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(SOARING_WIND_PROCESSOR_NAME, SoaringWindProcessor);
  } catch {
    // Already registered.
  }
}
