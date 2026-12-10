// Task input-touch-and-drag-look (#381): the UiApi callbacks that connect the overlay's
// touch controls and reticle to the running input capture. `@arcward/ui` and
// `@arcward/input` must not import each other (both are low layers), so the page wires
// them here. Returns no callbacks unless the flag is on, so the touch panel stays hidden.
import type { UiApi } from '@arcward/ui';
import type { App } from '../app.ts';

export const TOUCH_FLAG = 'input-touch-and-drag-look';

type TouchApi = Pick<
  UiApi,
  'setVirtualAction' | 'isAiming' | 'subscribeAiming' | 'subscribeTouchStick'
>;

export function touchUiApi(
  app: Pick<App, 'flags' | 'input'>,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): TouchApi {
  if (!Array.isArray(app?.flags) || !app.flags.includes(TOUCH_FLAG)) return {};
  const aiming = (): boolean => {
    let locked = false;
    try {
      locked = Boolean(doc?.pointerLockElement);
    } catch {
      locked = false;
    }
    if (locked) return true;
    try {
      return app.input?.isLooking?.() === true;
    } catch {
      return false;
    }
  };
  return {
    setVirtualAction(action, down) {
      if (typeof action !== 'string' || typeof down !== 'boolean') return;
      try {
        app.input?.setVirtualAction?.(action, down);
      } catch {
        // Isolate input dispatch failures.
      }
    },
    isAiming: aiming,
    subscribeAiming(fn) {
      if (typeof fn !== 'function' || typeof app.input?.onLookingChange !== 'function') {
        return () => {};
      }
      try {
        return (
          app.input.onLookingChange(() => {
            try {
              fn(aiming());
            } catch {
              // Isolate listener errors.
            }
          }) ?? (() => {})
        );
      } catch {
        return () => {};
      }
    },
    subscribeTouchStick(fn) {
      if (typeof fn !== 'function' || typeof app.input?.onTouchStick !== 'function') {
        return () => {};
      }
      try {
        return app.input.onTouchStick(fn) ?? (() => {});
      } catch {
        return () => {};
      }
    },
  };
}
