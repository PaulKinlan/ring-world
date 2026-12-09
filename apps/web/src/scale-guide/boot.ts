// Lazy runtime for ?flags=scale-guide (#167): attaches the Scale Comparator overlay,
// tracks live view pose (shared ViewSnapshot or copy-fallback sim.on('view')), handles `K`,
// suppresses cleanly during `?benchShot=1` or `.aw-ui.aw-clean` (`H`), and tears down cleanly.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { createScaleGuideOverlay, type ScaleGuideOverlayHandle } from './overlay.ts';

const DEG_TO_RAD = Math.PI / 180;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return type !== 'button' && type !== 'checkbox' && type !== 'radio' && type !== 'range';
  }
  return false;
}

export function isBenchShotSearch(search: string | undefined): boolean {
  if (!search) return false;
  return new URLSearchParams(search).get('benchShot') === '1';
}

export function attachScaleGuide(app: App, doc: Document = document): () => void {
  const win = doc.defaultView ?? globalThis;
  if (isBenchShotSearch(win.location?.search)) {
    return () => {};
  }

  let disposed = false;
  let overlay: ScaleGuideOverlayHandle | null = null;
  let rafId = 0;
  let fallbackYawRad = (app.address.look?.[0] ?? 0) * DEG_TO_RAD;
  let fallbackPitchRad = (app.address.look?.[1] ?? 0) * DEG_TO_RAD;
  let fallbackUM = 0;
  let unsubscribeView: (() => void) | undefined;
  let unsubscribeRing: (() => void) | undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    if (!overlay || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    if (
      isEditableTarget(e.target) ||
      (typeof doc.querySelector === 'function' && doc.querySelector('dialog[open]'))
    ) {
      return;
    }
    if (e.code === 'KeyV') {
      e.preventDefault();
      overlay.toggle();
    }
  };

  const paint = () => {
    if (disposed || !overlay) return;
    const live = app.readLiveView();
    const yawRad = live ? live.look[0] : fallbackYawRad;
    const pitchRad = live ? live.look[1] : fallbackPitchRad;
    const uM = live ? live.pos.u : fallbackUM;
    overlay.update(
      { yawRad, pitchRad, uM },
      win.innerWidth || doc.documentElement.clientWidth,
      win.innerHeight || doc.documentElement.clientHeight,
    );
  };

  const mountForSpec = (spec: RingSpec, visible: boolean) => {
    overlay?.destroy();
    overlay = createScaleGuideOverlay(doc, spec, (on) => {
      obs.event('scale_guide.toggle', { on, ringClass: spec.ringClass });
      if (on) paint();
    });
    if (!visible) overlay.setVisible(false);
    paint();
  };

  const loop = () => {
    if (disposed) return;
    paint();
    rafId = win.requestAnimationFrame(loop);
  };

  void app.started.then((ok) => {
    if (disposed || !ok || !app.spec) return;
    mountForSpec(app.spec, true);
    if (app.sim) {
      unsubscribeView = app.sim.on('view', (msg) => {
        fallbackYawRad = msg.look[0];
        fallbackPitchRad = msg.look[1];
        fallbackUM = msg.pos.u;
      });
    }
    unsubscribeRing = app.onRingChange?.((next) => {
      if (disposed) return;
      const wasVisible = overlay ? overlay.isVisible() : true;
      mountForSpec(next.spec, wasVisible);
    });
    win.addEventListener('keydown', onKeyDown);
    rafId = win.requestAnimationFrame(loop);
  });

  return () => {
    if (disposed) return;
    disposed = true;
    if (rafId) win.cancelAnimationFrame(rafId);
    win.removeEventListener('keydown', onKeyDown);
    unsubscribeRing?.();
    unsubscribeRing = undefined;
    unsubscribeView?.();
    unsubscribeView = undefined;
    overlay?.destroy();
    overlay = null;
  };
}
