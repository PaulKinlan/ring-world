// AudioWorkletProcessor wrapper for `VolcanicGeothermalEngine` (`arcward-volcanic-geothermal`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { VolcanicGeothermalEngine } from './engine.ts';
import { VOLCANIC_GEOTHERMAL_PROCESSOR_NAME, type VolcanicGeothermalSample } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

const VolcanicGeothermalProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const init = (
      opts as { initialSample?: Readonly<Partial<VolcanicGeothermalSample>> } | undefined
    )?.initialSample;
    const engine = new VolcanicGeothermalEngine(sr, init);
    return {
      handleMessage(msg, post) {
        if (msg.type === 'sample') {
          engine.setSample(msg.patch as Partial<VolcanicGeothermalSample>);
        } else if (msg.type === 'reset') {
          engine.reset();
        } else if (msg.type === 'stats') {
          post({ type: 'stats', id: finiteWorkletNum(msg.id, 0), ...engine.stats() });
        }
      },
      processStereo(outL, outR) {
        engine.renderBlock(outL, outR ?? outL);
      },
      dispose() {
        engine.reset();
      },
    };
  },
});

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(VOLCANIC_GEOTHERMAL_PROCESSOR_NAME, VolcanicGeothermalProcessor);
  } catch {
    // Already registered.
  }
}
