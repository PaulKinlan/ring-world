// ?flags=preview-fallback (Lens 3 #4):
// Interactive Non-WebGPU Ringworld Preview & Acoustic Postcard Mode (Canvas2D panoramic arch
// horizon + RingSpec summary + Web Audio procedural soundscape — zero WebGPU required).
import type { PreviewFallbackController } from '../fallback/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling the Interactive Ringworld Preview & Acoustic Postcard Mode. */
export const PREVIEW_FALLBACK_FLAG = 'preview-fallback';

const flag: FeatureFlag = {
  name: PREVIEW_FALLBACK_FLAG,
  task: 'web-preview-fallback',
  turnsOn:
    'Interactive non-WebGPU Ringworld Preview & Acoustic Postcard Mode (Canvas2D panoramic arch horizon + procedural Web Audio soundscape)',
  apply(app) {
    let stopped = false;
    let controller: PreviewFallbackController | null = null;

    void import('../fallback/boot.ts').then(
      ({ attachPreviewFallback }) => {
        if (stopped) return;
        controller = attachPreviewFallback(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the app.
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = null;
    };
  },
};

export default flag;
