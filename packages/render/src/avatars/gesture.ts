// What an explorer does with one arm: a wave, or a light held up. The arm rises and
// falls over a fraction of a second, so a gesture never pops on or off between two frames.

export type AvatarGesture = 'wave' | 'light';

/** Seconds the arm takes to go all the way up or down. */
export const GESTURE_RAISE_S = 0.35;
/** A frame longer than this (a stall, or the clock being set) moves the arm only this far. */
const MAX_STEP_S = 0.1;
/** Keeps the raise below 1, so it fits in the fraction of the packed value. */
const RAISE_PACK = 0.9;

const CODE: Readonly<Record<AvatarGesture, number>> = { wave: 1, light: 2 };

/**
 * One float for the shader: whether the avatar is an agent (0 or 1), plus twice the gesture
 * code, plus the raise in the fraction. `explorer-suit.wgsl` reads it back in `suitArm`.
 */
export function packSuitActor(isAgent: boolean, code: number, raise: number): number {
  return (isAgent ? 1 : 0) + code * 2 + Math.min(1, Math.max(0, raise)) * RAISE_PACK;
}

interface Arm {
  code: number;
  raise: number;
  /** Drawn since the last `begin`. */
  seen: boolean;
}

export class GestureEase {
  readonly #arms = new Map<string, Arm>();
  #lastS = Number.NaN;
  #stepS = 0;

  /** Call before the avatars of a frame. A second call at the same time changes nothing. */
  begin(timeS: number): void {
    const dt = timeS - this.#lastS;
    this.#stepS = dt > 0 ? Math.min(dt, MAX_STEP_S) : 0;
    this.#lastS = timeS;
    for (const [id, arm] of this.#arms) {
      if (!arm.seen || arm.code === 0) this.#arms.delete(id);
      arm.seen = false;
    }
  }

  /** The packed value for one avatar. With reduced motion the arm is simply up or down. */
  next(
    id: string,
    isAgent: boolean,
    gesture: AvatarGesture | undefined,
    reducedMotion: boolean,
  ): number {
    const want = gesture ? (CODE[gesture] ?? 0) : 0;
    let arm = this.#arms.get(id);
    if (!arm) {
      if (want === 0) return isAgent ? 1 : 0;
      arm = { code: want, raise: 0, seen: true };
      this.#arms.set(id, arm);
    }
    arm.seen = true;
    // On the way down the arm keeps the gesture it had.
    if (want !== 0) arm.code = want;
    const step = this.#stepS / GESTURE_RAISE_S;
    arm.raise = reducedMotion
      ? want === 0
        ? 0
        : 1
      : Math.min(1, Math.max(0, arm.raise + (want === 0 ? -step : step)));
    if (arm.raise <= 0 && want === 0) arm.code = 0;
    return packSuitActor(isAgent, arm.code, arm.raise);
  }
}
