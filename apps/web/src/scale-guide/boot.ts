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
    return (
      type !== 'button' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'range' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'file' &&
      type !== 'image' &&
      type !== 'color' &&
      type !== 'hidden'
    );
  }
  return false;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown throws so remaining listeners and DOM clean up.
  }
}

export function shouldIgnoreScaleGuideHotkey(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (
    !e ||
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    (e as { keyCode?: number }).keyCode === 229
  ) {
    return true;
  }
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return true;
  const pathTarget =
    typeof e.composedPath === 'function' ? (e.composedPath()[0] as EventTarget | undefined) : null;
  if (
    isEditableTarget(pathTarget ?? null) ||
    isEditableTarget(e.target) ||
    isEditableTarget(doc?.activeElement ?? null)
  ) {
    return true;
  }
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open]') !== null) return true;
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) return true;
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
    } catch {
      // Ignore querySelector errors on stub documents.
    }
  }
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc?.body?.classList?.contains('aw-clean')) return true;
  return false;
}

export function isBenchShotSearch(search: string | undefined): boolean {
  if (typeof search !== 'string' || !search) return false;
  try {
    return new URLSearchParams(search).get('benchShot') === '1';
  } catch {
    return false;
  }
}

export function attachScaleGuide(app: App, doc: Document = document): () => void {
  const win = doc.defaultView ?? globalThis;
  if (isBenchShotSearch(win.location?.search)) {
    return () => {};
  }

  let disposed = false;
  let overlay: ScaleGuideOverlayHandle | null = null;
  let rafId = 0;
  const initYaw = app.address?.look?.[0];
  const initPitch = app.address?.look?.[1];
  let fallbackYawRad = Number.isFinite(initYaw) ? (initYaw as number) * DEG_TO_RAD : 0;
  let fallbackPitchRad = Number.isFinite(initPitch) ? (initPitch as number) * DEG_TO_RAD : 0;
  let fallbackUM = 0;
  let unsubscribeView: (() => void) | undefined;
  let unsubscribeRing: (() => void) | undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    if (disposed || !overlay || e?.code !== 'KeyV') return;
    if (shouldIgnoreScaleGuideHotkey(e, doc)) return;
    e.preventDefault();
    overlay.toggle();
  };

  const paint = () => {
    if (disposed || !overlay) return;
    let live: ReturnType<App['readLiveView']> = null;
    try {
      live = app.readLiveView?.() ?? null;
    } catch {
      live = null;
    }
    const yawRad =
      live && Array.isArray(live.look) && Number.isFinite(live.look[0])
        ? live.look[0]
        : fallbackYawRad;
    const pitchRad =
      live && Array.isArray(live.look) && Number.isFinite(live.look[1])
        ? live.look[1]
        : fallbackPitchRad;
    const uM = live?.pos && Number.isFinite(live.pos.u) ? live.pos.u : fallbackUM;
    const w =
      Number.isFinite(win?.innerWidth) && win.innerWidth > 0
        ? win.innerWidth
        : doc.documentElement?.clientWidth || 0;
    const h =
      Number.isFinite(win?.innerHeight) && win.innerHeight > 0
        ? win.innerHeight
        : doc.documentElement?.clientHeight || 0;
    overlay.update({ yawRad, pitchRad, uM }, w, h);
  };

  const mountForSpec = (spec: RingSpec, visible: boolean) => {
    safeCall(() => overlay?.destroy());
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
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(loop);
    }
  };

  void app.started
    .then((ok) => {
      if (disposed || !ok || !app.spec) return;
      mountForSpec(app.spec, true);
      if (app.sim) {
        unsubscribeView = app.sim.on('view', (msg) => {
          if (disposed || !msg) return;
          if (Array.isArray(msg.look)) {
            if (Number.isFinite(msg.look[0])) fallbackYawRad = msg.look[0];
            if (Number.isFinite(msg.look[1])) fallbackPitchRad = msg.look[1];
          }
          if (msg.pos && Number.isFinite(msg.pos.u)) fallbackUM = msg.pos.u;
        });
      }
      unsubscribeRing = app.onRingChange?.((next) => {
        if (disposed || !next?.spec) return;
        const wasVisible = overlay ? overlay.isVisible() : true;
        mountForSpec(next.spec, wasVisible);
      });
      if (typeof win?.addEventListener === 'function') {
        win.addEventListener('keydown', onKeyDown);
      }
      if (typeof win?.requestAnimationFrame === 'function') {
        rafId = win.requestAnimationFrame(loop);
      }
    })
    .catch(() => {
      // Startup failure: stay detached cleanly without unhandled rejection.
    });

  return () => {
    if (disposed) return;
    disposed = true;
    const activeRaf = rafId;
    rafId = 0;
    if (activeRaf && typeof win?.cancelAnimationFrame === 'function') {
      safeCall(() => win.cancelAnimationFrame(activeRaf));
    }
    if (typeof win?.removeEventListener === 'function') {
      safeCall(() => win.removeEventListener('keydown', onKeyDown));
    }
    const offRing = unsubscribeRing;
    unsubscribeRing = undefined;
    safeCall(offRing);
    const offView = unsubscribeView;
    unsubscribeView = undefined;
    safeCall(offView);
    const activeOverlay = overlay;
    overlay = null;
    safeCall(() => activeOverlay?.destroy());
  };
}
