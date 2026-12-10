// Tiny zero-dependency registry linking `?flags=instant-class-switch` to `ui-onboarding-and-privacy`
// without pulling worldgen/sim terrain evaluators into the initial page boot bundle (#179).
import type { RingClass } from '@arcward/core';
import type { App } from '../app.ts';

export type PresetSwitchHandler = (ringClass: RingClass, opts: { preserveView: boolean }) => void;

const INSTANT_CLASS_SWITCH_FLAG = 'instant-class-switch';

const handlers = new WeakMap<App, PresetSwitchHandler>();
const pendingSwaps = new WeakMap<App, { ringClass: RingClass; opts: { preserveView: boolean } }>();
const disposed = new WeakSet<App>();

function isValidApp(app: App): boolean {
  return Boolean(app && typeof app === 'object' && !Array.isArray(app));
}

function isInstantClassSwitchFlagOn(app: App): boolean {
  return Array.isArray(app.flags) && app.flags.includes(INSTANT_CLASS_SWITCH_FLAG);
}

/** Registers `handler` while `?flags=instant-class-switch` is active; returns a disposer. */
export function registerInstantClassSwitch(app: App, handler: PresetSwitchHandler): () => void {
  if (!isValidApp(app) || typeof handler !== 'function') {
    return () => {};
  }
  disposed.delete(app);
  handlers.set(app, handler);
  const queued = pendingSwaps.get(app);
  if (queued) {
    pendingSwaps.delete(app);
    try {
      handler(queued.ringClass, queued.opts);
    } catch {
      // Isolate queued pre-registration swaps so flag apply() finishes cleanly.
    }
  }
  return () => {
    if (handlers.get(app) === handler) {
      handlers.delete(app);
      pendingSwaps.delete(app);
      disposed.add(app);
    }
  };
}

/**
 * Returns `{ switchPreset }` whenever the bridge is registered OR `instant-class-switch` is
 * enabled on `app.flags` (including before `applyFlagsStaggered` finishes deferred flags).
 */
export function instantClassSwitchUiApi(app: App): { switchPreset?: PresetSwitchHandler } {
  if (!isValidApp(app)) return {};
  const registered = handlers.get(app);
  if (!registered && (disposed.has(app) || !isInstantClassSwitchFlagOn(app))) return {};
  return {
    switchPreset(ringClass, opts) {
      const live = handlers.get(app);
      if (live) {
        live(ringClass, opts);
        return;
      }
      if (!disposed.has(app) && isInstantClassSwitchFlagOn(app)) {
        pendingSwaps.set(app, { ringClass, opts });
      }
    },
  };
}
