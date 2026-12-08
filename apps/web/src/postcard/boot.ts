// Wires the lazy postcard overlay to the running Arcward app instance (`?flags=postcard`, #251).
import { absS, type RingPos } from '@arcward/core';
import { dayFractionAt } from '@arcward/light';
import type { App } from '../app.ts';
import { addressFromView } from '../world.ts';
import { mountPostcardOverlay } from './overlay.ts';
import { createWorkerFrameCapture } from './worker-capture.ts';

/** Attaches the floating Postcard capture control to the active `#game` canvas. */
export function attachPostcardCapture(app: App): () => void {
  const canvas = (document.getElementById('game') ??
    document.querySelector('canvas')) as HTMLCanvasElement | null;
  if (!canvas) return () => {};

  const workerCapture = app.render ? createWorkerFrameCapture(app.render) : undefined;
  let lastView: { pos: RingPos; look: [number, number]; timeS: number } | undefined;
  const offView = app.sim?.on('view', (m) => {
    lastView = { pos: m.pos, look: m.look, timeS: m.timeS };
  });

  const handle = mountPostcardOverlay({
    canvas,
    ...(workerCapture
      ? {
          provider: workerCapture.provider,
          nativeScaleCapture: true,
          fallbackOnProviderError: true,
        }
      : {}),
    onExitPointerLock: () => app.exitPointerLock(),
    readCaptionInput: () => {
      const origin = location.origin;
      const spec = app.spec;
      if (!spec) {
        return { address: app.address, origin };
      }
      const live = app.readLiveView();
      if (live && lastView) {
        const view = {
          pos: live.pos,
          look: [live.look[0], live.look[1]] as [number, number],
          timeS: lastView.timeS,
        };
        return {
          address: addressFromView(spec, app.address, view),
          ringClass: spec.ringClass,
          dayFraction: dayFractionAt(spec, absS(view.pos), view.timeS),
          origin,
        };
      }
      if (lastView) {
        return {
          address: addressFromView(spec, app.address, lastView),
          ringClass: spec.ringClass,
          dayFraction: dayFractionAt(spec, absS(lastView.pos), lastView.timeS),
          origin,
        };
      }
      return {
        address: app.address,
        ringClass: spec.ringClass,
        dayFraction: app.address.t,
        origin,
      };
    },
  });

  return () => {
    offView?.();
    workerCapture?.dispose();
    handle.dispose();
  };
}
