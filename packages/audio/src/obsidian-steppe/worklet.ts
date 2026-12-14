// AudioWorkletProcessor wrapper for `ObsidianSteppeEngine` (`arcward-obsidian-steppe`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { ObsidianSteppeEngine } from './engine.ts';
import { OBSIDIAN_STEPPE_PROCESSOR_NAME, type ObsidianSteppeSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

export const ObsidianSteppeProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<ObsidianSteppeSampleInput> } | undefined)
      ?.initialSample;
    const engine = new ObsidianSteppeEngine(sr, init);
    return {
      handleMessage(msg, post) {
        switch (msg.type) {
          case 'sample':
            engine.setSample(msg.patch as Readonly<ObsidianSteppeSampleInput> | undefined);
            break;
          case 'shard':
            engine.triggerShardClink(
              finiteWorkletNum(msg.strength, 0.72),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'column':
            engine.triggerColumnResonance(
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
    registerProcessor(OBSIDIAN_STEPPE_PROCESSOR_NAME, ObsidianSteppeProcessor);
  } catch {
    // Already registered.
  }
}
