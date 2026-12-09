// Connects the lazy arch-sightlines canvas overlay to the running Arcward app (`?flags=arch-sightlines`, #297).
import type { RingPos, RingSpec } from '@arcward/core';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import type { App } from '../app.ts';
import { placeFromAddress, timeForT } from '../world.ts';
import { type ArchSightlinesHandle, type ArchViewSample, mountArchSightlines } from './overlay.ts';

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function isFiniteLook(
  look: readonly [number, number] | null | undefined,
): look is [number, number] {
  return (
    Array.isArray(look) && look.length >= 2 && Number.isFinite(look[0]) && Number.isFinite(look[1])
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
    const live = app.readLiveView?.();
    const useLive = !!live && isFinitePos(live.pos) && isFiniteLook(live.look);
    const pos = useLive ? live.pos : lastPos;
    if (!pos) return null;
    const yaw = useLive ? live.look[0] : lastYaw;
    const pitch = useLive ? live.look[1] : lastPitch;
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
    if (disposed || handle) return;
    const hostCanvas = (
      preferredCanvas?.isConnected
        ? preferredCanvas
        : (document.getElementById('game') ?? document.querySelector('canvas'))
    ) as HTMLCanvasElement | null;
    if (!hostCanvas) return;

    const initialPlace = placeFromAddress(spec, app.address);
    lastPos = initialPlace && isFinitePos(initialPlace.pos) ? initialPlace.pos : null;
    lastYaw = initialPlace && isFiniteLook(initialPlace.look) ? initialPlace.look[0] : 0;
    lastPitch = initialPlace && isFiniteLook(initialPlace.look) ? initialPlace.look[1] : 0;
    try {
      const t = lastPos !== null ? timeForT(spec, lastPos, app.address?.t ?? 0.45) : 0;
      lastTimeS = Number.isFinite(t) ? t : 0;
    } catch {
      lastTimeS = 0;
    }

    offView = app.sim?.on('view', (m) => {
      if (
        disposed ||
        !m ||
        !isFinitePos(m.pos) ||
        !isFiniteLook(m.look) ||
        !Number.isFinite(m.timeS)
      ) {
        return;
      }
      lastPos = m.pos;
      lastYaw = m.look[0];
      lastPitch = m.look[1];
      lastTimeS = m.timeS;
    });

    handle = mountArchSightlines({ spec, hostCanvas, readView });

    offRing = app.onRingChange?.((u) => {
      if (disposed || !u?.spec) return;
      const nextPos = isFinitePos(u.spawn)
        ? typeof u.altM === 'number' && Number.isFinite(u.altM)
          ? { ...u.spawn, h: u.altM }
          : u.spawn
        : null;
      lastPos = nextPos;
      if (isFiniteLook(u.address?.look)) {
        lastYaw = u.address.look[0];
        lastPitch = u.address.look[1];
      } else if (isFiniteLook(u.look)) {
        lastYaw = u.look[0];
        lastPitch = u.look[1];
      } else {
        lastYaw = 0;
        lastPitch = 0;
      }
      try {
        const t = nextPos ? timeForT(u.spec, nextPos, u.address?.t ?? 0.45) : 0;
        lastTimeS = Number.isFinite(t) ? t : 0;
      } catch {
        lastTimeS = 0;
      }
      const wasEnabled = handle ? handle.isEnabled() : true;
      safeCall(() => handle?.dispose());
      handle = mountArchSightlines({
        spec: u.spec,
        hostCanvas,
        readView,
        initialEnabled: wasEnabled,
      });
    });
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
    safeCall(offRing);
    offRing = undefined;
    safeCall(offView);
    offView = undefined;
    safeCall(() => handle?.dispose());
    handle = null;
  };
}
