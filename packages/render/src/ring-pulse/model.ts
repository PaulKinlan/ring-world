// When a flash of light that runs round the ring is seen from the place it left. Pure maths, no GPU.
//
// The light runs along the floor at speed c, so it is at angle theta after R*theta/c. What you see
// is later by the time that light needs to come straight back across the ring, 2R*sin(theta/2)/c.
// Divided by one lap (2*pi*R/c) that is the fraction below. Two things fall out of it: the two
// fronts meet overhead not at half time but at 0.82, and the second half seems to rush home.

/** How long light needs to go once round, seconds. */
export const SPEED_OF_LIGHT_MPS = 299_792_458;
/** The shortest and longest a trip is shown for. Between them it runs at its true speed. */
export const RING_PULSE_MIN_PLAY_S = 30;
export const RING_PULSE_MAX_PLAY_S = 60;

/** The fraction of the trip at which the front is seen `thetaRad` round the ring (0 to 2 pi). */
export function ringPulseSeenAt(thetaRad: number): number {
  const t = Math.min(2 * Math.PI, Math.max(0, thetaRad));
  return t / (2 * Math.PI) + Math.sin(t / 2) / Math.PI;
}

/** The fraction of the trip at which the two fronts meet on the far side. */
export const RING_PULSE_MEET_AT = ringPulseSeenAt(Math.PI);

export interface RingPulseTiming {
  /** What light really needs, seconds. */
  readonly realS: number;
  /** How long it is shown for, seconds. */
  readonly playS: number;
}

/** Null when the ring has no usable size. */
export function ringPulseTiming(circumferenceM: number): RingPulseTiming | null {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  const realS = circumferenceM / SPEED_OF_LIGHT_MPS;
  return {
    realS,
    playS: Math.min(RING_PULSE_MAX_PLAY_S, Math.max(RING_PULSE_MIN_PLAY_S, realS)),
  };
}
