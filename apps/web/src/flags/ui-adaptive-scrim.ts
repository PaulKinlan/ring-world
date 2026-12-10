// ?flags=ui-adaptive-scrim (#166): adjusts @arcward/ui panel scrim opacity via --aw-bg-alpha
// across orbital night, dusk, and bright noon glare while maintaining WCAG 2.2 AA contrast.
import { absS, type LightSample, type RingPos } from '@arcward/core';
import type { FeatureFlag } from '../skeleton/flags.ts';

function clampUnit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.min(1, Math.max(0, x));
}

/** Derives normalized scene luminance in [0, 1] from an @arcward/light sample. */
export function sceneLuminanceFromLight(
  sample: Pick<LightSample, 'sunVisible' | 'skyLight'>,
): number {
  return clampUnit(0.65 * clampUnit(sample.sunVisible) + 0.35 * clampUnit(sample.skyLight));
}

const flag: FeatureFlag = {
  name: 'ui-adaptive-scrim',
  task: 'ui-adaptive-scrim',
  defaultEnabled: true,
  turnsOn: 'Adaptive HUD panel scrim opacity driven by local sky and sun illumination',
  apply(app) {
    if (!app.spec) return undefined;

    let stopped = false;
    let lastPos: RingPos | null = null;
    let lastTimeS = 0;
    let repairedMask = 0;
    let lastQuantized = -1;
    let lightMod: typeof import('@arcward/light') | undefined;
    let uiMod: typeof import('@arcward/ui') | undefined;
    let scratch: LightSample | undefined;

    const sync = () => {
      const spec = app.spec;
      if (stopped || !spec || !lastPos || !lightMod || !uiMod || !scratch) return;
      lightMod.lightAtInto(spec, absS(lastPos), lastPos.u, lastTimeS, scratch, repairedMask);
      const q = Math.round(sceneLuminanceFromLight(scratch) * 100) / 100;
      if (q === lastQuantized) return;
      lastQuantized = q;
      if (typeof document !== 'undefined') {
        document.documentElement.dataset[uiMod.SCENE_LUMINANCE_DATASET_KEY] = String(q);
        document.dispatchEvent(new CustomEvent(uiMod.SCENE_LUMINANCE_EVENT, { detail: q }));
      }
    };

    const offView = app.sim?.on('view', (m) => {
      if (
        stopped ||
        !Number.isFinite(m.pos.ts0) ||
        !Number.isFinite(m.pos.s) ||
        !Number.isFinite(m.pos.u) ||
        !Number.isFinite(m.timeS)
      ) {
        return;
      }
      lastPos = m.pos;
      lastTimeS = m.timeS;
      sync();
    });

    const offRepairs = app.sim?.on('artificialRepairs', (m) => {
      if (stopped) return;
      repairedMask = m.repairedMask >>> 0;
      sync();
    });

    const offRing = app.onRingChange?.((next) => {
      if (stopped) return;
      repairedMask = 0;
      lastPos = next.spawn;
      lastTimeS = next.timeS;
      lastQuantized = -1;
      sync();
    });

    void Promise.all([import('@arcward/light'), import('@arcward/ui')])
      .then(([lightPkg, uiPkg]) => {
        if (stopped) return;
        lightMod = lightPkg;
        uiMod = uiPkg;
        scratch = lightPkg.createLightSample();
        sync();
      })
      .catch(() => {
        // Ignore dynamic import cancellation during teardown.
      });

    return () => {
      stopped = true;
      offView?.();
      offRepairs?.();
      offRing?.();
      if (uiMod && typeof document !== 'undefined') {
        delete document.documentElement.dataset[uiMod.SCENE_LUMINANCE_DATASET_KEY];
        document.dispatchEvent(new CustomEvent(uiMod.SCENE_LUMINANCE_EVENT, { detail: undefined }));
      }
    };
  },
};

export default flag;
