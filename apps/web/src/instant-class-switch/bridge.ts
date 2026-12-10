// Tiny zero-dependency registry linking `?flags=instant-class-switch` to `ui-onboarding-and-privacy`
// without pulling worldgen/sim terrain evaluators into the initial page boot bundle (#179).
import type { RingClass } from '@arcward/core';
import type { App } from '../app.ts';

export type PresetSwitchHandler = (ringClass: RingClass, opts: { preserveView: boolean }) => void;

const handlers = new WeakMap<App, PresetSwitchHandler>();

/** Registers `handler` while `?flags=instant-class-switch` is active; returns a disposer. */
export function registerInstantClassSwitch(app: App, handler: PresetSwitchHandler): () => void {
  if (!app || typeof app !== 'object' || Array.isArray(app) || typeof handler !== 'function') {
    return () => {};
  }
  handlers.set(app, handler);
  return () => {
    if (handlers.get(app) === handler) handlers.delete(app);
  };
}

/** Returns `{ switchPreset }` only when `?flags=instant-class-switch` has registered a handler for `app`. */
export function instantClassSwitchUiApi(app: App): { switchPreset?: PresetSwitchHandler } {
  if (!app || typeof app !== 'object' || Array.isArray(app)) return {};
  const handler = handlers.get(app);
  if (!handler) return {};
  return {
    switchPreset(ringClass, opts) {
      handlers.get(app)?.(ringClass, opts);
    },
  };
}
