// Narrow static re-export shim so `stings-boot.ts` does not defeat `@arcward/audio`
// tree-shaking via dynamic namespace `import('@arcward/audio')` (#4765).
export { createStingPlayer, formatStingCaption } from '@arcward/audio';

import type { HarmonicStingParams } from './moments.ts';

/** Schedules a whisper-quiet 2.2 s dual-sine harmonic breath and returns an idempotent stop handle. */
export function scheduleHarmonicBreath(
  ctx: AudioContext,
  params: HarmonicStingParams,
  effectsGain: number,
  monoAudio: boolean,
  onClear: (fn: () => void) => void,
): () => void {
  const t0 = ctx.currentTime;
  const dur = 2.2;
  const peak = Math.min(0.03, params.gainScale * effectsGain);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(peak, t0 + 0.45);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  const oscA = ctx.createOscillator();
  const oscB = ctx.createOscillator();
  const subGain = ctx.createGain();
  oscA.type = 'sine';
  oscB.type = 'sine';
  oscA.frequency.setValueAtTime(params.frequencyHz, t0);
  oscB.frequency.setValueAtTime(params.overtoneHz, t0);
  subGain.gain.setValueAtTime(0.22, t0);
  oscA.connect(env);
  oscB.connect(subGain);
  subGain.connect(env);
  let panner: StereoPannerNode | null = null;
  if (!monoAudio && typeof ctx.createStereoPanner === 'function') {
    panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(params.pan, t0);
    env.connect(panner);
    panner.connect(ctx.destination);
  } else {
    env.connect(ctx.destination);
  }
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    onClear(cleanup);
    try {
      oscA.stop();
      oscB.stop();
    } catch {}
    try {
      oscA.disconnect();
      oscB.disconnect();
      subGain.disconnect();
      env.disconnect();
      panner?.disconnect();
    } catch {}
  };
  oscA.onended = cleanup;
  oscA.start(t0);
  oscB.start(t0);
  oscA.stop(t0 + dur + 0.04);
  oscB.stop(t0 + dur + 0.04);
  return cleanup;
}
