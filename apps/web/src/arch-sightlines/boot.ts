// Connects the lazy arch-sightlines canvas overlay to the running Arcward app (`?flags=arch-sightlines`, #297).
import type { RingPos } from '@arcward/core';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import type { App } from '../app.ts';
import { placeFromAddress, timeForT } from '../world.ts';
import { type ArchViewSample, mountArchSightlines } from './overlay.ts';

/** Attaches the overhead ring-arch landmark & shadow-square sightlines overlay. */
export function attachArchSightlines(app: App, preferredCanvas?: HTMLCanvasElement): () => void {
  const spec = app.spec;
  if (!spec) return () => {};
  const hostCanvas = (
    preferredCanvas?.isConnected
      ? preferredCanvas
      : (document.getElementById('game') ?? document.querySelector('canvas'))
  ) as HTMLCanvasElement | null;
  if (!hostCanvas) return () => {};

  const initialPlace = placeFromAddress(spec, app.address);
  let lastPos: RingPos | null = initialPlace?.pos ?? null;
  let lastYaw = initialPlace?.look[0] ?? 0;
  let lastPitch = initialPlace?.look[1] ?? 0;
  let lastTimeS = initialPlace ? timeForT(spec, initialPlace.pos, app.address.t ?? 0.45) : 0;

  const offView = app.sim?.on('view', (m) => {
    lastPos = m.pos;
    lastYaw = m.look[0];
    lastPitch = m.look[1];
    lastTimeS = m.timeS;
  });

  const sample: { pos: RingPos; yaw: number; pitch: number; timeS: number; fovRad: number } | null =
    lastPos
      ? { pos: lastPos, yaw: lastYaw, pitch: lastPitch, timeS: lastTimeS, fovRad: DEFAULT_FOV_RAD }
      : null;
  let activeSample = sample;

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

  const handle = mountArchSightlines({ spec, hostCanvas, readView });
  return () => {
    offView?.();
    handle.dispose();
  };
}
