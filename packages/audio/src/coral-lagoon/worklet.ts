// AudioWorkletProcessor wrapper for `CoralLagoonEngine` (`arcward-coral-lagoon`, 33rd AudioWorklet).
import { CoralLagoonEngine } from './engine.ts';
import { CORAL_LAGOON_PROCESSOR_NAME, type CoralLagoonSampleInput } from './types.ts';

interface WorkletPortLike {
  onmessage: ((ev: { readonly data?: unknown }) => void) | null;
  postMessage(data: unknown): void;
}

declare abstract class AudioWorkletProcessor {
  readonly port: WorkletPortLike;
  constructor(options?: { readonly processorOptions?: Record<string, unknown> });
  abstract process(
    inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
    parameters: Readonly<Record<string, Float32Array>>,
  ): boolean;
}

declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: {
    readonly processorOptions?: Record<string, unknown>;
  }) => AudioWorkletProcessor,
): void;

const BaseProcessor: typeof AudioWorkletProcessor =
  typeof AudioWorkletProcessor !== 'undefined'
    ? AudioWorkletProcessor
    : (class {} as unknown as typeof AudioWorkletProcessor);

export class CoralLagoonProcessor extends BaseProcessor {
  readonly #engine: CoralLagoonEngine;
  #stopped = false;

  constructor(options?: { readonly processorOptions?: Record<string, unknown> }) {
    super(options);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    const rawOpts = options?.processorOptions;
    const init =
      rawOpts && typeof rawOpts === 'object'
        ? (rawOpts.initialSample as Readonly<CoralLagoonSampleInput> | undefined)
        : undefined;
    this.#engine = new CoralLagoonEngine(sr, init);
    if (this.port) {
      this.port.onmessage = (ev: { readonly data?: unknown }) => {
        const msg = ev?.data as Record<string, unknown> | undefined;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'sample':
            this.#engine.setSample(msg.patch as Readonly<CoralLagoonSampleInput> | undefined);
            break;
          case 'shrimp':
            this.#engine.triggerShrimpSnap(
              typeof msg.strength === 'number' ? msg.strength : 0.72,
              typeof msg.pan === 'number' ? msg.pan : 0,
              typeof msg.pitchScale === 'number' ? msg.pitchScale : 1,
            );
            break;
          case 'bubble':
            this.#engine.triggerReefBubble(
              typeof msg.strength === 'number' ? msg.strength : 0.7,
              typeof msg.pan === 'number' ? msg.pan : 0,
              typeof msg.pitchScale === 'number' ? msg.pitchScale : 1,
            );
            break;
          case 'reset':
            this.#engine.reset();
            break;
          case 'stats':
            try {
              this.port.postMessage({
                type: 'stats',
                id: msg.id,
                stats: this.#engine.stats(),
              });
            } catch {
              // Ignore detached port errors.
            }
            break;
          case 'stop':
            this.#stopped = true;
            this.#engine.reset();
            break;
          default:
            break;
        }
      };
    }
  }

  override process(
    _inputs: readonly (readonly Float32Array[])[],
    outputs: readonly (readonly Float32Array[])[],
  ): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs) || outputs.length === 0) return true;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out[1] ?? outL;
    if (outL && outR) {
      this.#engine.process(outL, outR);
      for (let c = 2; c < out.length; c++) {
        out[c]?.set(outL);
      }
    }
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(CORAL_LAGOON_PROCESSOR_NAME, CoralLagoonProcessor);
}
