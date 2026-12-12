// Runtime bootstrap for `?flags=world-screens` (#4899: web-world-screen-atlas, design 44).
// Discovers the live `apps/web/src/ring-atlas` element, sets up a dedicated HTML-in-canvas host
// canvas when supported in Chrome + transfers its OffscreenCanvas to `render-bridge.ts`, poses the
// hand-held tablet relative to the camera, preserves native atlas opening when unsupported,
// forwards canvas pointer rays, and restores game focus on lowering.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { probeWorldScreenSupport } from '@arcward/ui';
import type { App } from '../app.ts';
import {
  createWorldScreenAtlasController,
  findLiveAtlasElement,
  type WorldScreenAtlasController,
  type WorldScreensPassTarget,
} from './atlas/model.ts';

const STYLE_ATTR = 'data-aw-world-screen-atlas-style';
const FALLBACK_SPEC: RingSpec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;

export const WORLD_SCREEN_ATLAS_CSS = `
dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"] {
  position: static;
  margin: 0;
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  box-sizing: border-box;
  overflow: auto;
}
dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"][open] {
  display: block;
}
html.aw-clean dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"],
body.aw-clean dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"],
.aw-ui.aw-clean dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"] {
  display: none;
}
`;

export interface AttachWorldScreensOptions {
  readonly doc?: Document;
  readonly canvas?: HTMLCanvasElement | null;
  readonly surfaceCanvas?: HTMLCanvasElement | null;
  readonly renderPort?: MessagePort | null;
  readonly atlasElement?: HTMLElement | null;
  readonly pass?: WorldScreensPassTarget;
  readonly prefersReducedMotion?: boolean;
  readonly forcedUnsupported?: boolean;
}

export interface WorldScreensBootHandle {
  readonly active: boolean;
  getController(): WorldScreenAtlasController | null;
  stop(): void;
}

function acquireInlineStyle(doc: Document): () => void {
  const head = doc.head ?? doc.documentElement;
  if (!head || typeof doc.createElement !== 'function') return () => {};
  const existing = doc.querySelector?.(`style[${STYLE_ATTR}]`) as HTMLStyleElement | null;
  if (existing) {
    const count = Number(existing.getAttribute(STYLE_ATTR) || '1');
    existing.setAttribute(STYLE_ATTR, String(count + 1));
    return () => {
      const next = Number(existing.getAttribute(STYLE_ATTR) || '1') - 1;
      if (next <= 0) existing.remove();
      else existing.setAttribute(STYLE_ATTR, String(next));
    };
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = WORLD_SCREEN_ATLAS_CSS;
  head.appendChild(style);
  return () => {
    const next = Number(style.getAttribute(STYLE_ATTR) || '1') - 1;
    if (next <= 0) style.remove();
    else style.setAttribute(STYLE_ATTR, String(next));
  };
}

function createWorkerHostCanvas(
  doc: Document,
  renderPort: MessagePort | null | undefined,
  forcedUnsupported: boolean | undefined,
): { readonly canvas: HTMLCanvasElement; dispose(): void } | null {
  if (forcedUnsupported || !renderPort || typeof doc.createElement !== 'function') return null;
  const host = doc.createElement('canvas');
  host.width = 512;
  host.height = 384;
  host.setAttribute('content', 'drawable');
  host.setAttribute('aria-hidden', 'true');
  host.tabIndex = -1;
  host.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
  if (!probeWorldScreenSupport(host).supported) return null;
  if (typeof host.transferControlToOffscreen !== 'function') return null;

  (doc.body ?? doc.documentElement)?.appendChild(host);
  try {
    const offscreen = host.transferControlToOffscreen();
    renderPort.postMessage({ type: 'initHostCanvas', offscreen }, [offscreen]);
    return {
      canvas: host,
      dispose() {
        host.remove();
      },
    };
  } catch {
    host.remove();
    return null;
  }
}

export function attachWorldScreens(
  app: Pick<
    App,
    'spec' | 'fovDeg' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'
  >,
  options: AttachWorldScreensOptions = {},
): WorldScreensBootHandle {
  const doc = options.doc ?? globalThis.document;
  if (!doc) {
    return { active: false, getController: () => null, stop() {} };
  }

  let activeSpec: RingSpec = app.spec ?? FALLBACK_SPEC;
  let stopped = false;
  let ctrl: WorldScreenAtlasController | null = null;
  let rafId = 0;
  let waitObserver: MutationObserver | null = null;
  const releaseStyle = acquireInlineStyle(doc);

  const canvas =
    options.canvas !== undefined
      ? options.canvas
      : ((doc.querySelector?.('canvas[content="drawable"], canvas[layoutsubtree]') ??
          doc.querySelector?.('canvas') ??
          null) as HTMLCanvasElement | null);

  const workerHost =
    options.surfaceCanvas === undefined
      ? createWorkerHostCanvas(doc, options.renderPort, options.forcedUnsupported)
      : null;
  const surfaceCanvas = options.surfaceCanvas ?? workerHost?.canvas ?? canvas;

  const readView = () => {
    const live = app.readLiveView?.();
    const cur = live ? null : app.readCurrentView?.();
    return {
      spec: activeSpec,
      pos: live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 12 },
      look: live?.look ?? cur?.look ?? ([0, 0] as const),
      fovDeg: app.fovDeg ?? 80,
    };
  };

  const stopLoop = (): void => {
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  };

  const scheduleLoop = (): void => {
    if (stopped || rafId || typeof requestAnimationFrame !== 'function' || !ctrl) return;
    const step = (): void => {
      rafId = 0;
      if (stopped || !ctrl) return;
      ctrl.tick();
      if (ctrl.isRaised() || ctrl.getRaiseProgress() > 0) {
        rafId = requestAnimationFrame(step);
      }
    };
    rafId = requestAnimationFrame(step);
  };

  const bindController = (atlasElement: HTMLElement): void => {
    if (stopped || ctrl) return;
    ctrl = createWorldScreenAtlasController({
      doc,
      canvas,
      surfaceCanvas,
      renderPort: options.renderPort,
      atlasElement,
      pass: options.pass,
      getView: readView,
      exitPointerLock: app.exitPointerLock,
      prefersReducedMotion: options.prefersReducedMotion,
      forcedUnsupported: options.forcedUnsupported,
      onStateChange: ({ raised, route }) => {
        obs.event('world-screens.atlas', { raised, route });
        if (raised) scheduleLoop();
      },
    });
    if (ctrl.isRaised()) scheduleLoop();
  };

  const initialAtlas = options.atlasElement ?? findLiveAtlasElement(doc);
  if (initialAtlas) {
    bindController(initialAtlas);
  } else if (typeof MutationObserver === 'function' && (doc.body ?? doc.documentElement)) {
    waitObserver = new MutationObserver(() => {
      if (stopped || ctrl) return;
      const found = findLiveAtlasElement(doc);
      if (found) {
        waitObserver?.disconnect();
        waitObserver = null;
        bindController(found);
      }
    });
    waitObserver.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true });
  }

  const onPointerMove = (ev: Event): void => {
    const pe = ev as PointerEvent;
    ctrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'move', { pointerType: 'mouse' });
  };
  const onPointerDown = (ev: Event): void => {
    const pe = ev as PointerEvent;
    ctrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'down', {
      button: pe.button,
      buttons: pe.buttons,
    });
  };
  const onPointerUp = (ev: Event): void => {
    const pe = ev as PointerEvent;
    ctrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'up', {
      button: pe.button,
      buttons: pe.buttons,
    });
  };
  const onClick = (ev: Event): void => {
    const me = ev as MouseEvent;
    ctrl?.handleCanvasPointer(me.clientX, me.clientY, 'click', { button: me.button });
  };

  canvas?.addEventListener('pointermove', onPointerMove);
  canvas?.addEventListener('pointerdown', onPointerDown);
  canvas?.addEventListener('pointerup', onPointerUp);
  canvas?.addEventListener('click', onClick);

  const win = doc.defaultView;
  const onWindowKeyDown = (ev: Event): void => {
    if (stopped || !ctrl) return;
    const ke = ev as KeyboardEvent;
    if (ke.code === 'Escape' || ke.key === 'Escape' || ke.code === 'KeyZ') {
      ctrl.syncOpenFromElement();
    }
  };
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const offRing = app.onRingChange?.((next) => {
    activeSpec = next?.spec ?? activeSpec;
    if (ctrl?.isRaised()) ctrl.tick();
  });

  return {
    get active(): boolean {
      return !stopped;
    },
    getController: () => ctrl,
    stop(): void {
      if (stopped) return;
      stopped = true;
      stopLoop();
      waitObserver?.disconnect();
      waitObserver = null;
      offRing?.();
      win?.removeEventListener?.('keydown', onWindowKeyDown, true);
      canvas?.removeEventListener('pointermove', onPointerMove);
      canvas?.removeEventListener('pointerdown', onPointerDown);
      canvas?.removeEventListener('pointerup', onPointerUp);
      canvas?.removeEventListener('click', onClick);
      ctrl?.stop();
      ctrl = null;
      workerHost?.dispose();
      releaseStyle();
    },
  };
}
