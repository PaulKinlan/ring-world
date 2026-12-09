// Connects the lazy arch-sightlines canvas overlay to the running Arcward app (`?flags=arch-sightlines`, #297).
import type { RingPos, RingSpec } from '@arcward/core';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import type { App } from '../app.ts';
import { placeFromAddress, timeForT } from '../world.ts';
import { type ArchSightlinesHandle, type ArchViewSample, mountArchSightlines } from './overlay.ts';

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
    const live = app.readLiveView();
    const pos = live?.pos ?? lastPos;
    if (!pos) return null;
    const yaw = live ? live.look[0] : lastYaw;
    const pitch = live ? live.look[1] : lastPitch;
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
    lastPos = initialPlace?.pos ?? null;
    lastYaw = initialPlace?.look[0] ?? 0;
    lastPitch = initialPlace?.look[1] ?? 0;
    lastTimeS = initialPlace ? timeForT(spec, initialPlace.pos, app.address.t ?? 0.45) : 0;

    offView = app.sim?.on('view', (m) => {
      lastPos = m.pos;
      lastYaw = m.look[0];
      lastPitch = m.look[1];
      lastTimeS = m.timeS;
    });

    handle = mountArchSightlines({ spec, hostCanvas, readView });

    offRing = app.onRingChange?.((u) => {
      if (disposed) return;
      const nextPos = u.altM !== undefined ? { ...u.spawn, h: u.altM } : u.spawn;
      lastPos = nextPos;
      if (u.address.look) {
        lastYaw = u.address.look[0];
        lastPitch = u.address.look[1];
      }
      lastTimeS = timeForT(u.spec, nextPos, u.address.t ?? 0.45);
      const wasEnabled = handle ? handle.isEnabled() : true;
      handle?.dispose();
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
    disposed = true;
    offRing?.();
    offRing = undefined;
    offView?.();
    offView = undefined;
    handle?.dispose();
    handle = null;
  };
}
