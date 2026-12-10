// AudioWorkletProcessor hosting `AmbientMusicVoice` (`arcward-music`).
// Zero per-block allocations, guarded against nullish options/messages and closed ports.
import {
  type AmbientMusicParams,
  isMusicBloomKind,
  MUSIC_PROCESSOR_NAME,
  type MusicWorkletMessage,
  type RingMusicProfile,
} from './types.ts';
import { AmbientMusicVoice } from './voice.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  ctor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;

class AmbientMusicProcessor extends AudioWorkletProcessor {
  readonly #voice: AmbientMusicVoice;
  #stopped = false;
  #blocks = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const rawProcOpts = options?.processorOptions;
    const procOpts = (rawProcOpts && typeof rawProcOpts === 'object' ? rawProcOpts : null) as {
      profile?: RingMusicProfile;
      params?: Readonly<Partial<AmbientMusicParams>>;
    } | null;
    this.#voice = new AmbientMusicVoice(
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : 48_000,
      procOpts?.profile ?? null,
    );
    if (procOpts?.params) {
      this.#voice.setParams(procOpts.params);
    }

    if (this.port) {
      this.port.onmessage = (ev: MessageEvent) => {
        const msg = (ev?.data ?? null) as Partial<MusicWorkletMessage> | null;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'params':
            this.#voice.setParams(msg.patch);
            break;
          case 'profile':
            this.#voice.setProfile(msg.profile);
            break;
          case 'bloom':
            if (isMusicBloomKind(msg.kind)) {
              this.#voice.triggerBloom(msg.kind, msg.opts);
            }
            break;
          case 'reset':
            this.#voice.reset();
            break;
          case 'stats':
            try {
              this.port.postMessage({
                type: 'stats',
                id: msg.id,
                blocks: this.#blocks,
                active: this.#voice.isActive,
              });
            } catch {
              // Ignore postMessage failures if the host port closed concurrently.
            }
            break;
          case 'stop':
            this.#stopped = true;
            this.#voice.reset();
            break;
        }
      };
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.#stopped) return false;
    if (!Array.isArray(outputs) || outputs.length === 0) return true;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const ch0 = out[0];
    if (!ch0) return true;
    const ch1 = out[1] ?? ch0;
    this.#voice.render(ch0, ch1);
    for (let c = 2; c < out.length; c++) {
      out[c]?.set(ch0);
    }
    this.#blocks++;
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(MUSIC_PROCESSOR_NAME, AmbientMusicProcessor);
}
