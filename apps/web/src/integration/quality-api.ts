// Wires runtime render quality switching (?q=low|high) and backing resolution updates
// from `App` into `@arcward/ui` perf-hud (#300).
import type { UiApi } from '@arcward/ui';
import type { App } from '../app.ts';

type QualityApi = Pick<UiApi, 'getQualityInfo' | 'subscribeQuality' | 'setQuality'>;

export function qualityUiApi(
  app: Pick<App, 'backingSize' | 'setQuality' | 'onQualityChange'>,
): QualityApi {
  return {
    getQualityInfo: () => app?.backingSize,
    subscribeQuality: (fn) => {
      if (typeof fn !== 'function' || typeof app?.onQualityChange !== 'function') return () => {};
      try {
        return app.onQualityChange(fn) ?? (() => {});
      } catch {
        return () => {};
      }
    },
    setQuality: (quality) => {
      if (quality !== 'low' && quality !== 'high') return;
      try {
        app?.setQuality?.(quality);
      } catch {
        // Isolate quality switch failures.
      }
    },
  };
}
