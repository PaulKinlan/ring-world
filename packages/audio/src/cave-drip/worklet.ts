// AudioWorkletProcessor host for `CaveDripEngine` (`arcward-cave-drip`).
import { createStereoEngineWorklet, finiteWorkletNum } from '../dsp-wasm/worklet-host.ts';
import { CaveDripEngine } from './engine.ts';
import { CAVE_DRIP_PROCESSOR_NAME, type CaveDripSampleInput } from './types.ts';

declare function registerProcessor(name: string, ctor: unknown): void;

export type CaveDripWorkletMessage =
  | { readonly type: 'sample'; readonly patch?: Readonly<CaveDripSampleInput> }
  | {
      readonly type: 'drip';
      readonly strength?: number;
      readonly pan?: number;
      readonly pitchScale?: number;
    }
  | { readonly type: 'rumble'; readonly strength?: number; readonly pan?: number }
  | { readonly type: 'reset' }
  | { readonly type: 'stats'; readonly id?: number }
  | { readonly type: 'stop' };

export const CaveDripProcessor = createStereoEngineWorklet({
  maxChunkFrames: 0,
  createAdapter(sr, opts) {
    const init = (opts as { initialSample?: Readonly<CaveDripSampleInput> } | undefined)
      ?.initialSample;
    const engine = new CaveDripEngine(sr, init);
    return {
      handleMessage(msg, post) {
        switch (msg.type) {
          case 'sample':
            engine.setSample(msg.patch as Readonly<CaveDripSampleInput> | undefined);
            break;
          case 'drip':
            engine.triggerCaveDrip(
              finiteWorkletNum(msg.strength, 0.72),
              finiteWorkletNum(msg.pan, 0),
              finiteWorkletNum(msg.pitchScale, 1),
            );
            break;
          case 'rumble':
            engine.triggerRockfallRumble(
              finiteWorkletNum(msg.strength, 0.68),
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
    registerProcessor(CAVE_DRIP_PROCESSOR_NAME, CaveDripProcessor);
  } catch {
    // Already registered.
  }
}
