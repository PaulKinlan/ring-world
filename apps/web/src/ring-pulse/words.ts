// What the ring pulse says (design 82). Pure.
import { RING_PULSE_MEET_AT, type RingPulseTiming } from '@arcward/render';

const count = (n: number): string =>
  Number(n.toPrecision(n >= 1000 ? 3 : 2)).toLocaleString('en-GB', { maximumFractionDigits: 6 });

/** How long light really takes, in words: "0.1 seconds", "39 seconds", "53 minutes". */
export function lightLapWords(realS: number): string {
  if (realS < 90) {
    const n = count(realS);
    return `${n} ${n === '1' ? 'second' : 'seconds'}`;
  }
  return `${count(realS / 60)} minutes`;
}

/** Says when the trip is not shown at its true speed. */
export function speedWords({ realS, playS }: RingPulseTiming): string {
  const slower = playS / realS;
  if (slower > 1.05) return `Slowed ${count(slower)} times so you can watch.`;
  if (slower < 0.95) return `Sped up ${count(1 / slower)} times so you can watch.`;
  return 'Shown at its true speed.';
}

export interface PulseLine {
  /** Seconds after the light leaves. */
  readonly atS: number;
  readonly forS: number;
  readonly text: string;
}

/** The three captions of one trip. */
export function pulseLines(timing: RingPulseTiming, radiusM: number): readonly PulseLine[] {
  const lap = lightLapWords(timing.realS);
  const acrossKm = count((2 * radiusM) / 1000);
  return [
    {
      atS: 0.6,
      forS: 9,
      text: `Light goes right round this ring in ${lap}. ${speedWords(timing)}`,
    },
    {
      atS: timing.playS * RING_PULSE_MEET_AT,
      forS: Math.min(4.5, timing.playS * (1 - RING_PULSE_MEET_AT) - 0.4),
      text: `The two halves meet, ${acrossKm} km above you.`,
    },
    { atS: timing.playS, forS: 5, text: 'And home.' },
  ];
}
