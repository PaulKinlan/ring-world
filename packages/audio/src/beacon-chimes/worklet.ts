// AudioWorkletProcessor wrapping `BeaconChimesEngine` (`arcward-beacon-chimes`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { BeaconChimesEngine } from './engine.ts';
import { BEACON_CHIMES_PROCESSOR_NAME, type BeaconChimeParams } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const BeaconChimesProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (opts as { initialParams?: Partial<BeaconChimeParams> } | undefined)
      ?.initialParams;
    const engine = new BeaconChimesEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'params' && msg.patch && typeof msg.patch === 'object') {
          engine.setParams(msg.patch as Partial<BeaconChimeParams>);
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
    registerProcessor(BEACON_CHIMES_PROCESSOR_NAME, BeaconChimesProcessor);
  } catch {
    // Already registered.
  }
}
