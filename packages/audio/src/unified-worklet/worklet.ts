// Unified Multi-Voice AudioWorkletProcessor (`arcward-unified-mixer`):
// Runs zero-allocation `UnifiedMixerDSP` fed by a lock-free SharedArrayBuffer seqlock + SPSC
// trigger ring-buffer, with full coalesced `postMessage` fallback when non-COOP/COEP.
import {
  drainUnifiedTriggers,
  readUnifiedDroppedTriggers,
  readUnifiedParamsInto,
  readUnifiedSeqlockSeq,
  type UnifiedSharedViews,
  unifiedSharedViews,
} from './shared.ts';
import {
  createScratchVoiceTrigger,
  emptyUnifiedMixerParams,
  isUnifiedQualityTier,
  UNIFIED_WORKLET_PROCESSOR_NAME,
  type UnifiedMixerParams,
  type UnifiedQualityTier,
  type UnifiedVoiceTrigger,
  type UnifiedWorkletMessage,
} from './types.ts';
import { UnifiedMixerDSP } from './voice.ts';

// Minimal AudioWorkletGlobalScope declarations (kept local so package tsconfig stays DOM-typed).
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  ctor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

interface UnifiedProcessorOptions {
  readonly sharedBuffer?: SharedArrayBuffer | ArrayBuffer;
  readonly seed?: number;
  readonly tier?: UnifiedQualityTier;
  readonly initialParams?: Readonly<Partial<UnifiedMixerParams>>;
}

class UnifiedMixerProcessor extends AudioWorkletProcessor {
  readonly #dsp: UnifiedMixerDSP;
  readonly #shared: UnifiedSharedViews | null;
  readonly #sabParamsScratch: UnifiedMixerParams;
  readonly #triggerScratch: UnifiedVoiceTrigger;
  readonly #lastReadSeq = new Int32Array(1);
  #monoScratch = new Float32Array(128);
  #blocks = 0;
  #seqlockTornReads = 0;
  #lastSeq = 0;
  #stopped = false;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    const raw = options?.processorOptions;
    const rawOpts: UnifiedProcessorOptions =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as UnifiedProcessorOptions) : {};
    const sr = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000;
    this.#shared = unifiedSharedViews(rawOpts.sharedBuffer);
    this.#dsp = new UnifiedMixerDSP({
      sampleRate: sr,
      seed: rawOpts.seed,
      tier: rawOpts.tier,
      initialParams: rawOpts.initialParams,
    });
    this.#sabParamsScratch = emptyUnifiedMixerParams();
    this.#triggerScratch = createScratchVoiceTrigger();

    if (this.port) {
      this.port.onmessage = (ev: MessageEvent<UnifiedWorkletMessage | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'params':
            if (msg.patch && typeof msg.patch === 'object') {
              this.#dsp.setParams(msg.patch);
            }
            break;
          case 'trigger':
            if (msg.trigger && typeof msg.trigger === 'object') {
              this.#dsp.triggerVoice(msg.trigger);
            }
            break;
          case 'triggerBatch':
            if (Array.isArray(msg.triggers)) {
              for (let i = 0; i < msg.triggers.length; i++) {
                const t = msg.triggers[i];
                if (t && typeof t === 'object') this.#dsp.triggerVoice(t);
              }
            }
            break;
          case 'tier':
            if (isUnifiedQualityTier(msg.tier)) {
              this.#dsp.setTier(msg.tier);
            }
            break;
          case 'reset':
            this.#dsp.reset();
            break;
          case 'stats': {
            const id = typeof msg.id === 'number' ? msg.id : 0;
            try {
              this.port?.postMessage({
                type: 'stats',
                id,
                blocks: this.#blocks,
                activeVoices: this.#dsp.activeVoices,
                maxVoices: this.#dsp.maxVoices,
                stolenVoices: this.#dsp.stolenVoices,
                droppedTriggers: this.#shared ? readUnifiedDroppedTriggers(this.#shared) : 0,
                seqlockTornReads: this.#seqlockTornReads,
                sabActive: Boolean(this.#shared?.isShared),
                peakAbs: this.#dsp.peakAbs,
              });
            } catch {
              // Ignore closed MessagePort on teardown.
            }
            break;
          }
          case 'stop':
            this.#stopped = true;
            this.#dsp.reset();
            break;
        }
      };
    }
  }

  override process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    const out = Array.isArray(outputs) ? outputs[0] : undefined;
    if (!Array.isArray(out) || out.length === 0) return true;
    const outL = out[0];
    if (!outL || outL.length === 0) return true;
    const n = outL.length;

    // 1. Lock-free SAB parameter & SPSC trigger ingestion (0 allocations when unchanged).
    if (this.#shared) {
      const seq = readUnifiedSeqlockSeq(this.#shared);
      if (seq !== 0 && seq !== this.#lastSeq) {
        const readRes = readUnifiedParamsInto(
          this.#shared,
          this.#sabParamsScratch,
          3,
          this.#lastReadSeq,
        );
        if (readRes === 'ok') {
          this.#lastSeq = this.#lastReadSeq[0] ?? seq;
          this.#dsp.setParams(this.#sabParamsScratch);
        } else if (readRes === 'torn') {
          this.#seqlockTornReads++;
        }
      }
      drainUnifiedTriggers(this.#shared, this.#triggerScratch, (t) => {
        this.#dsp.triggerVoice(t);
      });
    }

    // 2. Render stereo quantum (fallback cleanly for 1-channel or 3+-channel layouts).
    let outR: Float32Array;
    if (out.length >= 2 && out[1]) {
      outR = out[1];
    } else {
      if (n > this.#monoScratch.length) {
        this.#monoScratch = new Float32Array(n);
      }
      outR = this.#monoScratch;
    }
    this.#dsp.processBlock(outL, outR, n);

    if (out.length === 1) {
      // Fold stereo cleanly into mono output channel when only 1 output channel is attached.
      for (let i = 0; i < n; i++) {
        outL[i] = 0.5 * ((outL[i] ?? 0) + (outR[i] ?? 0));
      }
    } else if (out.length > 2) {
      // Mirror L into extra channels (matching worklets.test.ts multi-channel invariant).
      for (let ch = 2; ch < out.length; ch++) {
        const dst = out[ch];
        if (!dst) continue;
        const len = Math.min(n, dst.length);
        for (let i = 0; i < len; i++) {
          dst[i] = outL[i] ?? 0;
        }
      }
    }

    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(UNIFIED_WORKLET_PROCESSOR_NAME, UnifiedMixerProcessor);
}
