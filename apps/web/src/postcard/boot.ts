// Wires the lazy postcard overlay to the running Arcward app instance (`?flags=postcard`, #251).
import type { RingPos } from '@arcward/core';
import { dayFractionAt } from '@arcward/light';
import type { App } from '../app.ts';
import { addressFromView } from '../world.ts';
import { resolvePostcardOptionBStripLabel, wrapPostcardAbsS } from './compose.ts';
import { mountPostcardOverlay } from './overlay.ts';
import { createWorkerFrameCapture } from './worker-capture.ts';

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Object.hasOwn(pos, 'ts0') &&
    Object.hasOwn(pos, 's') &&
    Object.hasOwn(pos, 'u') &&
    Object.hasOwn(pos, 'h') &&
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
    // Isolate teardown errors so every listener and handle cleans up.
  }
}

/** Attaches the floating Postcard capture control to the active `#game` canvas. */
export function attachPostcardCapture(app: App): () => void {
  const canvas = (document.getElementById('game') ??
    document.querySelector('canvas')) as HTMLCanvasElement | null;
  if (!canvas) return () => {};

  const workerCapture = app.render ? createWorkerFrameCapture(app.render) : undefined;
  let lastView: { pos: RingPos; look: [number, number]; timeS: number } | undefined;
  let stopped = false;
  const offView = app.sim?.on('view', (m) => {
    if (
      stopped ||
      !m ||
      typeof m !== 'object' ||
      Array.isArray(m) ||
      !Object.hasOwn(m, 'pos') ||
      !Object.hasOwn(m, 'look') ||
      !Object.hasOwn(m, 'timeS') ||
      !isFinitePos(m.pos) ||
      !isFiniteLook(m.look) ||
      !Number.isFinite(m.timeS)
    ) {
      return;
    }
    lastView = { pos: m.pos, look: [m.look[0], m.look[1]], timeS: m.timeS };
  });
  const offRing = app.onRingChange?.(() => {
    // Clear cached view from the departing ring so captures never stamp old coordinates/time.
    lastView = undefined;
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
    onExitPointerLock: () => safeCall(() => app.exitPointerLock?.()),
    readCaptionInput: () => {
      const origin = location.origin;
      const spec = app.spec;
      if (!spec) {
        return { address: app.address, origin };
      }
      const specGen =
        typeof (spec as { generator?: unknown }).generator === 'string'
          ? ((spec as { generator?: string }).generator as string)
          : undefined;
      let live: ReturnType<App['readLiveView']> | undefined;
      try {
        live = app.readLiveView?.();
      } catch {
        live = undefined;
      }
      if (live && isFinitePos(live.pos) && isFiniteLook(live.look) && lastView) {
        const view = {
          pos: live.pos,
          look: [live.look[0], live.look[1]] as [number, number],
          timeS: lastView.timeS,
        };
        const optionBStrip = resolvePostcardOptionBStripLabel(spec, view.pos);
        return {
          address: addressFromView(spec, app.address, view),
          ringClass: spec.ringClass,
          ...(specGen ? { generator: specGen } : {}),
          ...(optionBStrip ? { optionBStrip } : {}),
          dayFraction: dayFractionAt(
            spec,
            wrapPostcardAbsS(view.pos, spec.circumferenceM),
            view.timeS,
          ),
          origin,
        };
      }
      if (lastView) {
        const optionBStrip = resolvePostcardOptionBStripLabel(spec, lastView.pos);
        return {
          address: addressFromView(spec, app.address, lastView),
          ringClass: spec.ringClass,
          ...(specGen ? { generator: specGen } : {}),
          ...(optionBStrip ? { optionBStrip } : {}),
          dayFraction: dayFractionAt(
            spec,
            wrapPostcardAbsS(lastView.pos, spec.circumferenceM),
            lastView.timeS,
          ),
          origin,
        };
      }
      return {
        address: app.address,
        ringClass: spec.ringClass,
        ...(specGen ? { generator: specGen } : {}),
        dayFraction: app.address.t,
        origin,
      };
    },
  });

  return () => {
    if (stopped) return;
    stopped = true;
    safeCall(offView);
    safeCall(offRing);
    safeCall(() => workerCapture?.dispose());
    safeCall(() => handle.dispose());
  };
}
