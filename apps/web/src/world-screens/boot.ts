// Runtime bootstrap for `?flags=world-screens` (#4899: web-world-screen-atlas, design 44).
// Discovers the live `apps/web/src/ring-atlas` element, sets up a dedicated HTML-in-canvas host
// canvas when supported in Chrome + transfers its OffscreenCanvas to `render-bridge.ts`, poses the
// hand-held tablet relative to the camera, preserves native atlas opening when unsupported,
// forwards canvas pointer rays, and restores game focus on lowering.
import type { RingKey, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { probeWorldScreenSupport, TRANSIT_UI_FLAG } from '@arcward/ui';
import type { App } from '../app.ts';
import {
  createWorldScreenAtlasController,
  findLiveAtlasElement,
  type WorldScreenAtlasController,
  type WorldScreensPassTarget,
} from './atlas/model.ts';
import {
  createWorldScreenCockpitController,
  type WorldScreenCockpitController,
} from './cockpit/index.ts';
import type { WorldScreenBridgeDesc, WorldScreensPortPayload } from './render-bridge.ts';
import {
  createWorldScreenTransitBoardController,
  type WorldScreenTransitBoardController,
} from './transit-board/index.ts';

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
  getTransitBoardController(): WorldScreenTransitBoardController | null;
  getCockpitController(): WorldScreenCockpitController | null;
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
  > & { readonly flags?: readonly string[]; readonly sim?: App['sim'] },
  options: AttachWorldScreensOptions = {},
): WorldScreensBootHandle {
  const doc = options.doc ?? globalThis.document;
  if (!doc) {
    return {
      active: false,
      getController: () => null,
      getTransitBoardController: () => null,
      getCockpitController: () => null,
      stop() {},
    };
  }

  let activeSpec: RingSpec = app.spec ?? FALLBACK_SPEC;
  let stopped = false;
  let ctrl: WorldScreenAtlasController | null = null;
  let transitCtrl: WorldScreenTransitBoardController | null = null;
  let cockpitCtrl: WorldScreenCockpitController | null = null;
  let rafId = 0;
  let transitTimer: ReturnType<typeof setInterval> | null = null;
  let waitObserver: MutationObserver | null = null;
  const releaseStyle = acquireInlineStyle(doc);

  let atlasScreens: readonly WorldScreenBridgeDesc[] = [];
  let transitScreens: readonly WorldScreenBridgeDesc[] = [];
  let cockpitScreens: readonly WorldScreenBridgeDesc[] = [];
  let lastMergedRingKey: RingKey = ringKey(activeSpec);

  const flushMergedScreens = (rk: RingKey): void => {
    lastMergedRingKey = rk;
    const nonEmptyCount =
      (atlasScreens.length > 0 ? 1 : 0) +
      (transitScreens.length > 0 ? 1 : 0) +
      (cockpitScreens.length > 0 ? 1 : 0);
    const merged: readonly WorldScreenBridgeDesc[] =
      nonEmptyCount === 0
        ? []
        : nonEmptyCount === 1
          ? atlasScreens.length > 0
            ? atlasScreens
            : transitScreens.length > 0
              ? transitScreens
              : cockpitScreens
          : [...atlasScreens, ...transitScreens, ...cockpitScreens];
    options.pass?.setScreens(merged);
    if (!options.renderPort) return;
    try {
      options.renderPort.postMessage({
        type: 'setScreens',
        ringKey: rk,
        screens: merged,
      } satisfies WorldScreensPortPayload);
    } catch {
      // Ignore closed/stub MessagePort errors.
    }
  };

  // Multiplex `atlas` and `transit-board` screen lists so neither overwrites `latestScreens`
  // inside `render-bridge.ts` (`#4900`).
  const atlasPort = options.renderPort
    ? ({
        postMessage(msg: WorldScreensPortPayload, transfer?: Transferable[]) {
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'setScreens') {
            atlasScreens = msg.screens;
            flushMergedScreens(msg.ringKey);
            return;
          }
          if (msg.type === 'clear') {
            atlasScreens = [];
            flushMergedScreens(lastMergedRingKey);
            return;
          }
          try {
            if (transfer && transfer.length > 0) options.renderPort?.postMessage(msg, transfer);
            else options.renderPort?.postMessage(msg);
          } catch {
            // Ignore closed/stub MessagePort errors.
          }
        },
      } as unknown as MessagePort)
    : null;

  const atlasPass: WorldScreensPassTarget | undefined = options.pass
    ? {
        setScreens(screens) {
          atlasScreens = screens;
          flushMergedScreens(ringKey(activeSpec));
        },
        hitScreen(ray, maxDistanceM) {
          return options.pass?.hitScreen(ray, maxDistanceM) ?? null;
        },
      }
    : undefined;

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
    const currentView = app.readCurrentView?.();
    return {
      spec: activeSpec,
      pos: live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 12 },
      look: live?.look ?? cur?.look ?? ([0, 0] as const),
      fovDeg: app.fovDeg ?? 80,
      timeS: currentView?.timeS,
    };
  };

  const transitEnabled = Array.isArray(app.flags) && app.flags.includes(TRANSIT_UI_FLAG);
  if (transitEnabled) {
    transitCtrl = createWorldScreenTransitBoardController({
      doc,
      canvas,
      surfaceCanvas,
      transitEnabled: true,
      getView: readView,
      prefersReducedMotion: options.prefersReducedMotion,
      forcedUnsupported: options.forcedUnsupported,
      onScreensChange: (rk, screens) => {
        transitScreens = screens;
        flushMergedScreens(rk);
      },
      onUploadFrame: (rk, frame) => {
        if (!options.renderPort) return;
        try {
          const transfer = [...frame.transferables];
          const payload: WorldScreensPortPayload = { type: 'uploadFrame', ringKey: rk, frame };
          if (transfer.length > 0) options.renderPort.postMessage(payload, transfer);
          else options.renderPort.postMessage(payload);
        } catch {
          // Ignore closed/stub MessagePort errors.
        }
      },
    });
    transitCtrl.tick();
    transitTimer = setInterval(() => {
      if (!stopped) transitCtrl?.tick();
    }, 250);
  }

  const stopLoop = (): void => {
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  };

  const scheduleLoop = (): void => {
    if (stopped || rafId || typeof requestAnimationFrame !== 'function') return;
    const atlasNeeds = Boolean(ctrl && (ctrl.isRaised() || ctrl.getRaiseProgress() > 0));
    const cockpitNeeds = Boolean(cockpitCtrl?.isActive());
    if (!atlasNeeds && !cockpitNeeds) return;
    const step = (): void => {
      rafId = 0;
      if (stopped) return;
      if (ctrl && (ctrl.isRaised() || ctrl.getRaiseProgress() > 0)) {
        ctrl.tick();
      }
      if (cockpitCtrl?.isActive()) {
        cockpitCtrl.tick();
      }
      const more =
        Boolean(ctrl && (ctrl.isRaised() || ctrl.getRaiseProgress() > 0)) ||
        Boolean(cockpitCtrl?.isActive());
      if (more) {
        rafId = requestAnimationFrame(step);
      }
    };
    rafId = requestAnimationFrame(step);
  };

  cockpitCtrl = createWorldScreenCockpitController({
    doc,
    app: app as Pick<App, 'sim' | 'flags' | 'spec'>,
    canvas,
    surfaceCanvas,
    getView: readView,
    prefersReducedMotion: options.prefersReducedMotion,
    forcedUnsupported: options.forcedUnsupported,
    onActiveChange: (active) => {
      obs.event('world-screens.cockpit', { active });
      if (active) scheduleLoop();
    },
    onScreensChange: (rk, screens) => {
      cockpitScreens = screens;
      flushMergedScreens(rk);
    },
    onUploadFrame: (rk, frame) => {
      if (!options.renderPort) return;
      try {
        const transfer = [...frame.transferables];
        const payload: WorldScreensPortPayload = { type: 'uploadFrame', ringKey: rk, frame };
        if (transfer.length > 0) options.renderPort.postMessage(payload, transfer);
        else options.renderPort.postMessage(payload);
      } catch {
        // Ignore closed/stub MessagePort errors.
      }
    },
  });
  cockpitCtrl.tick();
  if (cockpitCtrl.isActive()) scheduleLoop();

  const bindController = (atlasElement: HTMLElement): void => {
    if (stopped || ctrl) return;
    ctrl = createWorldScreenAtlasController({
      doc,
      canvas,
      surfaceCanvas,
      renderPort: atlasPort,
      atlasElement,
      pass: atlasPass,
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
    const hit = ctrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'move', {
      pointerType: 'mouse',
    });
    if (!hit) {
      transitCtrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'move', { pointerType: 'mouse' });
    }
  };
  const onPointerDown = (ev: Event): void => {
    const pe = ev as PointerEvent;
    const hit = ctrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'down', {
      button: pe.button,
      buttons: pe.buttons,
    });
    if (!hit) {
      transitCtrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'down', {
        button: pe.button,
        buttons: pe.buttons,
      });
    }
  };
  const onPointerUp = (ev: Event): void => {
    const pe = ev as PointerEvent;
    const hit = ctrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'up', {
      button: pe.button,
      buttons: pe.buttons,
    });
    if (!hit) {
      transitCtrl?.handleCanvasPointer(pe.clientX, pe.clientY, 'up', {
        button: pe.button,
        buttons: pe.buttons,
      });
    }
  };
  const onClick = (ev: Event): void => {
    const me = ev as MouseEvent;
    const hit = ctrl?.handleCanvasPointer(me.clientX, me.clientY, 'click', { button: me.button });
    if (!hit) {
      transitCtrl?.handleCanvasPointer(me.clientX, me.clientY, 'click', { button: me.button });
    }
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
    transitCtrl?.tick();
    cockpitCtrl?.tick();
  });

  return {
    get active(): boolean {
      return !stopped;
    },
    getController: () => ctrl,
    getTransitBoardController: () => transitCtrl,
    getCockpitController: () => cockpitCtrl,
    stop(): void {
      if (stopped) return;
      stopped = true;
      stopLoop();
      if (transitTimer !== null) {
        clearInterval(transitTimer);
        transitTimer = null;
      }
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
      transitCtrl?.stop();
      transitCtrl = null;
      cockpitCtrl?.stop();
      cockpitCtrl = null;
      atlasScreens = [];
      transitScreens = [];
      cockpitScreens = [];
      workerHost?.dispose();
      releaseStyle();
    },
  };
}
