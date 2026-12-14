// AudioWorkletProcessor wrapping `HabitatAcousticsEngine` (`arcward-habitat-acoustics`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { HabitatAcousticsEngine } from './engine.ts';
import {
  HABITAT_ACOUSTICS_PROCESSOR_NAME,
  type HabitatAcousticProfile,
  type HabitatAcousticsParams,
  type HabitatRingInput,
} from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

interface HabitatProcessorOptions {
  readonly ring?: HabitatRingInput;
  readonly profile?: HabitatAcousticProfile;
  readonly initialParams?: Readonly<Partial<HabitatAcousticsParams>>;
}

const HabitatAcousticsProcessor = createStereoEngineWorklet({
  createAdapter(sr, opts) {
    const rawOpts = (opts as HabitatProcessorOptions | undefined) ?? {};
    const engine = new HabitatAcousticsEngine({
      sampleRate: sr,
      ring: rawOpts.ring,
      profile: rawOpts.profile,
      initialParams: rawOpts.initialParams,
    });
    let blocks = 0;
    return {
      handleMessage(msg, post) {
        if (msg.type === 'params' && msg.patch && typeof msg.patch === 'object') {
          engine.setParams(msg.patch as Readonly<Partial<HabitatAcousticsParams>>);
        } else if (msg.type === 'profile' && msg.profile && typeof msg.profile === 'object') {
          engine.setProfile(msg.profile as HabitatAcousticProfile);
        } else if (msg.type === 'reset') {
          engine.reset();
        } else if (msg.type === 'stats') {
          post({
            type: 'stats',
            id: finiteWorkletNum(msg.id, 0),
            blocks,
            isEnclosedCylinder: engine.profile.isEnclosedCylinder,
            rt60S: engine.profile.rt60S,
            activeChirps: engine.activeChirps,
            peakAbs: engine.peakAbs,
          });
        }
      },
      processStereo(outL, outR, frames) {
        blocks++;
        engine.processBlock(outL, outR ?? outL, frames);
      },
      dispose() {
        engine.reset();
      },
    };
  },
});

if (typeof registerProcessor === 'function') {
  try {
    registerProcessor(HABITAT_ACOUSTICS_PROCESSOR_NAME, HabitatAcousticsProcessor);
  } catch {
    // Already registered.
  }
}
