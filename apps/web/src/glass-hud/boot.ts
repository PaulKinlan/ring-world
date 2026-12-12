// Runtime bootstrap for `?flags=glass-hud` (`#5378`, Design 66).
// Connects `createGlassHudController` to `app`, observes Clean View / accessibility preference
// events, forwards ring switches, and runs rAF sync ONLY while HTML-in-Canvas is supported.
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createGlassHudController,
  type GlassHudController,
  type GlassHudControllerOptions,
} from './controller.ts';

export interface AttachGlassHudOptions {
  readonly doc?: Document;
  readonly root?: ParentNode | null;
  readonly canvas?: HTMLCanvasElement | null;
  readonly surfaceCanvas?: HTMLCanvasElement | null;
  readonly renderPort?: MessagePort | null;
  readonly directPass?: GlassHudControllerOptions['directPass'];
  readonly directDevice?: GPUDevice | null;
  readonly prefersReducedMotion?: boolean;
  readonly prefersHighContrast?: boolean;
  readonly forcedColors?: boolean;
  readonly forcedUnsupported?: boolean;
}

export interface GlassHudBootHandle {
  readonly controller: GlassHudController;
  stop(): void;
}

const RESYNC_DOC_EVENTS = [
  'arcward:a11y-settings',
  'arcward:options-change',
  'arcward:clean-view',
] as const;

/** Mounts the HTML-in-Canvas Frosted-Glass HUD controller and cleans up on flag teardown. */
export function attachGlassHud(
  app: Pick<App, 'spec' | 'onRingChange'>,
  options: AttachGlassHudOptions = {},
): GlassHudBootHandle {
  const doc = options.doc ?? globalThis.document;
  const win = doc?.defaultView;
  const canvas =
    options.canvas !== undefined
      ? options.canvas
      : ((doc?.querySelector?.('canvas[content="drawable"], canvas[layoutsubtree]') ??
          doc?.querySelector?.('canvas') ??
          null) as HTMLCanvasElement | null);

  const controller = createGlassHudController({
    doc,
    root: options.root,
    canvas,
    surfaceCanvas: options.surfaceCanvas,
    renderPort: options.renderPort,
    directPass: options.directPass,
    directDevice: options.directDevice,
    spec: app.spec,
    prefersReducedMotion: options.prefersReducedMotion,
    prefersHighContrast: options.prefersHighContrast,
    forcedColors: options.forcedColors,
    forcedUnsupported: options.forcedUnsupported,
  });

  let stopped = false;
  let rafId = 0;

  const stopLoop = (): void => {
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  };

  const scheduleNextFrame = (): void => {
    if (stopped || rafId || typeof requestAnimationFrame !== 'function') return;
    const state = controller.getState();
    if (!state.support.supported || state.mode === 'disposed') return;
    rafId = requestAnimationFrame((nowMs) => {
      rafId = 0;
      if (stopped) return;
      const next = controller.tick(nowMs);
      if (next.support.supported && next.mode !== 'dom-fallback' && next.mode !== 'disposed') {
        scheduleNextFrame();
      }
    });
  };

  const onSyncEvent = (): void => {
    if (stopped) return;
    const state = controller.tick();
    if (state.support.supported && state.mode !== 'dom-fallback') {
      scheduleNextFrame();
    }
  };

  for (const type of RESYNC_DOC_EVENTS) {
    doc?.addEventListener?.(type, onSyncEvent);
  }
  win?.addEventListener?.('resize', onSyncEvent);

  const offRing = app.onRingChange?.((next) => {
    if (!stopped && next?.spec) {
      controller.setRingKey(ringKey(next.spec));
    }
  });

  scheduleNextFrame();

  return {
    controller,
    stop() {
      if (stopped) return;
      stopped = true;
      stopLoop();
      for (const type of RESYNC_DOC_EVENTS) {
        doc?.removeEventListener?.(type, onSyncEvent);
      }
      win?.removeEventListener?.('resize', onSyncEvent);
      offRing?.();
      controller.dispose();
    },
  };
}
