// AudioWorkletProcessor wrapper for `RedwoodCanopyEngine` (`arcward-redwood-canopy`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { RedwoodCanopyEngine } from './engine.ts';
import { REDWOOD_CANOPY_PROCESSOR_NAME, type RedwoodCanopySampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

export const RedwoodCanopyProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<RedwoodCanopySampleInput> } | undefined)
      ?.initialSample;
    const engine = new RedwoodCanopyEngine(sr, init);
    return {
      handleMessage(msg, post) {
        switch (msg.type) {
          case 'sample':
            engine.setSample(msg.patch as Readonly<RedwoodCanopySampleInput> | undefined);
            break;
          case 'drip':
            engine.triggerNeedleDrip(
              finiteWorkletNum(msg.strength, 0.72),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'call':
            engine.triggerCanopyCall(
              finiteWorkletNum(msg.strength, 0.68),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'reset':
            engine.reset();
            break;
          case 'stats':
            post({ type: 'stats', id: msg.id, stats: engine.stats() });
            break;
        }
      },
      processStereo(outL, outR) {
        engine.process(outL, outR ?? outL);
      },
      dispose() {
        engine.reset();
      },
    };
  },
});

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(REDWOOD_CANOPY_PROCESSOR_NAME, RedwoodCanopyProcessor);
  } catch {
    // Already registered.
  }
}
