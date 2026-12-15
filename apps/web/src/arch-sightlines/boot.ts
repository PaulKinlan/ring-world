// Connects the lazy arch-sightlines canvas overlay to the running Arcward app (`?flags=arch-sightlines`, #297).
import type { RingPos, RingSpec } from '@arcward/core';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import type { App } from '../app.ts';
import { placeFromAddress, timeForT } from '../world.ts';
import { type ArchSightlinesHandle, type ArchViewSample, mountArchSightlines } from './overlay.ts';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFinitePos(pos: unknown): pos is RingPos {
  if (!isPlainRecord(pos)) return false;
  return (
    Object.hasOwn(pos, 'ts0') &&
    typeof pos.ts0 === 'number' &&
    Number.isFinite(pos.ts0) &&
    Object.hasOwn(pos, 's') &&
    typeof pos.s === 'number' &&
    Number.isFinite(pos.s) &&
    Object.hasOwn(pos, 'u') &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u) &&
    Object.hasOwn(pos, 'h') &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h)
  );
}

function isFiniteLook(look: unknown): look is [number, number] {
  return (
    Array.isArray(look) &&
    look.length >= 2 &&
    typeof look[0] === 'number' &&
    typeof look[1] === 'number' &&
    Number.isFinite(look[0]) &&
    Number.isFinite(look[1])
  );
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown errors so every listener and overlay handle cleans up.
  }
}

/** Attaches the overhead ring-arch landmark & shadow-square sightlines overlay. */
export function attachArchSightlines(app: App, preferredCanvas?: HTMLCanvasElement): () => void {
  let disposed = false;
  let lastPos: RingPos | null = null;
  let lastYaw = 0;
  let lastPitch = 0;
  let lastTimeS = 0;
  let offView: (() => void) | undefined;
  let offRing: (() => void) | undefined;
  let handle: ArchSightlinesHandle | null = null;
  let activeSample: {
    pos: RingPos;
    yaw: number;
    pitch: number;
    timeS: number;
    fovRad: number;
  } | null = null;

  const readView = (): ArchViewSample | null => {
    let live: ReturnType<App['readLiveView']> = null;
    try {
      live = app.readLiveView?.() ?? null;
    } catch {
      live = null;
    }
    const useLive = !!live && isFinitePos(live.pos) && isFiniteLook(live.look);
    const pos = useLive && live ? live.pos : lastPos;
    if (!pos) return null;
    const yaw = useLive && live ? live.look[0] : lastYaw;
    const pitch = useLive && live ? live.look[1] : lastPitch;
    if (!activeSample) {
      activeSample = { pos, yaw, pitch, timeS: lastTimeS, fovRad: DEFAULT_FOV_RAD };
    } else {
      activeSample.pos = pos;
      activeSample.yaw = yaw;
      activeSample.pitch = pitch;
      activeSample.timeS = lastTimeS;
    }
    return activeSample;
  };

  const attachForSpec = (spec: RingSpec) => {
    if (disposed || handle || !spec || typeof spec !== 'object' || Array.isArray(spec)) return;
    const hostCanvas = (
      preferredCanvas?.isConnected
        ? preferredCanvas
        : typeof document !== 'undefined'
          ? (document.getElementById('game') ?? document.querySelector('canvas'))
          : null
    ) as HTMLCanvasElement | null;
    if (!hostCanvas) return;

    let initialPlace: ReturnType<typeof placeFromAddress> | null = null;
    try {
      initialPlace = placeFromAddress(spec, app.address);
    } catch {
      initialPlace = null;
    }
    lastPos = initialPlace && isFinitePos(initialPlace.pos) ? initialPlace.pos : null;
    lastYaw = initialPlace && isFiniteLook(initialPlace.look) ? initialPlace.look[0] : 0;
    lastPitch = initialPlace && isFiniteLook(initialPlace.look) ? initialPlace.look[1] : 0;
    try {
      const t = lastPos !== null ? timeForT(spec, lastPos, app.address?.t ?? 0.45, app.flags) : 0;
      lastTimeS = Number.isFinite(t) ? t : 0;
    } catch {
      lastTimeS = 0;
    }

    try {
      offView = app.sim?.on('view', (m) => {
        if (disposed || !isPlainRecord(m)) return;
        const pos = Object.hasOwn(m, 'pos') ? m.pos : undefined;
        const look = Object.hasOwn(m, 'look') ? m.look : undefined;
        const timeS = Object.hasOwn(m, 'timeS') ? m.timeS : undefined;
        if (
          !isFinitePos(pos) ||
          !isFiniteLook(look) ||
          typeof timeS !== 'number' ||
          !Number.isFinite(timeS)
        ) {
          return;
        }
        lastPos = pos;
        lastYaw = look[0];
        lastPitch = look[1];
        lastTimeS = timeS;
      });
    } catch {
      offView = undefined;
    }

    handle = mountArchSightlines({ spec, hostCanvas, readView });

    try {
      offRing = app.onRingChange?.((u) => {
        if (disposed || !isPlainRecord(u) || !isPlainRecord(u.spec)) return;
        const nextSpec = u.spec as unknown as RingSpec;
        const nextPos = isFinitePos(u.spawn)
          ? typeof u.altM === 'number' && Number.isFinite(u.altM)
            ? { ...u.spawn, h: u.altM }
            : u.spawn
          : null;
        lastPos = nextPos;
        const addr = isPlainRecord(u.address) ? u.address : null;
        const addrLook = addr && Object.hasOwn(addr, 'look') ? addr.look : undefined;
        const addrT =
          addr && Object.hasOwn(addr, 't') && typeof addr.t === 'number' ? addr.t : 0.45;
        if (isFiniteLook(addrLook as readonly [number, number] | null | undefined)) {
          lastYaw = (addrLook as [number, number])[0];
          lastPitch = (addrLook as [number, number])[1];
        } else if (isFiniteLook(u.look as readonly [number, number] | null | undefined)) {
          lastYaw = (u.look as [number, number])[0];
          lastPitch = (u.look as [number, number])[1];
        } else {
          lastYaw = 0;
          lastPitch = 0;
        }
        try {
          const t = nextPos ? timeForT(nextSpec, nextPos, addrT, app.flags) : 0;
          lastTimeS = Number.isFinite(t) ? t : 0;
        } catch {
          lastTimeS = 0;
        }
        const wasEnabled = handle ? handle.isEnabled() : true;
        safeCall(() => handle?.dispose());
        handle = mountArchSightlines({
          spec: nextSpec,
          hostCanvas,
          readView,
          initialEnabled: wasEnabled,
        });
      });
    } catch {
      offRing = undefined;
    }
  };

  if (app.spec) {
    attachForSpec(app.spec);
  } else {
    void app.started.then(
      (ok) => {
        if (disposed || !ok || !app.spec) return;
        attachForSpec(app.spec);
      },
      () => {},
    );
  }

  return () => {
    if (disposed) return;
    disposed = true;
    lastPos = null;
    activeSample = null;
    safeCall(offRing);
    offRing = undefined;
    safeCall(offView);
    offView = undefined;
    safeCall(() => handle?.dispose());
    handle = null;
  };
}
