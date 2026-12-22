// When to offer a fire: once a day at most, to someone who has been playing a while and has stopped to look around. Pure: the caller passes time and what it sees.

const DAY_MS = 86_400_000;
export const OFFER_AFTER_PLAY_MS = 6 * 60_000;
export const OFFER_STILL_MS = 4_000;
/** Shorter than a day, so an offer at nine one evening does not rule out eight the next. */
export const OFFER_EVERY_MS = (20 / 24) * DAY_MS;
/** Standing within this distance between samples is standing still. */
const STILL_M = 0.5;
/** A longer gap between samples (a hidden tab, a sleeping laptop) is not play. */
const MAX_STEP_MS = 5_000;

export interface OfferSample {
  readonly nowMs: number;
  /** Metres moved since the previous sample. */
  readonly movedM: number;
  readonly walking: boolean;
  /** Something else has the player's attention: a dialog, another prompt, the clean view. */
  readonly busy: boolean;
}

export class OfferTiming {
  #lastMs: number | undefined;
  #playedMs = 0;
  #stillMs = 0;
  #done = false;

  /** The moment was right but the place was not (water ahead): wait for another. */
  retry(): void {
    this.#done = false;
    this.#stillMs = 0;
  }

  /** True once per page load, at the moment to make the offer. */
  sample(s: OfferSample, lastOfferMs: number): boolean {
    const step = this.#lastMs === undefined ? 0 : s.nowMs - this.#lastMs;
    this.#lastMs = s.nowMs;
    if (this.#done || step < 0 || step > MAX_STEP_MS) return false;
    this.#playedMs += step;
    this.#stillMs = s.movedM <= STILL_M && s.walking && !s.busy ? this.#stillMs + step : 0;
    if (this.#playedMs < OFFER_AFTER_PLAY_MS || this.#stillMs < OFFER_STILL_MS) return false;
    if (s.nowMs - lastOfferMs < OFFER_EVERY_MS) return false;
    this.#done = true;
    return true;
  }
}
