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
  doc: Document | null = typeof document !== 'undefined' ? document : null,
): TouchApi {
  if (!app || !Array.isArray(app.flags) || !app.flags.includes(TOUCH_FLAG)) return {};
  const aiming = (): boolean =>
    (doc?.pointerLockElement ?? null) !== null || app.input?.isLooking() === true;
  return {
    setVirtualAction(action, down) {
      app.input?.setVirtualAction(action, down);
    },
    isAiming: aiming,
    subscribeAiming(fn) {
      if (typeof fn !== 'function') return () => {};
      return app.input?.onLookingChange(() => fn(aiming())) ?? (() => {});
    },
    subscribeTouchStick(fn) {
      if (typeof fn !== 'function') return () => {};
      return app.input?.onTouchStick(fn) ?? (() => {});
    },
  };
}
