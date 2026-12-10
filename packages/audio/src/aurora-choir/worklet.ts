// AudioWorkletProcessor wrapper for `AuroraChoirEngine` (`arcward-aurora-choir`, 29th AudioWorklet).
import { AuroraChoirEngine } from './engine.ts';
import { AURORA_CHOIR_PROCESSOR_NAME, type AuroraChoirSampleInput } from './types.ts';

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

export class AuroraChoirProcessor extends BaseProcessor {
  readonly #engine: AuroraChoirEngine;
  #stopped = false;

  constructor(options?: { readonly processorOptions?: Record<string, unknown> }) {
    super(options);
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    const init = options?.processorOptions?.initialSample as
      | Readonly<AuroraChoirSampleInput>
      | undefined;
    this.#engine = new AuroraChoirEngine(sr, init);
    if (this.port) {
      this.port.onmessage = (ev: { readonly data?: unknown }) => {
        const msg = ev?.data as Record<string, unknown> | undefined;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'sample':
            this.#engine.setSample(msg.patch as Readonly<AuroraChoirSampleInput> | undefined);
            break;
          case 'glint':
            this.#engine.triggerCoronaGlint(
              typeof msg.strength === 'number' ? msg.strength : 0.75,
              typeof msg.pan === 'number' ? msg.pan : 0,
              typeof msg.pitchScale === 'number' ? msg.pitchScale : 1,
            );
            break;
          case 'chime':
            this.#engine.triggerEclipseChime(
              typeof msg.strength === 'number' ? msg.strength : 0.85,
              typeof msg.pan === 'number' ? msg.pan : 0,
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
  registerProcessor(AURORA_CHOIR_PROCESSOR_NAME, AuroraChoirProcessor);
}
