import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { CHORD_DRIVE_EVENT, ChordDriveHudDetail } from '@arcward/ui';

// Type-check the event name without loading the chord HUD on the model path.
const chordEvent: typeof CHORD_DRIVE_EVENT = 'arcward:chord-drive';

export function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function safeYaw(look: readonly number[] | null | undefined, fallback = 0): number {
  const yaw = Array.isArray(look) ? look[0] : undefined;
  return typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : fallback;
}

export function safePitch(look: readonly number[] | null | undefined, fallback = 0): number {
  const pitch = Array.isArray(look) ? look[1] : undefined;
  return typeof pitch === 'number' && Number.isFinite(pitch) ? pitch : fallback;
}

export interface MountedCameraPose {
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly pitchRad: number;
}

/** Reads the latest camera `(pos, yaw, pitch)` from `app.readLiveView` / `readCurrentView` with fallback. */
export function readMountedCamera(
  app:
    | {
        readonly readLiveView?: () => {
          readonly pos?: RingPos;
          readonly look?: readonly number[];
        } | null;
        readonly readCurrentView?: () => {
          readonly pos?: RingPos;
          readonly look?: readonly number[];
        } | null;
      }
    | null
    | undefined,
  fallbackPos: RingPos | null,
  fallbackYaw: number,
  fallbackPitch: number,
): MountedCameraPose | null {
  try {
    const live = app?.readLiveView?.();
    if (live && isFinitePos(live.pos)) {
      return {
        pos: live.pos,
        yawRad: safeYaw(live.look, fallbackYaw),
        pitchRad: safePitch(live.look, fallbackPitch),
      };
    }
  } catch {
    // Fall back to snapshot/cached camera if readLiveView throws.
  }
  try {
    const snap = app?.readCurrentView?.();
    if (snap && isFinitePos(snap.pos)) {
      return {
        pos: snap.pos,
        yawRad: safeYaw(snap.look, fallbackYaw),
        pitchRad: safePitch(snap.look, fallbackPitch),
      };
    }
  } catch {
    // Fall back to cached camera if readCurrentView throws.
  }
  if (fallbackPos && isFinitePos(fallbackPos)) {
    return { pos: fallbackPos, yawRad: fallbackYaw, pitchRad: fallbackPitch };
  }
  return null;
}

export function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    const rk = ringKey(spec);
    return typeof rk === 'string' ? rk : '';
  } catch {
    return '';
  }
}

/** F pauses the sim without clearing its equipped tier. Chord Drive also uses
 * fly mode, but owns a visible ship during the three flight phases. */
export function trackCraftView() {
  let freeFlight = false;
  let chord = false;
  const doc = typeof document === 'undefined' ? undefined : document;
  const onChord = (event: Event) => {
    const detail = (event as CustomEvent<ChordDriveHudDetail>).detail;
    const phase = detail?.phase;
    chord =
      detail?.active === true && (phase === 'climb' || phase === 'coast' || phase === 'reentry');
  };
  doc?.addEventListener(chordEvent, onChord);
  return {
    update(mode: 'walk' | 'fly') {
      freeFlight = mode === 'fly';
    },
    get visible() {
      return !freeFlight || chord;
    },
    reset() {
      freeFlight = chord = false;
    },
    stop() {
      doc?.removeEventListener(chordEvent, onChord);
    },
  };
}
