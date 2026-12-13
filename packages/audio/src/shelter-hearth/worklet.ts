// AudioWorkletProcessor wrapper for `ShelterHearthEngine` (`arcward-shelter-hearth`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { ShelterHearthEngine } from './engine.ts';
import { SHELTER_HEARTH_PROCESSOR_NAME, type ShelterHearthSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const ShelterHearthProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<ShelterHearthSampleInput> } | undefined)
      ?.initialSample;
    const engine = new ShelterHearthEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.patch as ShelterHearthSampleInput);
        } else if (msg.type === 'ember') {
          engine.triggerEmberPop(
            finiteWorkletNum(msg.strength, 0.72),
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
    registerProcessor(SHELTER_HEARTH_PROCESSOR_NAME, ShelterHearthProcessor);
  } catch {
    // Already registered.
  }
}
