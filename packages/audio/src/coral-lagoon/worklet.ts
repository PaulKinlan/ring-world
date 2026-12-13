// AudioWorkletProcessor wrapper for `CoralLagoonEngine` (`arcward-coral-lagoon`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { CoralLagoonEngine } from './engine.ts';
import { CORAL_LAGOON_PROCESSOR_NAME, type CoralLagoonSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

export const CoralLagoonProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<CoralLagoonSampleInput> } | undefined)
      ?.initialSample;
    const engine = new CoralLagoonEngine(sr, init);
    return {
      handleMessage(msg, post) {
        switch (msg.type) {
          case 'sample':
            engine.setSample(msg.patch as Readonly<CoralLagoonSampleInput> | undefined);
            break;
          case 'shrimp':
            engine.triggerShrimpSnap(
              finiteWorkletNum(msg.strength, 0.72),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'bubble':
            engine.triggerReefBubble(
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
    registerProcessor(CORAL_LAGOON_PROCESSOR_NAME, CoralLagoonProcessor);
  } catch {
    // Already registered.
  }
}
