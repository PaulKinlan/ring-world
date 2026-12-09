// Wires runtime render quality switching (?q=low|high) and backing resolution updates
// from `App` into `@arcward/ui` perf-hud (#300).
import type { UiApi } from '@arcward/ui';
import type { App } from '../app.ts';

type QualityApi = Pick<UiApi, 'getQualityInfo' | 'subscribeQuality' | 'setQuality'>;

export function qualityUiApi(
  app: Pick<App, 'backingSize' | 'setQuality' | 'onQualityChange'>,
): QualityApi {
  if (!app) return {};
  return {
    getQualityInfo: () => app.backingSize,
    subscribeQuality: (fn) =>
      typeof fn === 'function' && typeof app.onQualityChange === 'function'
        ? app.onQualityChange(fn)
        : () => {},
    setQuality: (quality) => {
      app.setQuality?.(quality);
    },
  };
}
