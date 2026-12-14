// AudioWorkletProcessor wrapper for `BuildersGateEngine` (`arcward-builders-gate`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { BuildersGateEngine } from './engine.ts';
import { BUILDERS_GATE_PROCESSOR_NAME, type BuildersGateSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const BuildersGateProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<BuildersGateSampleInput> } | undefined)
      ?.initialSample;
    const engine = new BuildersGateEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.patch as BuildersGateSampleInput);
        } else if (msg.type === 'surge') {
          engine.triggerHarmonicSurge(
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
    registerProcessor(BUILDERS_GATE_PROCESSOR_NAME, BuildersGateProcessor);
  } catch {
    // Already registered.
  }
}
