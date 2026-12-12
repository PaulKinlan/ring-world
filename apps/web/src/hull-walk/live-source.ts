// Live worker-backed `HullWalkSource` wiring `@arcward/core` messages (`hullWalk`,
// `hullWalkState`, `setHullView`) between the page, the sim worker, and `HullPass` (design 60, #4954).
import { PROTOCOL_VERSION } from '@arcward/core';
import type { App } from '../app.ts';
import type {
  HullWalkComfortSettings,
  HullWalkEventLike,
  HullWalkRenderBasis,
  HullWalkRenderView,
  HullWalkSource,
  HullWalkViewState,
  HullWalkWireState,
} from './types.ts';

/**
 * Computes the exterior hull camera basis in local `(s, u, h)` coordinates matching
 * `@arcward/render`'s `hullBasis(yaw, pitch)` (`+s` forward at yaw 0, `-h` outward "up"),
 * rotated around `forward` by `rollRad` (`0` when `reducedMotion` or `fixedHorizon` is active).
 */
export function hullCameraBasisWithRoll(
  yaw: number,
  pitch: number,
  rollRad: number,
): HullWalkRenderBasis {
  const y = Number.isFinite(yaw) ? yaw : 0;
  const p = Number.isFinite(pitch) ? Math.max(-1.5607, Math.min(1.5607, pitch)) : 0;
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const forward: readonly [number, number, number] = [cp * cy, cp * sy, -sp];
  const baseRight: readonly [number, number, number] = [sy, -cy, 0];
  const baseUp: readonly [number, number, number] = [
    forward[1] * baseRight[2] - forward[2] * baseRight[1],
    forward[2] * baseRight[0] - forward[0] * baseRight[2],
    forward[0] * baseRight[1] - forward[1] * baseRight[0],
  ];
  const r = Number.isFinite(rollRad) ? rollRad : 0;
  if (r === 0) return { forward, right: baseRight, up: baseUp };
  const cr = Math.cos(r);
  const sr = Math.sin(r);
  return {
    forward,
    right: [
      baseRight[0] * cr + baseUp[0] * sr,
      baseRight[1] * cr + baseUp[1] * sr,
      baseRight[2] * cr + baseUp[2] * sr,
    ],
    up: [
      baseUp[0] * cr - baseRight[0] * sr,
      baseUp[1] * cr - baseRight[1] * sr,
      baseUp[2] * cr - baseRight[2] * sr,
    ],
  };
}

/** Creates a live `HullWalkSource` wired to `app.sim` (`hullWalk` / `hullWalkState`) and `app.render` (`setHullView`). */
export function createWorkerHullWalkSource(app: App): HullWalkSource {
  const listeners = new Set<(event: HullWalkEventLike) => void>();
  let latest: HullWalkWireState | null = null;
  let renderWasActive = false;
  let disposed = false;

  const offSim = app.sim?.on('hullWalkState', (msg) => {
    if (disposed) return;
    latest = msg.state;
    if (Array.isArray(msg.events)) {
      for (const ev of msg.events) {
        for (const fn of listeners) fn(ev);
      }
    }
  });

  const sendRenderView = (view: HullWalkRenderView | null): void => {
    if (!app.render) return;
    app.render.send({ v: PROTOCOL_VERSION, type: 'setHullView', view });
  };

  return {
    read(): HullWalkViewState | null {
      if (!latest?.active || latest.phase === 'inside') return null;
      return {
        active: true,
        phase: latest.phase,
        footPos: latest.footPos,
        eyePos: latest.eyePos,
        deckH: latest.deckH,
        driftElapsedS: latest.driftElapsedS,
        driftDistanceM: latest.driftDistanceM,
        radialSeparationM: latest.radialSeparationM,
        tetherProgress: latest.tetherProgress,
        lastReleaseReason: latest.lastReleaseReason,
        canExitAtHatch: latest.canExitAtHatch,
        outwardGravityG: latest.outwardGravityG,
        holdLoad: latest.holdLoad,
        lastHatchId: latest.lastHatchId,
        surfaceMaterial: latest.surfaceMaterial,
      };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    enter() {
      if (disposed || !app.sim) return false;
      app.sim.send({ v: PROTOCOL_VERSION, type: 'hullWalk', op: 'enter' });
      return true;
    },
    exit() {
      if (disposed || !app.sim) return false;
      app.sim.send({ v: PROTOCOL_VERSION, type: 'hullWalk', op: 'exit' });
      return true;
    },
    recall() {
      if (disposed || !app.sim) return false;
      app.sim.send({ v: PROTOCOL_VERSION, type: 'hullWalk', op: 'recall' });
      return true;
    },
    setComfort(comfort: HullWalkComfortSettings) {
      if (disposed || !app.sim) return;
      app.sim.send({ v: PROTOCOL_VERSION, type: 'hullWalk', op: 'setComfort', comfort });
    },
    syncRender(view, _comfort, rollRad) {
      if (disposed || !app.render) return;
      if (!view?.active || !view.eyePos) {
        if (renderWasActive) {
          renderWasActive = false;
          sendRenderView(null);
        }
        return;
      }
      const livePose = app.readLiveView?.() ?? app.readCurrentView?.() ?? null;
      const yaw = livePose?.look?.[0] ?? 0;
      const pitch = livePose?.look?.[1] ?? 0;
      const renderView: HullWalkRenderView = {
        active: true,
        pos: view.eyePos,
        ...(typeof view.deckH === 'number' && Number.isFinite(view.deckH)
          ? { deckH: view.deckH }
          : {}),
        yaw,
        pitch,
        ...(rollRad !== 0 ? { basis: hullCameraBasisWithRoll(yaw, pitch, rollRad) } : {}),
        lampOn: true,
      };
      renderWasActive = true;
      sendRenderView(renderView);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      offSim?.();
      listeners.clear();
      if (renderWasActive) {
        renderWasActive = false;
        sendRenderView(null);
      }
    },
  };
}
