// AudioWorkletProcessor wrapping `CylinderResonanceEngine` (`arcward-cylinder-resonance`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { CylinderResonanceEngine } from './engine.ts';
import { CYLINDER_RESONANCE_PROCESSOR_NAME, type CylinderResonanceSample } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const CylinderResonanceProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Partial<CylinderResonanceSample> } | undefined)
      ?.initialSample;
    const engine = new CylinderResonanceEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample' && msg.patch && typeof msg.patch === 'object') {
          engine.setSample(msg.patch as Partial<CylinderResonanceSample>);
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
    registerProcessor(CYLINDER_RESONANCE_PROCESSOR_NAME, CylinderResonanceProcessor);
  } catch {
    // Already registered.
  }
}
