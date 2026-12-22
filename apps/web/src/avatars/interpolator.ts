// Smooth wrap-safe remote avatar pose interpolator for `?flags=explorer-avatars` (main thread).
// Handles circumferential `s = 0` wrap seams via `deltaPosS`, snaps teleports, prunes stale
// peers, and enforces client-side `hideAgents` filtering.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { type AvatarGesture, gestureField } from './gesture.ts';
import {
  type AvatarActorKind,
  type AvatarBridgeItem,
  type AvatarForm,
  EXPLORER_AVATARS_MAX_BRIDGE_COUNT,
} from './render-bridge.ts';

const TWO_PI = Math.PI * 2;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function unzero(v: number): number {
  return v === 0 ? 0 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  const c = Math.min(Math.max(v, lo), hi);
  return c === 0 ? 0 : c;
}

function wrapAngleRad(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let r = a % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  if (r < -Math.PI) r += TWO_PI;
  return r === 0 ? 0 : r;
}

function lerpAngleRad(from: number, to: number, t: number): number {
  const diff = wrapAngleRad(to - from);
  return wrapAngleRad(from + diff * t);
}

function isFiniteRingPos(raw: unknown): raw is RingPos {
  if (!isPlainObject(raw)) return false;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
  return (
    typeof ts0 === 'number' &&
    Number.isFinite(ts0) &&
    typeof s === 'number' &&
    Number.isFinite(s) &&
    typeof u === 'number' &&
    Number.isFinite(u) &&
    typeof h === 'number' &&
    Number.isFinite(h)
  );
}

/** Overflow-safe wrapped circumferential signed arc `from -> to` in `[-C/2, C/2)`. */
export function safeDeltaAvatarS(from: RingPos, to: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return unzero(direct);
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrapAbs = (pos: RingPos): number => {
    const wrappedTs0 =
      Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(pos.ts0, tilesAround) : 0;
    const wrappedS = floorMod(pos.s, circumferenceM);
    const total = wrappedTs0 * TILE_BASE_M + wrappedS;
    return Number.isFinite(total) ? floorMod(total, circumferenceM) : 0;
  };
  let diff = wrapAbs(to) - wrapAbs(from);
  const half = circumferenceM * 0.5;
  if (diff > half) diff -= circumferenceM;
  if (diff < -half) diff += circumferenceM;
  return Number.isFinite(diff) ? unzero(diff) : 0;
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
  gesture: { readonly gesture?: AvatarGesture };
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
    const safeOpts: Record<string, unknown> = isPlainObject(opts) ? opts : {};
    const rawInterp = own(safeOpts, 'interpWindowS');
    const rawSnap = own(safeOpts, 'teleportSnapM');
    const rawStale = own(safeOpts, 'staleTimeoutS');
    const rawMax = own(safeOpts, 'maxTracks');
    this.#interpWindowS = clamp(typeof rawInterp === 'number' ? rawInterp : 0.15, 0.02, 2.0);
    this.#teleportSnapM = clamp(typeof rawSnap === 'number' ? rawSnap : 500, 10, 1e6);
    this.#staleTimeoutS = clamp(typeof rawStale === 'number' ? rawStale : 10, 0.5, 120);
    const maxTracksCandidate =
      typeof rawMax === 'number' && Number.isFinite(rawMax)
        ? Math.floor(rawMax)
        : EXPLORER_AVATARS_MAX_BRIDGE_COUNT;
    this.#maxTracks = Math.max(1, Math.min(EXPLORER_AVATARS_MAX_BRIDGE_COUNT, maxTracksCandidate));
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
      !isPlainObject(ring) ||
      typeof ring.circumferenceM !== 'number' ||
      !Number.isFinite(ring.circumferenceM) ||
      ring.circumferenceM <= 0
    ) {
      return;
    }
    const C = ring.circumferenceM;

    for (let i = 0; i < avatars.length; i++) {
      const rawItem = avatars[i];
      if (!isPlainObject(rawItem)) continue;
      const rawId = own(rawItem, 'id');
      if (typeof rawId !== 'string') continue;
      const id = rawId.trim().slice(0, 64);
      if (id.length === 0 || id === '__proto__' || id === 'constructor' || id === 'prototype') {
        continue;
      }
      const rawPos = own(rawItem, 'pos');
      if (!isFiniteRingPos(rawPos)) continue;
      const pos: RingPos = {
        ts0: unzero(rawPos.ts0),
        s: unzero(rawPos.s),
        u: unzero(rawPos.u),
        h: unzero(rawPos.h),
      };
      const rawActorKind = own(rawItem, 'actorKind');
      const actorKind: AvatarActorKind = rawActorKind === 'agent' ? 'agent' : 'human';
      const rawForm = own(rawItem, 'form');
      const form: AvatarForm = rawForm === 'flycycle' || rawForm === 'ship' ? rawForm : 'explorer';
      const rawYaw = own(rawItem, 'yawRad');
      const rawPitch = own(rawItem, 'pitchRad');
      const rawVelS = own(rawItem, 'velS');
      const rawVelU = own(rawItem, 'velU');
      const rawVelH = own(rawItem, 'velH');
      const rawAccentHue = own(rawItem, 'accentHue');
      const yaw = wrapAngleRad(typeof rawYaw === 'number' ? rawYaw : 0);
      const pitch = clamp(
        typeof rawPitch === 'number' ? rawPitch : 0,
        -Math.PI * 0.49,
        Math.PI * 0.49,
      );
      const velS = clamp(typeof rawVelS === 'number' ? rawVelS : 0, -2e5, 2e5);
      const velU = clamp(typeof rawVelU === 'number' ? rawVelU : 0, -2e5, 2e5);
      const velH = clamp(typeof rawVelH === 'number' ? rawVelH : 0, -2e5, 2e5);
      const accentHue =
        typeof rawAccentHue === 'number' && Number.isFinite(rawAccentHue)
          ? clamp(rawAccentHue, 0, 1)
          : undefined;
      const gesture = gestureField(own(rawItem, 'gesture'));
      const existing = this.#tracks.get(id);
      if (!existing) {
        if (this.#tracks.size >= this.#maxTracks) continue;
        this.#tracks.set(id, {
          id,
          actorKind,
          form,
          prevPos: { ...pos },
          targetPos: pos,
          prevYaw: yaw,
          targetYaw: yaw,
          prevPitch: pitch,
          targetPitch: pitch,
          velS,
          velU,
          velH,
          ...(accentHue !== undefined ? { accentHue } : {}),
          gesture,
          prevTimeS: nowS,
          targetTimeS: nowS,
          lastSeenS: nowS,
        });
        continue;
      }

      const cur = this.#evalTrack(existing, nowS, C);
      const ds = safeDeltaAvatarS(cur.pos, pos, C);
      const du = pos.u - cur.pos.u;
      const dh = pos.h - cur.pos.h;
      const jumpDist = Math.hypot(ds, du, dh);

      existing.actorKind = actorKind;
      existing.form = form;
      existing.velS = velS;
      existing.velU = velU;
      existing.velH = velH;
      if (accentHue !== undefined) existing.accentHue = accentHue;
      existing.gesture = gesture;
      existing.lastSeenS = nowS;

      if (!Number.isFinite(jumpDist) || jumpDist > this.#teleportSnapM) {
        existing.prevPos = { ...pos };
        existing.targetPos = { ...pos };
        existing.prevYaw = yaw;
        existing.targetYaw = yaw;
        existing.prevPitch = pitch;
        existing.targetPitch = pitch;
        existing.prevTimeS = nowS;
        existing.targetTimeS = nowS;
      } else {
        existing.prevPos = cur.pos;
        existing.targetPos = { ...pos };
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
      !isPlainObject(ring) ||
      typeof ring.circumferenceM !== 'number' ||
      !Number.isFinite(ring.circumferenceM) ||
      ring.circumferenceM <= 0
    ) {
      return [];
    }
    this.prune(nowS);
    const safeOpts = isPlainObject(opts) ? opts : {};
    const hideAgents = Boolean(own(safeOpts, 'hideAgents'));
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
        ...track.gesture,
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
    const ds = safeDeltaAvatarS(track.prevPos, track.targetPos, circumferenceM);
    const nextS = track.prevPos.s + ds * ease;
    const nextU = track.prevPos.u + (track.targetPos.u - track.prevPos.u) * ease;
    const nextH = track.prevPos.h + (track.targetPos.h - track.prevPos.h) * ease;
    const nextPitch = track.prevPitch + (track.targetPitch - track.prevPitch) * ease;
    return {
      pos: {
        ts0: unzero(track.prevPos.ts0),
        s: Number.isFinite(nextS) ? unzero(nextS) : unzero(track.targetPos.s),
        u: Number.isFinite(nextU) ? unzero(nextU) : unzero(track.targetPos.u),
        h: Number.isFinite(nextH) ? unzero(nextH) : unzero(track.targetPos.h),
      },
      yaw: lerpAngleRad(track.prevYaw, track.targetYaw, ease),
      pitch: Number.isFinite(nextPitch) ? unzero(nextPitch) : unzero(track.targetPitch),
    };
  }
}
