// AudioWorkletProcessor wrapper for `DesertCanyonEngine` (`arcward-desert-canyon`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { DesertCanyonEngine } from './engine.ts';
import { DESERT_CANYON_PROCESSOR_NAME, type DesertCanyonSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const DesertCanyonProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<DesertCanyonSampleInput> } | undefined)
      ?.initialSample;
    const engine = new DesertCanyonEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.patch as DesertCanyonSampleInput);
        } else if (msg.type === 'crackle') {
          engine.triggerCrackle(finiteWorkletNum(msg.strength, 0.75), finiteWorkletNum(msg.pan, 0));
        } else if (msg.type === 'reset') {
          engine.reset();
        } else if (msg.type === 'stats') {
          post({ type: 'stats', id: finiteWorkletNum(msg.id, 0), ...engine.stats() });
        }
      },
      processStereo(outL, outR) {
        engine.renderBlock(outL, outR ?? outL);
      },
      dispose() {
        engine.reset();
      },
    };
  },
});

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(DESERT_CANYON_PROCESSOR_NAME, DesertCanyonProcessor);
  } catch {
    // Already registered.
  }
}
