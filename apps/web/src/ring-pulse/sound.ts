// The ring pulse's sound (design 82): a soft swell as the light leaves, one bell where the halves
// meet, and a chord when they come home. Honours the page's mute switch. The captions say the same.
import { RING_PULSE_MEET_AT } from '@arcward/render';
import { AUDIO_MUTE_STORAGE_KEY } from '../audio/a11y-bridge.ts';
import { getAudioContextCtor } from '../audio/gesture-unlock.ts';

const PEAK_GAIN = 0.07;
const ROOT_HZ = 110;

function muted(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(AUDIO_MUTE_STORAGE_KEY) === 'muted';
  } catch {
    return false;
  }
}

function note(ctx: AudioContext, hz: number, at: number, attackS: number, lengthS: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(PEAK_GAIN, at + attackS);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + lengthS);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + lengthS + 0.1);
}

/** Plays the sound of one trip. Returns a function that stops it. */
export function playPulseSound(
  playS: number,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): () => void {
  const Ctor = muted(storage) ? undefined : getAudioContextCtor();
  if (!Ctor) return () => {};
  let ctx: AudioContext;
  try {
    ctx = new Ctor();
  } catch {
    return () => {};
  }
  const t0 = ctx.currentTime + 0.03;
  // Leaving: a low fifth that swells and falls away.
  note(ctx, ROOT_HZ, t0, 0.4, 6);
  note(ctx, ROOT_HZ * 1.5, t0 + 0.12, 0.6, 5);
  // Meeting overhead: one high bell, very far off.
  note(ctx, ROOT_HZ * 8, t0 + playS * RING_PULSE_MEET_AT, 0.01, 3);
  // Home: the fifth again, with the octave and the third that were missing.
  [1, 1.5, 2, 2.5, 4].forEach((ratio, i) => {
    note(ctx, ROOT_HZ * ratio, t0 + playS + i * 0.07, 0.03, 5);
  });

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    void ctx.close().catch(() => undefined);
  };
  const timer = setTimeout(close, (playS + 6) * 1000);
  return close;
}
