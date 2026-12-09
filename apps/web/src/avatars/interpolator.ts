// Smooth wrap-safe remote avatar pose interpolator for `?flags=explorer-avatars` (main thread).
// Handles circumferential `s = 0` wrap seams via `deltaPosS`, snaps teleports, prunes stale
// peers, and enforces client-side `hideAgents` filtering.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import {
  type AvatarActorKind,
  type AvatarBridgeItem,
  type AvatarForm,
  EXPLORER_AVATARS_MAX_BRIDGE_COUNT,
} from './render-bridge.ts';

const TWO_PI = Math.PI * 2;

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
  accentHue?: number;
  prevTimeS: number;
  targetTimeS: number;
  lastSeenS: number;
}

export interface WebAvatarInterpolatorOptions {
  readonly interpWindowS?: number;
  readonly teleportSnapM?: number;
  readonly staleTimeoutS?: number;
  readonly maxTracks?: number;
}

export class WebAvatarInterpolator {
  readonly #tracks = new Map<string, InterpolatedTrack>();
  readonly #interpWindowS: number;
  readonly #teleportSnapM: number;
  readonly #staleTimeoutS: number;
  readonly #maxTracks: number;

  constructor(opts: WebAvatarInterpolatorOptions = {}) {
    this.#interpWindowS = clamp(opts.interpWindowS ?? 0.15, 0.02, 2.0);
    this.#teleportSnapM = clamp(opts.teleportSnapM ?? 500, 10, 1e6);
    this.#staleTimeoutS = clamp(opts.staleTimeoutS ?? 10, 0.5, 120);
    this.#maxTracks = Math.max(
      1,
      Math.min(
        EXPLORER_AVATARS_MAX_BRIDGE_COUNT,
        Math.floor(opts.maxTracks ?? EXPLORER_AVATARS_MAX_BRIDGE_COUNT),
      ),
    );
  }

  get size(): number {
    return this.#tracks.size;
  }

  clear(): void {
    this.#tracks.clear();
  }

  ingest(
    avatars: readonly AvatarBridgeItem[],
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
      if (!item || typeof item.id !== 'string' || item.id.length === 0) continue;
      const yaw = wrapAngleRad(item.yawRad);
      const pitch = clamp(item.pitchRad ?? 0, -Math.PI * 0.49, Math.PI * 0.49);
      const existing = this.#tracks.get(item.id);
      if (!existing) {
        if (this.#tracks.size >= this.#maxTracks) continue;
        const p: RingPos = { ts0: item.pos.ts0, s: item.pos.s, u: item.pos.u, h: item.pos.h };
        this.#tracks.set(item.id, {
          id: item.id,
          actorKind: item.actorKind,
          form: item.form,
          prevPos: { ...p },
          targetPos: p,
          prevYaw: yaw,
          targetYaw: yaw,
          prevPitch: pitch,
          targetPitch: pitch,
          velS: item.velS ?? 0,
          velU: item.velU ?? 0,
          velH: item.velH ?? 0,
          ...(item.accentHue !== undefined ? { accentHue: item.accentHue } : {}),
          prevTimeS: nowS,
          targetTimeS: nowS,
          lastSeenS: nowS,
        });
        continue;
      }

      const cur = this.#evalTrack(existing, nowS, C);
      const ds = deltaPosS(cur.pos, item.pos, C);
      const du = item.pos.u - cur.pos.u;
      const dh = item.pos.h - cur.pos.h;
      const jumpDist = Math.hypot(ds, du, dh);

      existing.actorKind = item.actorKind;
      existing.form = item.form;
      existing.velS = item.velS ?? 0;
      existing.velU = item.velU ?? 0;
      existing.velH = item.velH ?? 0;
      if (item.accentHue !== undefined) existing.accentHue = item.accentHue;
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
  ): AvatarBridgeItem[] {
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
    const out: AvatarBridgeItem[] = [];
    for (const track of this.#tracks.values()) {
      if (hideAgents && track.actorKind === 'agent') continue;
      const cur = this.#evalTrack(track, nowS, C);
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
        ...(track.accentHue !== undefined ? { accentHue: track.accentHue } : {}),
      });
      if (out.length >= this.#maxTracks) break;
    }
    return out;
  }

  #evalTrack(
    track: InterpolatedTrack,
    nowS: number,
    circumferenceM: number,
  ): { pos: RingPos; yaw: number; pitch: number } {
    const span = track.targetTimeS - track.prevTimeS;
    const t = span > 1e-4 ? clamp((nowS - track.prevTimeS) / span, 0, 1) : 1;
    const ease = t * t * (3 - 2 * t);
    const ds = deltaPosS(track.prevPos, track.targetPos, circumferenceM);
    return {
      pos: {
        ts0: track.prevPos.ts0,
        s: track.prevPos.s + ds * ease,
        u: track.prevPos.u + (track.targetPos.u - track.prevPos.u) * ease,
        h: track.prevPos.h + (track.targetPos.h - track.prevPos.h) * ease,
      },
      yaw: lerpAngleRad(track.prevYaw, track.targetYaw, ease),
      pitch: track.prevPitch + (track.targetPitch - track.prevPitch) * ease,
    };
  }
}
