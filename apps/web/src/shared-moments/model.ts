// What happens between people who are near each other in a shared world: a wave seen, a wave
// returned, a dawn watched together. Pure state, no DOM: `boot.ts` feeds it and shows it.
// Design: docs/design/79-moments-with-friends.md.
import type { PresenceEmote } from '../live-presence/wire.ts';

/** Near enough to see an arm wave (the 3D suits end at 120 m). */
export const WAVE_RANGE_M = 120;
/** Far enough that only a light shows. */
export const COMPANY_RANGE_M = 1_000;
/**
 * Dawn crosses the smallest ring at about 7 m/s, so people this close see it within half a
 * minute of each other there, and within moments anywhere else.
 */
export const DAWN_RANGE_M = 200;
/** How long before dawn the countdown appears. */
export const DAWN_NOTICE_S = 120;
export const WAVE_MS = 3_000;
export const LIGHT_MS = 8_000;
/** Two waves this close together are a greeting. */
const GREETING_WINDOW_MS = 12_000;
const DAWN_LINE_MS = 10_000;
const WAVE_LINE_MS = 5_000;
const ARRIVAL_LINE_MS = 6_000;
/** Someone who comes back within this time is not announced again. */
const ARRIVAL_AGAIN_MS = 5 * 60_000;
/** A dawn is caught only while the ring's clock runs through it, not after a hidden tab. */
const DAWN_CATCH_S = 5;

export type LocalGesture = 'wave' | 'beacon';

export interface MomentPeer {
  readonly id: number;
  readonly distanceM: number;
  readonly emote: PresenceEmote;
}

export interface MomentInput {
  readonly nowMs: number;
  /** Ring time now, seconds. `null` when it is not known. */
  readonly ringS: number | null;
  /** The next dawn where the player stands, in ring seconds. `null` when the ring has none. */
  readonly nextDawnS: number | null;
  /** The player is looking at another time of day, so there is no shared sky to speak of. */
  readonly previewing: boolean;
  /** Others can see the player. */
  readonly visible: boolean;
  /** The other people in reach (not AI agents). */
  readonly peers: readonly MomentPeer[];
}

export interface MomentView {
  readonly line: string;
  readonly canWave: boolean;
  readonly canLight: boolean;
}

export interface MomentStep extends MomentView {
  /** The dawn has just come up on company: everyone holds up a light. */
  readonly raiseLight: boolean;
}

export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export class SharedMoments {
  #line = '';
  #lineUntilMs = 0;
  #nextDawnS: number | null = null;
  #wavedAtMs = Number.NEGATIVE_INFINITY;
  readonly #emotes = new Map<number, PresenceEmote>();
  readonly #wavedToUsAtMs = new Map<number, number>();
  readonly #seenAtMs = new Map<number, number>();

  /** The player made a gesture. */
  gesture(kind: LocalGesture, nowMs: number): void {
    if (kind === 'beacon') {
      this.#say('You hold up a light.', nowMs, WAVE_LINE_MS);
      return;
    }
    this.#wavedAtMs = nowMs;
    const returned = [...this.#wavedToUsAtMs.values()].some(
      (at) => nowMs - at <= GREETING_WINDOW_MS,
    );
    this.#say(returned ? 'You wave back.' : 'You wave.', nowMs, WAVE_LINE_MS);
  }

  /** Another ring, or presence started again: nobody here has been met yet. */
  reset(): void {
    this.#line = '';
    this.#lineUntilMs = 0;
    this.#nextDawnS = null;
    this.#wavedAtMs = Number.NEGATIVE_INFINITY;
    this.#emotes.clear();
    this.#wavedToUsAtMs.clear();
    this.#seenAtMs.clear();
  }

  step(input: MomentInput): MomentStep {
    const { nowMs, peers } = input;
    const near = peers.filter((p) => p.distanceM <= WAVE_RANGE_M);
    this.#notice(near, nowMs);
    this.#readWaves(peers, nowMs);
    const dawnCompany = peers.filter((p) => p.distanceM <= DAWN_RANGE_M).length;
    const dawnNow = this.#dawnPassed(input) && dawnCompany > 0 && !input.previewing;
    if (dawnNow) this.#say('Dawn. You are watching it together.', nowMs, DAWN_LINE_MS);

    let line = nowMs < this.#lineUntilMs ? this.#line : '';
    if (!line && dawnCompany > 0 && !input.previewing) {
      const waitS =
        input.ringS === null || input.nextDawnS === null ? Infinity : input.nextDawnS - input.ringS;
      if (waitS > 0 && waitS <= DAWN_NOTICE_S) {
        line = `Dawn reaches you ${dawnCompany === 1 ? 'both' : 'all'} in ${formatCountdown(waitS)}`;
      }
    }
    return {
      line,
      canWave: input.visible && near.length > 0,
      canLight: input.visible && peers.some((p) => p.distanceM <= COMPANY_RANGE_M),
      raiseLight: dawnNow && input.visible,
    };
  }

  #say(line: string, nowMs: number, forMs: number): void {
    this.#line = line;
    this.#lineUntilMs = nowMs + forMs;
  }

  #notice(near: readonly MomentPeer[], nowMs: number): void {
    let arrived = 0;
    for (const p of near) {
      const seen = this.#seenAtMs.get(p.id);
      if (seen === undefined || nowMs - seen > ARRIVAL_AGAIN_MS) arrived++;
      this.#seenAtMs.set(p.id, nowMs);
    }
    if (arrived === 0 || nowMs < this.#lineUntilMs) return;
    this.#say(
      arrived === 1 ? 'Another explorer is here.' : 'Other explorers are here.',
      nowMs,
      ARRIVAL_LINE_MS,
    );
  }

  #readWaves(peers: readonly MomentPeer[], nowMs: number): void {
    for (const p of peers) {
      const before = this.#emotes.get(p.id) ?? 'none';
      this.#emotes.set(p.id, p.emote);
      if (p.emote === before || p.distanceM > COMPANY_RANGE_M) continue;
      if (p.emote !== 'wave') continue;
      this.#wavedToUsAtMs.set(p.id, nowMs);
      const answered = nowMs - this.#wavedAtMs <= GREETING_WINDOW_MS;
      this.#say(
        answered ? 'You waved to each other.' : 'Someone is waving to you.',
        nowMs,
        WAVE_LINE_MS,
      );
    }
    for (const id of this.#emotes.keys()) {
      if (peers.some((p) => p.id === id)) continue;
      this.#emotes.delete(id);
      this.#wavedToUsAtMs.delete(id);
    }
  }

  /** True once, when the ring's clock runs through the dawn it was waiting for. */
  #dawnPassed(input: MomentInput): boolean {
    const before = this.#nextDawnS;
    this.#nextDawnS = input.nextDawnS;
    if (before === null || input.nextDawnS === null || input.ringS === null) return false;
    // Past a dawn, the next one is a whole day away. Walking moves it only a little.
    const movedOn = input.nextDawnS - before > DAWN_CATCH_S * 2;
    return movedOn && Math.abs(input.ringS - before) <= DAWN_CATCH_S;
  }
}
