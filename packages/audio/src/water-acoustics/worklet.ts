// AudioWorkletProcessor wrapping `WaterAcousticsEngine` (`arcward-water-acoustics`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { WaterAcousticsEngine } from './engine.ts';
import { WATER_ACOUSTICS_PROCESSOR_NAME, type WaterAcousticsSample } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const WaterAcousticsProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Partial<WaterAcousticsSample> } | undefined)
      ?.initialSample;
    const engine = new WaterAcousticsEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample' && msg.patch && typeof msg.patch === 'object') {
          engine.setSample(msg.patch as Partial<WaterAcousticsSample>);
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
    registerProcessor(WATER_ACOUSTICS_PROCESSOR_NAME, WaterAcousticsProcessor);
  } catch {
    // Already registered.
  }
}
