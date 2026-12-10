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
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = typeof el.type === 'string' ? el.type.toLowerCase() : '';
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
  if (typeof el.getAttribute === 'function') {
    try {
      const role = el.getAttribute('role');
      if (
        role === 'textbox' ||
        role === 'searchbox' ||
        role === 'combobox' ||
        role === 'spinbutton'
      ) {
        return true;
      }
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ce !== 'false') return true;
    } catch {
      // Ignore synthetic node attribute throws.
    }
  }
  if (typeof el.closest === 'function') {
    try {
      if (el.closest('[contenteditable]:not([contenteditable="false"])')) return true;
    } catch {
      // Ignore synthetic closest throws.
    }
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
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableTarget((path[i] as EventTarget | undefined) ?? null)) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath errors.
    }
  }
  if (isEditableTarget(e.target) || isEditableTarget(doc?.activeElement ?? null)) {
    return true;
  }
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open]') !== null) return true;
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) return true;
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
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
  let searchStr: string | undefined;
  try {
    searchStr = win.location?.search;
  } catch {
    searchStr = undefined;
  }
  if (isBenchShotSearch(searchStr)) {
    return () => {};
  }

  let disposed = false;
  let overlay: ScaleGuideOverlayHandle | null = null;
  let rafId = 0;
  let started = false;
  const initYaw = app.address?.look?.[0];
  const initPitch = app.address?.look?.[1];
  let fallbackYawRad = Number.isFinite(initYaw) ? (initYaw as number) * DEG_TO_RAD : 0;
  let fallbackPitchRad = Number.isFinite(initPitch) ? (initPitch as number) * DEG_TO_RAD : 0;
  let fallbackUM = 0;
  let unsubscribeView: (() => void) | undefined;
  let unsubscribeRing: (() => void) | undefined;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc.hidden);
    } catch {
      return false;
    }
  };

  const stopLoop = () => {
    const activeRaf = rafId;
    rafId = 0;
    if (activeRaf && typeof win?.cancelAnimationFrame === 'function') {
      safeCall(() => win.cancelAnimationFrame(activeRaf));
    }
  };

  const scheduleLoop = () => {
    if (disposed || !started || rafId !== 0 || !overlay?.isVisible() || isDocHidden()) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      try {
        rafId = win.requestAnimationFrame(loop);
      } catch {
        rafId = 0;
      }
    }
  };

  const onVisibilityChange = () => {
    if (disposed || !started) return;
    if (isDocHidden()) {
      stopLoop();
    } else if (overlay?.isVisible()) {
      paint();
      scheduleLoop();
    }
  };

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
      try {
        obs.event('scale_guide.toggle', { on, ringClass: spec.ringClass });
      } catch {
        // Isolate telemetry failures cleanly.
      }
      if (on) {
        paint();
        scheduleLoop();
      } else {
        stopLoop();
      }
    });
    if (!visible) overlay.setVisible(false);
    paint();
    if (visible) scheduleLoop();
    else stopLoop();
  };

  const loop = () => {
    rafId = 0;
    if (disposed || !overlay?.isVisible() || isDocHidden()) return;
    paint();
    scheduleLoop();
  };

  void app.started
    .then((ok) => {
      if (disposed || !ok || !app.spec) return;
      started = true;
      mountForSpec(app.spec, true);
      if (app.sim && typeof app.sim.on === 'function') {
        try {
          unsubscribeView = app.sim.on('view', (msg) => {
            if (disposed || !msg) return;
            if (Array.isArray(msg.look)) {
              if (Number.isFinite(msg.look[0])) fallbackYawRad = msg.look[0];
              if (Number.isFinite(msg.look[1])) fallbackPitchRad = msg.look[1];
            }
            if (msg.pos && Number.isFinite(msg.pos.u)) fallbackUM = msg.pos.u;
          });
        } catch {
          unsubscribeView = undefined;
        }
      }
      try {
        unsubscribeRing = app.onRingChange?.((next) => {
          if (disposed || !next?.spec) return;
          const wasVisible = overlay ? overlay.isVisible() : true;
          mountForSpec(next.spec, wasVisible);
        });
      } catch {
        unsubscribeRing = undefined;
      }
      if (typeof win?.addEventListener === 'function') {
        safeCall(() => win.addEventListener('keydown', onKeyDown));
      }
      if (typeof doc.addEventListener === 'function') {
        safeCall(() => doc.addEventListener('visibilitychange', onVisibilityChange));
      }
      scheduleLoop();
    })
    .catch(() => {
      // Startup failure: stay detached cleanly without unhandled rejection.
    });

  return () => {
    if (disposed) return;
    disposed = true;
    stopLoop();
    if (typeof win?.removeEventListener === 'function') {
      safeCall(() => win.removeEventListener('keydown', onKeyDown));
    }
    if (typeof doc.removeEventListener === 'function') {
      safeCall(() => doc.removeEventListener('visibilitychange', onVisibilityChange));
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
