// The player's own pose as others should see it. The view gives where the eye is, at one moment.
// An avatar stands on its feet and needs a speed to walk with, so both are worked out here.
import { deltaPosS, type RingPos } from '@arcward/core';
import { EYE_HEIGHT_M } from '@arcward/sim';
import type { LocalExplorerSample } from './client.ts';
import type { PresenceEmote } from './wire.ts';

/** Two reads closer than this give too rough a speed; the last speed stands. */
const MIN_STEP_MS = 40;
/** After a gap this long, or faster than this, the player was moved, not moving. */
const MAX_STEP_MS = 1_000;
const MAX_SPEED_MPS = 5_000;

export class LocalPose {
  #pos: RingPos | null = null;
  #atMs = 0;
  #vel: readonly [number, number, number] = [0, 0, 0];
  #emote: PresenceEmote = 'none';
  #emoteUntilMs = 0;

  setEmote(emote: PresenceEmote, untilMs: number): void {
    this.#emote = emote;
    this.#emoteUntilMs = untilMs;
  }

  /**
   * `eye` is the view's pose, or a mounted craft's own (`readAppSample` has taken off its
   * cockpit height). Gives back the pose of the avatar.
   */
  sample(eye: LocalExplorerSample, nowMs: number, circumferenceM: number): LocalExplorerSample {
    const inCraft = eye.mode === 'flycycle' || eye.mode === 'ship';
    const pos = { ...eye.pos, h: eye.pos.h - (inCraft ? 0 : EYE_HEIGHT_M) };
    this.#step(pos, nowMs, circumferenceM);
    const [vx, vy, vz] = this.#vel;
    const emote = nowMs < this.#emoteUntilMs ? this.#emote : 'none';
    return { ...eye, pos, vx, vy, vz, emote };
  }

  #step(pos: RingPos, nowMs: number, circumferenceM: number): void {
    const before = this.#pos;
    const dtMs = nowMs - this.#atMs;
    if (before && dtMs >= 0 && dtMs < MIN_STEP_MS) return;
    this.#pos = pos;
    this.#atMs = nowMs;
    this.#vel = [0, 0, 0];
    if (!before || !(dtMs > 0) || dtMs > MAX_STEP_MS || !(circumferenceM > 0)) return;
    const perS = 1_000 / dtMs;
    const vs = deltaPosS(before, pos, circumferenceM) * perS;
    const vu = (pos.u - before.u) * perS;
    const vh = (pos.h - before.h) * perS;
    if (Math.hypot(vs, vu, vh) <= MAX_SPEED_MPS) this.#vel = [vs, vu, vh];
  }
}
