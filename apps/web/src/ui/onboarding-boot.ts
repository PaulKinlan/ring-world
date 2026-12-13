// Lazy runtime mount for `?flags=ui-onboarding-and-privacy` (split out of
// `apps/web/src/flags/ui-onboarding-and-privacy.ts` so `@arcward/light`, `@arcward/ringspec`,
// `perf-profiler/{model,toggle}`, `hud/*`, `integration/*`, and `share/api` stay off the
// cold-boot static entry bundle, Refs #4765).
import { presets as ringPresets } from '@arcward/ringspec';
import { mountUi } from '@arcward/ui';
import { type App, DEFAULT_START_DAY_FRACTION } from '../app.ts';
import { craftUiApi, subscribeCraftTelemetry } from '../craft/bridge.ts';
import { mountPerformance } from '../flags/ui-onboarding-and-privacy/performance.ts';
import { setTelemetryConsent } from '../flags/ui-onboarding-and-privacy/privacy.ts';
import {
  fourTierQualityUiBridge,
  subscribeQualityPreset,
} from '../flags/ui-onboarding-and-privacy/quality.ts';
import { createRepairBinding } from '../flags/ui-onboarding-and-privacy/repairs.ts';
import { mountNavigation } from '../flags/ui-onboarding-and-privacy/spa.ts';
import { createViewBinding, ringInfo } from '../flags/ui-onboarding-and-privacy/view.ts';
import { ensureHudLadderStyle } from '../hud/z-ladder.ts';
import { instantClassSwitchUiApi } from '../instant-class-switch/bridge.ts';
import { createExploreBinding } from '../integration/explore-api.ts';
import { mobileLayoutUiApi } from '../integration/mobile-layout-api.ts';
import { qualityUiApi } from '../integration/quality-api.ts';
import { touchUiApi } from '../integration/touch-api.ts';
import { habitatUiApi } from '../oneill-cylinder/ui-bridge.ts';
import { createShareActionsUiApi } from '../share/api.ts';

function labelPreset(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/**
 * Mounts `@arcward/ui` onto `#arcward-ui` with onboarding hints, launcher dock, HUD ladder,
 * survey reticle, perf report ring, and telemetry notice. Returns a full teardown callback.
 */
export function mountOnboardingUi(
  app: App,
  arrival: 'fresh' | 'shared',
  isStopped: () => boolean,
): (() => void) | undefined {
  const spec = app.spec;
  if (!spec || isStopped()) return undefined;
  const curSpec = () => app.spec ?? spec;
  const cleanups: Array<() => void> = [];
  const runCleanups = () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        fn();
      } catch {
        // Ensure all remaining UI resources still tear down.
      }
    }
  };

  try {
    const navigate = mountNavigation(app, cleanups);
    const explore = createExploreBinding(app, spec);
    cleanups.push(() => explore.dispose());

    const liveSpec = curSpec();
    const root = document.createElement('div');
    root.id = 'arcward-ui';
    // Stacking comes from the HUD ladder (`hud/z-ladder.ts`): 30 at rest, 60 while a flyout is
    // open, so resting launcher pills (15) never paint over `Presence` / `Atlas` (#4734).
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    cleanups.push(ensureHudLadderStyle(document));
    document.body.append(root);
    cleanups.push(() => root.remove());

    const view = createViewBinding(app, curSpec, explore.enabled, isStopped);
    const repairs = createRepairBinding(app, isStopped);
    const presets = Object.keys(ringPresets).map((id) => ({
      id,
      name: labelPreset(id),
    }));

    const craftBridge = craftUiApi(app);
    const shareActions = createShareActionsUiApi(app);
    cleanups.push(() => shareActions.dispose());
    const perf = mountPerformance(app, isStopped, cleanups);
    const fourTierQuality = fourTierQualityUiBridge(app);
    const ui = mountUi(root, {
      ...fourTierQuality.api,
      // Live 1-9 / Keep view ring preset hot-swap, when ?flags=instant-class-switch (#179).
      ...instantClassSwitchUiApi(app),
      // Habitat row (closed-cylinder worlds beside the ring classes), no flag needed.
      ...habitatUiApi(app),
      // Personal craft tier selector & telemetry HUD, when ?flags=craft (#331).
      ...craftBridge,
      // Touch controls and drag-look reticle, when ?flags=input-touch-and-drag-look (#381).
      ...touchUiApi(app),
      // Phone layout (one Menu button, thumb zones clear) with ?flags=ui-mobile-layout (#382).
      ...mobileLayoutUiApi(app),
      // Runtime quality tier switcher (?q=low|high) and backing resolution readout (#300).
      ...qualityUiApi(app),
      // Explore HUD (named survey + Mark, waypoints, discovery toast, atlas) with ?flags=ui-atlas-and-waypoints (#473).
      ...explore.api,
      // 1-click Screenshot + navigator.share & Live /w/ Location sharing (lazy-loaded on click).
      ...shareActions.api,
      presets,
      dev: app.dev ?? import.meta.env.DEV,
      telemetry: app.hub.telemetry,
      arrival,
      initial: {
        ring: ringInfo(app.address.ring, liveSpec, explore.enabled),
        address: app.address,
        dayFraction: app.address.t ?? DEFAULT_START_DAY_FRACTION,
        timeScale: 1,
        mode: 'walk',
        survey: null,
        ...(fourTierQuality.initialQualityPreset !== undefined
          ? { qualityPreset: fourTierQuality.initialQualityPreset }
          : {}),
        ...(craftBridge.initialCraft ? { craft: craftBridge.initialCraft } : {}),
        ...explore.initialState(),
      },
      ...view.api,
      repairArtificialSegment: repairs.repairArtificialSegment,
      navigate,
      setTelemetryConsent: (on) => setTelemetryConsent(app, on),
      ...perf,
    });
    cleanups.push(() => ui.destroy());

    explore.attach(ui);
    app.hub.addSink(ui.sink);
    cleanups.push(() => app.hub.removeSink(ui.sink));
    view.attach(ui, cleanups);
    const offRepairs = repairs.subscribe();
    if (offRepairs) cleanups.push(offRepairs);
    const offCraft = subscribeCraftTelemetry(app, (craft) => {
      if (!isStopped()) ui.update({ craft });
    });
    cleanups.push(offCraft);
    if (fourTierQuality.isActive && typeof app.onQualityChange === 'function') {
      cleanups.push(subscribeQualityPreset(app, ui, isStopped));
    }

    return runCleanups;
  } catch (err) {
    runCleanups();
    throw err;
  }
}
