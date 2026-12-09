// Task ui-mobile-layout (#382): tells the overlay whether it may use the phone layout.
// The layout itself (and the check for a phone-sized, coarse-pointer screen) is in
// `@arcward/ui`; this only passes the flag through, so the laptop overlay is unchanged
// unless `?flags=ui-mobile-layout` is on.
import type { UiApi } from '@arcward/ui';
import type { App } from '../app.ts';

export const MOBILE_LAYOUT_FLAG = 'ui-mobile-layout';

export function mobileLayoutUiApi(app: Pick<App, 'flags'>): Pick<UiApi, 'mobileLayout'> {
  return Array.isArray(app?.flags) && app.flags.includes(MOBILE_LAYOUT_FLAG)
    ? { mobileLayout: true }
    : {};
}
