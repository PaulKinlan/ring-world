// AudioWorkletProcessor wrapper for `AlpineGlacierEngine` (`arcward-alpine-glacier`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { AlpineGlacierEngine } from './engine.ts';
import { ALPINE_GLACIER_PROCESSOR_NAME, type AlpineGlacierSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const AlpineGlacierProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<AlpineGlacierSampleInput> } | undefined)
      ?.initialSample;
    const engine = new AlpineGlacierEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.patch as AlpineGlacierSampleInput);
        } else if (msg.type === 'calving') {
          engine.triggerCalving(finiteWorkletNum(msg.strength, 0.85), finiteWorkletNum(msg.pan, 0));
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
    registerProcessor(ALPINE_GLACIER_PROCESSOR_NAME, AlpineGlacierProcessor);
  } catch {
    // Already registered.
  }
}
