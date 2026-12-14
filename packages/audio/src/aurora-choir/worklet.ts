// AudioWorkletProcessor wrapper for `AuroraChoirEngine` (`arcward-aurora-choir`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { AuroraChoirEngine } from './engine.ts';
import { AURORA_CHOIR_PROCESSOR_NAME, type AuroraChoirSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

export const AuroraChoirProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<AuroraChoirSampleInput> } | undefined)
      ?.initialSample;
    const engine = new AuroraChoirEngine(sr, init);
    return {
      handleMessage(msg, post) {
        switch (msg.type) {
          case 'sample':
            engine.setSample(msg.patch as Readonly<AuroraChoirSampleInput> | undefined);
            break;
          case 'glint':
            engine.triggerCoronaGlint(
              finiteWorkletNum(msg.strength, 0.75),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'chime':
            engine.triggerEclipseChime(
              finiteWorkletNum(msg.strength, 0.85),
              finiteWorkletNum(msg.pan, 0),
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
    registerProcessor(AURORA_CHOIR_PROCESSOR_NAME, AuroraChoirProcessor);
  } catch {
    // Already registered.
  }
}
