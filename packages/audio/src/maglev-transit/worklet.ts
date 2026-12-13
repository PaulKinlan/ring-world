// AudioWorkletProcessor wrapper for `TransitMaglevEngine` (`arcward-transit-maglev`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { TransitMaglevEngine } from './engine.ts';
import { TRANSIT_MAGLEV_PROCESSOR_NAME, type TransitMaglevSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const TransitMaglevProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<TransitMaglevSampleInput> } | undefined)
      ?.initialSample;
    const engine = new TransitMaglevEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.patch as TransitMaglevSampleInput);
        } else if (msg.type === 'detent') {
          engine.triggerStationDetent(
            finiteWorkletNum(msg.strength, 0.8),
            finiteWorkletNum(msg.pan, 0),
          );
        } else if (msg.type === 'reset') {
          engine.reset();
        } else if (msg.type === 'stats') {
          post({ type: 'stats', id: finiteWorkletNum(msg.id, 0), ...engine.stats() });
        }
      },
      processStereo(outL, outR) {
        engine.renderBlock(outL, outR);
      },
      dispose() {
        engine.reset();
      },
    };
  },
});

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(TRANSIT_MAGLEV_PROCESSOR_NAME, TransitMaglevProcessor);
  } catch {
    // Already registered.
  }
}
