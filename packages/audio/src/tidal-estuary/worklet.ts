// AudioWorkletProcessor wrapper for `TidalEstuaryEngine` (`arcward-tidal-estuary`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { TidalEstuaryEngine } from './engine.ts';
import { TIDAL_ESTUARY_PROCESSOR_NAME, type TidalEstuarySampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

export const TidalEstuaryProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<TidalEstuarySampleInput> } | undefined)
      ?.initialSample;
    const engine = new TidalEstuaryEngine(sr, init);
    return {
      handleMessage(msg, post) {
        switch (msg.type) {
          case 'sample':
            engine.setSample(msg.patch as Readonly<TidalEstuarySampleInput> | undefined);
            break;
          case 'bubble':
            engine.triggerMudBubble(
              finiteWorkletNum(msg.strength, 0.75),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'call':
            engine.triggerMarshCall(
              finiteWorkletNum(msg.strength, 0.7),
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
    registerProcessor(TIDAL_ESTUARY_PROCESSOR_NAME, TidalEstuaryProcessor);
  } catch {
    // Already registered.
  }
}
