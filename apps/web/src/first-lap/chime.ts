// The completion chime (#4929): three soft rising notes. Honours the page's mute switch and
// costs nothing until a lap is finished. The completion card is the visible equivalent.
import { AUDIO_MUTE_STORAGE_KEY } from '../audio/a11y-bridge.ts';
import { getAudioContextCtor } from '../audio/gesture-unlock.ts';

const NOTES_HZ = [523.25, 659.25, 783.99];
const NOTE_GAP_S = 0.16;
const PEAK_GAIN = 0.12;

export function lapChimeMuted(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(AUDIO_MUTE_STORAGE_KEY) === 'muted';
  } catch {
    return false;
  }
}

/** Plays the chime. Returns false when muted or when audio is not available. */
export function playLapChime(
  storage: Pick<Storage, 'getItem'> | null | undefined = globalThis.localStorage,
): boolean {
  if (lapChimeMuted(storage)) return false;
  const Ctor = getAudioContextCtor();
  if (!Ctor) return false;
  try {
    const ctx = new Ctor();
    const t0 = ctx.currentTime + 0.02;
    NOTES_HZ.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      const start = t0 + i * NOTE_GAP_S;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(PEAK_GAIN, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 1);
    });
    const end = (NOTES_HZ.length - 1) * NOTE_GAP_S + 1.2;
    setTimeout(() => void ctx.close().catch(() => undefined), end * 1000);
    return true;
  } catch {
    return false;
  }
}
