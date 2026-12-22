// Pure CPU math, smooth interpolation buffer, and zero-allocation packing for the 3D Instanced
// Remote Explorer & AI-Agent Avatar Pass (`?flags=explorer-avatars`, order 349, Phase 2 Render).
// Zero GPU API dependencies.
import { absS, deltaPosS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import type { AvatarGesture } from './gesture.ts';

export const EXPLORER_AVATARS_FLAG = 'explorer-avatars';
export const EXPLORER_AVATARS_PASS_ORDER = PASS_ORDER.clouds + 39; // 349, < PASS_ORDER.resolve (800)

/** Hue-preserving HDR ceiling for additive explorer & AI-Agent avatar silhouettes/emblems. */
export const AVATAR_HDR_CAP = 2.4;

/** O'Neill Option B glass-bay seam clearance (fraction of cylinder circumference). */
export const AVATAR_ONEILL_SEAM_MARGIN = 0.015;

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

/**
 * Returns the O'Neill Option B glass/land band pair count for `ring`, normalizing defaulted
 * `oneill-banded-v1` closed cylinders (omitted/non-finite `bands`) to `3` pairs (`3L + 3W`),
 * while keeping open rings and Option A (`bands <= 1`) at `0`.
 */
export function avatarOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || typeof ring !== 'object') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  if (
    ring.ends === 'caps' &&
    ring.generator === 'oneill-banded-v1' &&
    (ring.bands === undefined || !Number.isFinite(ring.bands))
  ) {
    return 3;
  }
  return 0;
}

/**
 * Returns `true` when `pos` falls within an O'Neill Option B transparent glass bay (normalizing
 * explicit even `6`, odd `3`, and defaulted `oneill-banded-v1` omitted/non-finite `bands`,
 * multi-tile `absS(pos)` + `floorMod` safe, with `AVATAR_ONEILL_SEAM_MARGIN` clearance).
 */
export function isAvatarPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
): boolean {
  if (!ring || typeof ring !== 'object') return false;
  const explicitPairs = windowBandPairCount(ring);
  const pairs = avatarOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const rawS = absS(pos);
  if (!Number.isFinite(rawS)) return false;
  const effectiveRing = explicitPairs > 0 ? ring : DEFAULT_BANDED_STRIP;
  const uNorm = floorMod(rawS, circ) / circ;
  return (
    isOneillWindowStrip(effectiveRing, uNorm) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm - AVATAR_ONEILL_SEAM_MARGIN, 1)) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm + AVATAR_ONEILL_SEAM_MARGIN, 1))
  );
}

/** Explorers are 3D suits up to here, and flat silhouettes beyond. */
export const AVATAR_3D_MAX_DIST_M = 120;
export const AVATAR_MAX_COUNT = 64;
/** Each avatar emits 1 body instance, and up to 1 above it: an agent's emblem or a human's light. */
export const AVATAR_MAX_INSTANCES = AVATAR_MAX_COUNT * 2;

export const AVATAR_UNIFORM_FLOATS = 16; // 4 x vec4<f32> = 64 bytes
export const AVATAR_UNIFORM_BYTES = AVATAR_UNIFORM_FLOATS * 4;
export const AVATAR_INSTANCE_FLOATS = 12; // 3 x vec4<f32> = 48 bytes
export const AVATAR_STORAGE_FLOATS = AVATAR_MAX_INSTANCES * AVATAR_INSTANCE_FLOATS;
export const AVATAR_STORAGE_BYTES = AVATAR_STORAGE_FLOATS * 4;

/** Calm pulse frequency for AI-Agent emblem halo (WCAG 2.2 SC 2.3.1: <= 0.35 Hz). */
export const AVATAR_PULSE_HZ = 0.3;

export type AvatarActorKind = 'human' | 'agent';
export type AvatarForm = 'explorer' | 'flycycle' | 'ship';

export interface AvatarRenderInput {
  readonly ownedByLocal?: boolean;
  readonly id: string;
  readonly actorKind: AvatarActorKind;
  readonly form: AvatarForm;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly pitchRad?: number;
  readonly velS?: number;
  readonly velU?: number;
  readonly velH?: number;
  /** Optional deterministic hue seed in `[0, 1]`. */
  readonly accentHue?: number;
  /** A raised arm: waving, or holding up a light. */
  readonly gesture?: AvatarGesture;
}

export type AvatarSkipReason = 'ok' | 'empty' | 'filtered' | 'invalid';

export interface AvatarPackResult {
  readonly instances: number;
  readonly humanCount: number;
  readonly agentCount: number;
  readonly agentEmblems: number;
  readonly reason: AvatarSkipReason;
}

const TWO_PI = Math.PI * 2;
const FORM_MODE: Readonly<Record<AvatarForm, number>> = {
  explorer: 0,
  flycycle: 1,
  ship: 2,
};

function isValidPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function wrapAngleRad(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let r = a % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  if (r < -Math.PI) r += TWO_PI;
  return r;
}

function lerpAngleRad(from: number, to: number, t: number): number {
  const diff = wrapAngleRad(to - from);
  return wrapAngleRad(from + diff * t);
}

function hashHue01(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

function formScaleM(form: AvatarForm): number {
  if (form === 'ship') return 7.5;
  if (form === 'flycycle') return 3.2;
  return 1.85;
}

function emblemLiftM(form: AvatarForm): number {
  if (form === 'ship') return 6.2;
  if (form === 'flycycle') return 3.2;
  return 2.65;
}

/** Just above a raised hand, or above the hull of a craft. */
function gestureLightLiftM(form: AvatarForm): number {
  return form === 'explorer' ? 2.2 : emblemLiftM(form);
}

const GESTURE_LIGHT_SCALE_M = 0.9;

interface InterpolatedTrack {
  id: string;
  actorKind: AvatarActorKind;
  form: AvatarForm;
  prevPos: RingPos;
  targetPos: RingPos;
  prevYaw: number;
  targetYaw: number;
  prevPitch: number;
  targetPitch: number;
  velS: number;
  velU: number;
  velH: number;
  accentHue: number;
  prevTimeS: number;
  targetTimeS: number;
  lastSeenS: number;
}

export interface AvatarInterpolatorOptions {
  /** Smoothing horizon in seconds between sparse remote pose packets (default `0.15 s`). */
  readonly interpWindowS?: number;
  /** Snap immediately instead of interpolating across jumps larger than this distance (default `500 m`). */
  readonly teleportSnapM?: number;
  /** Evict tracks not updated for this duration (default `10 s`). */
  readonly staleTimeoutS?: number;
  /** Maximum tracked remote actors (default `AVATAR_MAX_COUNT = 64`). */
  readonly maxTracks?: number;
}

/**
 * Smooth wrap-safe remote avatar pose interpolator across sparse network ticks (`5–10 Hz`).
 * Handles circumferential `s = 0` wrap seams via `deltaPosS`, snaps across teleports, prunes
 * stale peers, and enforces client-side `hideAgents` filtering.
 */
export class AvatarInterpolator {
  readonly #tracks = new Map<string, InterpolatedTrack>();
  readonly #interpWindowS: number;
  readonly #teleportSnapM: number;
  readonly #staleTimeoutS: number;
  readonly #maxTracks: number;

  constructor(opts: AvatarInterpolatorOptions = {}) {
    this.#interpWindowS = clamp(opts.interpWindowS ?? 0.15, 0.02, 2.0);
    this.#teleportSnapM = clamp(opts.teleportSnapM ?? 500, 10, 1e6);
    this.#staleTimeoutS = clamp(opts.staleTimeoutS ?? 10, 0.5, 120);
    this.#maxTracks = Math.max(
      1,
      Math.min(AVATAR_MAX_COUNT, Math.floor(opts.maxTracks ?? AVATAR_MAX_COUNT)),
    );
  }

  get size(): number {
    return this.#tracks.size;
  }

  clear(): void {
    this.#tracks.clear();
  }

  ingest(
    avatars: readonly AvatarRenderInput[],
    nowS: number,
    ring: Pick<RingSpec, 'circumferenceM'>,
  ): void {
    if (
      !Array.isArray(avatars) ||
      !Number.isFinite(nowS) ||
      !Number.isFinite(ring.circumferenceM) ||
      ring.circumferenceM <= 0
    ) {
      return;
    }
    const C = ring.circumferenceM;

    for (let i = 0; i < avatars.length; i++) {
      const item = avatars[i];
      if (!item || typeof item.id !== 'string' || item.id.length === 0 || !isValidPos(item.pos)) {
        continue;
      }
      const actorKind: AvatarActorKind = item.actorKind === 'agent' ? 'agent' : 'human';
      const form: AvatarForm =
        item.form === 'flycycle' || item.form === 'ship' ? item.form : 'explorer';
      const yaw = wrapAngleRad(item.yawRad);
      const pitch = clamp(item.pitchRad ?? 0, -Math.PI * 0.49, Math.PI * 0.49);
      const velS = Number.isFinite(item.velS) ? (item.velS ?? 0) : 0;
      const velU = Number.isFinite(item.velU) ? (item.velU ?? 0) : 0;
      const velH = Number.isFinite(item.velH) ? (item.velH ?? 0) : 0;
      const hue = Number.isFinite(item.accentHue)
        ? clamp(item.accentHue ?? 0.5, 0, 1)
        : hashHue01(item.id);

      const existing = this.#tracks.get(item.id);
      if (!existing) {
        if (this.#tracks.size >= this.#maxTracks) continue;
        const p: RingPos = { ts0: item.pos.ts0, s: item.pos.s, u: item.pos.u, h: item.pos.h };
        this.#tracks.set(item.id, {
          id: item.id,
          actorKind,
          form,
          prevPos: { ...p },
          targetPos: p,
          prevYaw: yaw,
          targetYaw: yaw,
          prevPitch: pitch,
          targetPitch: pitch,
          velS,
          velU,
          velH,
          accentHue: hue,
          prevTimeS: nowS,
          targetTimeS: nowS,
          lastSeenS: nowS,
        });
        continue;
      }

      // Compute current interpolated position so new targets blend smoothly without snaps.
      const cur = this.#evalTrackPos(existing, nowS, C);
      const ds = deltaPosS(cur.pos, item.pos, C);
      const du = item.pos.u - cur.pos.u;
      const dh = item.pos.h - cur.pos.h;
      const jumpDist = Math.hypot(ds, du, dh);

      existing.actorKind = actorKind;
      existing.form = form;
      existing.velS = velS;
      existing.velU = velU;
      existing.velH = velH;
      existing.accentHue = hue;
      existing.lastSeenS = nowS;

      if (!Number.isFinite(jumpDist) || jumpDist > this.#teleportSnapM) {
        existing.prevPos = { ts0: item.pos.ts0, s: item.pos.s, u: item.pos.u, h: item.pos.h };
        existing.targetPos = { ts0: item.pos.ts0, s: item.pos.s, u: item.pos.u, h: item.pos.h };
        existing.prevYaw = yaw;
        existing.targetYaw = yaw;
        existing.prevPitch = pitch;
        existing.targetPitch = pitch;
        existing.prevTimeS = nowS;
        existing.targetTimeS = nowS;
      } else {
        existing.prevPos = cur.pos;
        existing.targetPos = { ts0: item.pos.ts0, s: item.pos.s, u: item.pos.u, h: item.pos.h };
        existing.prevYaw = cur.yaw;
        existing.targetYaw = yaw;
        existing.prevPitch = cur.pitch;
        existing.targetPitch = pitch;
        existing.prevTimeS = nowS;
        existing.targetTimeS = nowS + this.#interpWindowS;
      }
    }

    this.prune(nowS);
  }

  prune(nowS: number): void {
    if (!Number.isFinite(nowS)) return;
    for (const [id, track] of this.#tracks) {
      if (nowS - track.lastSeenS > this.#staleTimeoutS || nowS < track.lastSeenS - 60) {
        this.#tracks.delete(id);
      }
    }
  }

  sample(
    nowS: number,
    ring: Pick<RingSpec, 'circumferenceM'>,
    opts: { readonly hideAgents?: boolean } = {},
  ): AvatarRenderInput[] {
    if (
      !Number.isFinite(nowS) ||
      !Number.isFinite(ring.circumferenceM) ||
      ring.circumferenceM <= 0
    ) {
      return [];
    }
    this.prune(nowS);
    const hideAgents = Boolean(opts.hideAgents);
    const C = ring.circumferenceM;
    const out: AvatarRenderInput[] = [];
    for (const track of this.#tracks.values()) {
      if (hideAgents && track.actorKind === 'agent') continue;
      const cur = this.#evalTrackPos(track, nowS, C);
      out.push({
        id: track.id,
        actorKind: track.actorKind,
        form: track.form,
        pos: cur.pos,
        yawRad: cur.yaw,
        pitchRad: cur.pitch,
        velS: track.velS,
        velU: track.velU,
        velH: track.velH,
        accentHue: track.accentHue,
      });
      if (out.length >= this.#maxTracks) break;
    }
    return out;
  }

  #evalTrackPos(
    track: InterpolatedTrack,
    nowS: number,
    circumferenceM: number,
  ): { pos: RingPos; yaw: number; pitch: number } {
    const span = track.targetTimeS - track.prevTimeS;
    const t = span > 1e-4 ? clamp((nowS - track.prevTimeS) / span, 0, 1) : 1;
    // Smoothstep ease-out keeps velocity continuous without overshoot.
    const ease = t * t * (3 - 2 * t);
    const ds = deltaPosS(track.prevPos, track.targetPos, circumferenceM);
    const pos: RingPos = {
      ts0: track.prevPos.ts0,
      s: track.prevPos.s + ds * ease,
      u: track.prevPos.u + (track.targetPos.u - track.prevPos.u) * ease,
      h: track.prevPos.h + (track.targetPos.h - track.prevPos.h) * ease,
    };
    return {
      pos,
      yaw: lerpAngleRad(track.prevYaw, track.targetYaw, ease),
      pitch: track.prevPitch + (track.targetPitch - track.prevPitch) * ease,
    };
  }
}

/**
 * Packs remote human explorers & AI agents into GPU uniform + storage buffers with zero heap
 * allocations. Emits a distinct elevated geometric diamond/halo emblem instance (`mode = 3`) for
 * every visible `actorKind === 'agent'`, and omits agents completely when `hideAgents === true`.
 */
export function packExplorerAvatarsInto(
  uniforms: Float32Array,
  storage: Float32Array,
  avatars: readonly AvatarRenderInput[] | null | undefined,
  ring: RingSpec | null | undefined,
  view: RingPos | null | undefined,
  timeS: number,
  opts: { readonly reducedMotion?: boolean; readonly hideAgents?: boolean } = {},
): AvatarPackResult {
  if (
    !ring ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isValidPos(view) ||
    uniforms.length < AVATAR_UNIFORM_FLOATS ||
    storage.length < AVATAR_STORAGE_FLOATS
  ) {
    return {
      instances: 0,
      humanCount: 0,
      agentCount: 0,
      agentEmblems: 0,
      reason: 'invalid',
    };
  }

  if (!Array.isArray(avatars) || avatars.length === 0) {
    return {
      instances: 0,
      humanCount: 0,
      agentCount: 0,
      agentEmblems: 0,
      reason: 'empty',
    };
  }

  const hideAgents = Boolean(opts.hideAgents);
  const reducedMotion = Boolean(opts.reducedMotion);
  const C = ring.circumferenceM;

  let instCount = 0;
  let humanCount = 0;
  let agentCount = 0;
  let agentEmblems = 0;
  let sawFilteredAgent = false;

  const limit = Math.min(avatars.length, AVATAR_MAX_COUNT);
  for (let i = 0; i < limit && instCount < AVATAR_MAX_INSTANCES; i++) {
    const a = avatars[i];
    if (!a || !isValidPos(a.pos)) continue;

    const isAgent = a.actorKind === 'agent';
    if (isAgent && hideAgents) {
      sawFilteredAgent = true;
      continue;
    }

    const ds = deltaPosS(view, a.pos, C);
    const du = a.pos.u - view.u;
    const h = a.pos.h;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(h)) continue;

    const form: AvatarForm = a.form === 'flycycle' || a.form === 'ship' ? a.form : 'explorer';
    const mode = FORM_MODE[form];
    const scaleM = formScaleM(form);
    const yaw = wrapAngleRad(a.yawRad);
    const pitch = clamp(a.pitchRad ?? 0, -Math.PI * 0.49, Math.PI * 0.49);
    const speedMps = Math.hypot(
      Number.isFinite(a.velS) ? (a.velS ?? 0) : 0,
      Number.isFinite(a.velU) ? (a.velU ?? 0) : 0,
      Number.isFinite(a.velH) ? (a.velH ?? 0) : 0,
    );
    const hue = Number.isFinite(a.accentHue)
      ? clamp(a.accentHue ?? 0.5, 0, 1)
      : hashHue01(a.id ?? String(i));

    // Body silhouette instance (mode 0=explorer, 1=flycycle, 2=ship).
    const off = instCount * AVATAR_INSTANCE_FLOATS;
    storage[off + 0] = ds;
    storage[off + 1] = du;
    storage[off + 2] = h;
    storage[off + 3] = scaleM;
    storage[off + 4] = yaw;
    storage[off + 5] = pitch;
    storage[off + 6] = speedMps;
    storage[off + 7] = hue;
    storage[off + 8] = mode;
    storage[off + 9] = isAgent ? 1 : 0;
    storage[off + 10] = 1.0; // alpha
    storage[off + 11] = i;
    instCount++;

    if (isAgent) {
      agentCount++;
      // Distinct elevated AI-Agent geometric diamond/halo emblem (mode = 3).
      if (instCount < AVATAR_MAX_INSTANCES) {
        const eOff = instCount * AVATAR_INSTANCE_FLOATS;
        const lift = emblemLiftM(form);
        storage[eOff + 0] = ds;
        storage[eOff + 1] = du;
        storage[eOff + 2] = h + lift;
        storage[eOff + 3] = Math.max(1.35, scaleM * 0.55);
        storage[eOff + 4] = yaw;
        storage[eOff + 5] = 0;
        storage[eOff + 6] = speedMps;
        storage[eOff + 7] = hue;
        storage[eOff + 8] = 3; // mode = 3 (AI-Agent diamond/halo emblem)
        storage[eOff + 9] = 1;
        storage[eOff + 10] = 1.0;
        storage[eOff + 11] = i;
        instCount++;
        agentEmblems++;
      }
    } else {
      humanCount++;
      // A light held up is seen from anywhere. So is a wave from beyond the 3D suits, where an
      // arm is too small to see.
      const far = Math.hypot(ds, du, h - view.h) > AVATAR_3D_MAX_DIST_M;
      const lit = a.gesture === 'light' || (a.gesture === 'wave' && far);
      if (lit && instCount < AVATAR_MAX_INSTANCES) {
        const lOff = instCount * AVATAR_INSTANCE_FLOATS;
        storage[lOff + 0] = ds;
        storage[lOff + 1] = du;
        storage[lOff + 2] = h + gestureLightLiftM(form);
        storage[lOff + 3] = GESTURE_LIGHT_SCALE_M;
        storage[lOff + 4] = yaw;
        storage[lOff + 5] = 0;
        storage[lOff + 6] = speedMps;
        storage[lOff + 7] = hue;
        storage[lOff + 8] = 4; // mode = 4 (a light held up)
        storage[lOff + 9] = 0;
        storage[lOff + 10] = 1.0;
        storage[lOff + 11] = i;
        instCount++;
      }
    }
  }

  if (instCount === 0) {
    return {
      instances: 0,
      humanCount: 0,
      agentCount: 0,
      agentEmblems: 0,
      reason: sawFilteredAgent ? 'filtered' : 'empty',
    };
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  uniforms[0] = instCount;
  uniforms[1] = reducedMotion ? 0 : safeTime;
  uniforms[2] = reducedMotion ? 1 : 0;
  uniforms[3] = reducedMotion ? 0 : AVATAR_PULSE_HZ;

  uniforms[4] = ring.radiusM;
  uniforms[5] = view.h;
  uniforms[6] = hideAgents ? 1 : 0;
  uniforms[7] = 1.0;

  uniforms[8] = humanCount;
  uniforms[9] = agentCount;
  uniforms[10] = agentEmblems;
  uniforms[11] = 0;

  uniforms[12] = 0;
  uniforms[13] = 0;
  uniforms[14] = 0;
  uniforms[15] = 0;

  return {
    instances: instCount,
    humanCount,
    agentCount,
    agentEmblems,
    reason: 'ok',
  };
}
