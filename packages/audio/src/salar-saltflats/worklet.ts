// AudioWorkletProcessor wrapper for `SalarSaltflatsEngine` (`arcward-salar-saltflats`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { SalarSaltflatsEngine } from './engine.ts';
import { SALAR_SALTFLATS_PROCESSOR_NAME, type SalarSaltflatsSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

export const SalarSaltflatsProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<SalarSaltflatsSampleInput> } | undefined)
      ?.initialSample;
    const engine = new SalarSaltflatsEngine(sr, init);
    return {
      handleMessage(msg, post) {
        switch (msg.type) {
          case 'sample':
            engine.setSample(msg.patch as Readonly<SalarSaltflatsSampleInput> | undefined);
            break;
          case 'crackle':
            engine.triggerCrustCrackle(
              finiteWorkletNum(msg.strength, 0.72),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'chime':
            engine.triggerBrineChime(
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
    registerProcessor(SALAR_SALTFLATS_PROCESSOR_NAME, SalarSaltflatsProcessor);
  } catch {
    // Already registered.
  }
}
