// Lightweight Web Audio procedural Acoustic Postcard soundscape for Non-WebGPU Preview Mode.
// Zero AudioWorklet / zero COOP-COEP / zero external asset fetches required.
import { floorMod, type RingSpec } from '@arcward/core';

export interface PreviewAcousticPlayer {
  readonly playing: boolean;
  start(): Promise<boolean>;
  stop(): void;
  setDayFraction(dayFraction: number): void;
  dispose(): void;
}

export interface PreviewAcousticOptions {
  readonly createContext?: () => AudioContext | null;
}

interface GlobalAudioHost {
  AudioContext?: new () => AudioContext;
  webkitAudioContext?: new () => AudioContext;
}

function seedFromRing(spec: RingSpec | null | undefined): number {
  if (spec && typeof spec === 'object' && !Array.isArray(spec) && typeof spec.seed === 'bigint') {
    return Number(spec.seed & 0xffffffffn) >>> 0;
  }
  return 0x51a7c3d1;
}

function defaultCreateContext(): AudioContext | null {
  const g = globalThis as unknown as GlobalAudioHost;
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Builds a gentle, peak-limited (`<= 0.22`) ring-seeded ambient wind + harmonic drone soundscape
 * using only core Web Audio nodes so it plays on any browser (including Safari/Firefox/mobile webviews).
 */
export function createPreviewAcousticPlayer(
  spec: RingSpec,
  opts: PreviewAcousticOptions = {},
): PreviewAcousticPlayer {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const safeOpts: PreviewAcousticOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const density = safeSpec?.atmosphere?.density;
  const isVacuum = typeof density !== 'number' || !Number.isFinite(density) || density <= 0.02;
  const seed = seedFromRing(safeSpec);
  // Pentatonic tonic frequency derived deterministically from ring seed (130..240 Hz).
  const baseHz = 130 + ((seed % 110) as number);

  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let filter: BiquadFilterNode | null = null;
  let droneGain: GainNode | null = null;
  let noiseSrc: AudioBufferSourceNode | null = null;
  let oscA: OscillatorNode | null = null;
  let oscB: OscillatorNode | null = null;
  let playing = false;
  let disposed = false;
  let startGeneration = 0;
  let startInFlight: Promise<boolean> | null = null;
  let dayFrac = 0.38;

  const updateFilter = (): void => {
    if (!filter || !ctx) return;
    // Brighter wind cutoff around midday, warmer hush at night.
    const sun = 0.5 - 0.5 * Math.cos(dayFrac * Math.PI * 2);
    const hz = isVacuum ? 140 + sun * 90 : 320 + sun * 680;
    try {
      if (typeof filter.frequency.setTargetAtTime === 'function') {
        filter.frequency.setTargetAtTime(hz, ctx.currentTime, 0.25);
      } else {
        filter.frequency.value = hz;
      }
    } catch {
      // Ignore AudioParam errors on closed context.
    }
  };

  const teardownNodes = (): void => {
    const stoppable = [noiseSrc, oscA, oscB];
    for (const s of stoppable) {
      if (!s) continue;
      try {
        s.stop();
      } catch {
        // Ignore already-stopped source.
      }
      try {
        s.disconnect();
      } catch {
        // Ignore already-disconnected source.
      }
    }
    for (const n of [droneGain, filter, master]) {
      if (!n) continue;
      try {
        n.disconnect();
      } catch {
        // Ignore already-disconnected node.
      }
    }
    noiseSrc = null;
    oscA = null;
    oscB = null;
    droneGain = null;
    filter = null;
    master = null;
  };

  return {
    get playing(): boolean {
      return playing;
    },

    async start(): Promise<boolean> {
      if (disposed) return false;
      if (playing) return true;
      if (startInFlight) return startInFlight;

      const gen = ++startGeneration;
      const run = (async (): Promise<boolean> => {
        if (!ctx || ctx.state === 'closed') {
          try {
            ctx =
              typeof safeOpts.createContext === 'function'
                ? safeOpts.createContext()
                : defaultCreateContext();
          } catch {
            ctx = null;
          }
        }
        if (!ctx || disposed || gen !== startGeneration) return false;

        try {
          if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
            await ctx.resume();
          }
          if (disposed || gen !== startGeneration || !ctx || ctx.state === 'closed') return false;
          master = ctx.createGain();
          master.gain.value = 0.0001;
          master.connect(ctx.destination);

          filter = ctx.createBiquadFilter();
          filter.type = 'lowpass';
          filter.Q.value = isVacuum ? 2.2 : 0.9;
          filter.connect(master);

          // 2-second deterministic pink-ish wind noise loop (zero allocations after start).
          if (
            typeof ctx.createBuffer === 'function' &&
            typeof ctx.createBufferSource === 'function'
          ) {
            const rawSr =
              typeof ctx.sampleRate === 'number' && Number.isFinite(ctx.sampleRate)
                ? ctx.sampleRate
                : 44_100;
            const sampleRate = Math.max(8_000, Math.min(192_000, rawSr));
            const len = Math.max(1, Math.min(Math.floor(sampleRate * 2), 96_000));
            const buf = ctx.createBuffer(1, len, sampleRate);
            const ch = buf.getChannelData(0);
            let rng = seed || 1;
            let b0 = 0;
            let b1 = 0;
            for (let i = 0; i < len; i++) {
              rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
              const white = (rng / 2_147_483_648 - 1) * 0.35;
              b0 = 0.99 * b0 + white * 0.06;
              b1 = 0.96 * b1 + white * 0.14;
              ch[i] = isVacuum ? b0 * 0.25 : (b0 + b1) * 0.7;
            }
            noiseSrc = ctx.createBufferSource();
            noiseSrc.buffer = buf;
            noiseSrc.loop = true;
            noiseSrc.connect(filter);
            noiseSrc.start();
          }

          // Gentle fifth harmonic drone derived from ring seed.
          if (typeof ctx.createOscillator === 'function') {
            droneGain = ctx.createGain();
            droneGain.gain.value = isVacuum ? 0.18 : 0.1;
            droneGain.connect(filter);

            oscA = ctx.createOscillator();
            oscA.type = 'sine';
            oscA.frequency.value = baseHz;
            oscA.connect(droneGain);
            oscA.start();

            oscB = ctx.createOscillator();
            oscB.type = 'triangle';
            oscB.frequency.value = baseHz * 1.5;
            oscB.connect(droneGain);
            oscB.start();
          }

          updateFilter();
          if (typeof master.gain.setTargetAtTime === 'function') {
            master.gain.setTargetAtTime(0.22, ctx.currentTime, 0.35);
          } else {
            master.gain.value = 0.22;
          }
          playing = true;
          return true;
        } catch {
          teardownNodes();
          playing = false;
          return false;
        } finally {
          if (gen === startGeneration) startInFlight = null;
        }
      })();
      startInFlight = run;
      return run;
    },

    stop(): void {
      startGeneration++;
      startInFlight = null;
      if (!playing) {
        teardownNodes();
        return;
      }
      playing = false;
      teardownNodes();
    },

    setDayFraction(dayFraction: number): void {
      if (typeof dayFraction !== 'number' || !Number.isFinite(dayFraction)) return;
      dayFrac =
        dayFraction >= 0 && dayFraction < 1
          ? dayFraction === 0
            ? 0
            : dayFraction
          : floorMod(dayFraction, 1);
      updateFilter();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      startGeneration++;
      startInFlight = null;
      playing = false;
      teardownNodes();
      if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
        try {
          void Promise.resolve(ctx.close()).catch(() => {});
        } catch {
          // Ignore close errors during teardown.
        }
      }
      ctx = null;
    },
  };
}
