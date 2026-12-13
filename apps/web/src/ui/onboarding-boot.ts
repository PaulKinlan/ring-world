// Lazy runtime mount for `?flags=ui-onboarding-and-privacy` (split out of
// `apps/web/src/flags/ui-onboarding-and-privacy.ts` so `@arcward/light`, `@arcward/ringspec`,
// `perf-profiler/{model,toggle}`, `hud/*`, `integration/*`, and `share/api` stay off the
// cold-boot static entry bundle, Refs #4765).
import {
  absS,
  type DebugHop,
  deltaPosS,
  fromAbsS,
  isQualityPreset,
  PROTOCOL_VERSION,
} from '@arcward/core';
import { dayFractionAt, dayLengthS, ringSpectacles, timeForDayFraction } from '@arcward/light';
import { type Sink, setTelemetry, telemetryEnabled } from '@arcward/obs';
import { presets as ringPresets } from '@arcward/ringspec';
import { type DebugHopKind, mountUi } from '@arcward/ui';
import { type App, DEFAULT_START_DAY_FRACTION } from '../app.ts';
import { craftUiApi, subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  buildNavigationUrl,
  FRESH_NAV_KEY,
  fourTierQualityUiBridge,
  UI_MAX_SPEED_LOG10,
  UI_MIN_SPEED_LOG10,
  UI_NOTCHES_PER_DECADE,
} from '../flags/ui-onboarding-and-privacy.ts';
import { ensureHudLadderStyle } from '../hud/z-ladder.ts';
import { instantClassSwitchUiApi } from '../instant-class-switch/bridge.ts';
import { createExploreBinding, totalRingSectors } from '../integration/explore-api.ts';
import { mobileLayoutUiApi } from '../integration/mobile-layout-api.ts';
import { qualityUiApi } from '../integration/quality-api.ts';
import { touchUiApi } from '../integration/touch-api.ts';
import { habitatUiApi } from '../oneill-cylinder/ui-bridge.ts';
import { buildPerfDeviceInfo } from '../perf-profiler/device.ts';
import { FrameProfilerRing, formatPerfSnapshotJson } from '../perf-profiler/model.ts';
import {
  attachPerfProfilerColdHotkey,
  disposePerfProfiler,
  setPerfProfilerSource,
} from '../perf-profiler/toggle.ts';
import { createShareActionsUiApi } from '../share/api.ts';
import {
  canSpaNavigateRing,
  installSpaPopstateSync,
  navigateRingUrl,
} from '../skeleton/spa-ring-nav.ts';
import { addressFromView, placeFromAddress } from '../world.ts';

function labelPreset(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

function toDebugHop(kind: DebugHopKind): DebugHop {
  switch (kind) {
    case 'ground':
      return { kind: 'ground' };
    case 'up-200m':
      return { kind: 'offset', dh: 200 };
    case 'ridge-2km':
      return { kind: 'altitude', altM: 2_000 };
    case 'up-5km':
      return { kind: 'offset', dh: 5_000 };
    case 'orbit-50km':
      return { kind: 'altitude', altM: 50_000 };
    case 'fwd-10km':
      return { kind: 'offset', ds: 10_000 };
    case 'fwd-500km':
      return { kind: 'offset', ds: 500_000 };
  }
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
    cleanups.push(
      installSpaPopstateSync(app, typeof window !== 'undefined' ? window : { location }),
    );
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
    // Graduated launcher pills live in one bottom-center dock, keeping the compass and
    // the RING / Presence corner clear (#4734).

    const initialPlace = placeFromAddress(liveSpec, app.address);
    let lastPos = initialPlace?.pos ?? fromAbsS(0, liveSpec.circumferenceM, 0, 0);
    let lastViewPos = lastPos;
    let lastViewMs = -1;
    let suppressSpeedUntilMs = 0;
    const dayLen = dayLengthS(liveSpec);
    const presets = Object.keys(ringPresets).map((id) => ({
      id,
      name: labelPreset(id),
    }));

    const craftBridge = craftUiApi(app);
    const shareActions = createShareActionsUiApi(app);
    cleanups.push(() => shareActions.dispose());
    const perfRing = new FrameProfilerRing();
    const perfSink: Sink = {
      name: 'ui-perf-report',
      write(records) {
        if (isStopped() || !Array.isArray(records)) return;
        for (const rec of records) perfRing.recordObsRecord(rec);
      },
    };
    app.hub.addSink(perfSink);
    cleanups.push(() => app.hub.removeSink(perfSink));
    let lastPerfFrameMs = typeof performance !== 'undefined' ? performance.now() : 0;
    let perfRafId = 0;
    const schedulePerfRaf = () => {
      if (isStopped() || typeof requestAnimationFrame !== 'function') return;
      perfRafId = requestAnimationFrame((now) => {
        if (isStopped()) return;
        const dt = now - lastPerfFrameMs;
        lastPerfFrameMs = now;
        if (!document.hidden && Number.isFinite(dt) && dt > 0 && dt < 2_000) {
          perfRing.pushFrame(dt);
        }
        schedulePerfRaf();
      });
    };
    const onPerfVisibility = () => {
      lastPerfFrameMs = typeof performance !== 'undefined' ? performance.now() : 0;
    };
    document.addEventListener?.('visibilitychange', onPerfVisibility);
    cleanups.push(() => document.removeEventListener?.('visibilitychange', onPerfVisibility));
    schedulePerfRaf();
    cleanups.push(() => {
      if (perfRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(perfRafId);
      }
    });
    cleanups.push(attachPerfProfilerColdHotkey(app));
    cleanups.push(() => disposePerfProfiler(app));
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
        ring: {
          name: app.address.ring,
          ringClass: liveSpec.ringClass,
          radiusM: liveSpec.radiusM,
          widthM: liveSpec.widthM,
          dayLengthS: dayLen,
          gravityG: liveSpec.gravityG,
          spectacles: ringSpectacles(liveSpec),
          ...(explore.enabled
            ? {
                circumferenceM: liveSpec.circumferenceM,
                totalSectors: totalRingSectors(liveSpec),
              }
            : {}),
        },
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
      setTimeScale(x) {
        if (!Number.isFinite(x)) return;
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'setTimeScale', x });
      },
      setTimeOfDay(fraction) {
        if (!Number.isFinite(fraction)) return;
        const timeS = timeForDayFraction(curSpec(), absS(lastPos), fraction);
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'setTime', timeS });
      },
      setMode(mode) {
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode });
      },
      exitPointerLock() {
        app.exitPointerLock();
      },
      releaseGameInput() {
        app.input?.releaseAll();
      },
      setFlySpeedLog10(log10) {
        if (!Number.isFinite(log10)) return;
        const clamped = Math.min(UI_MAX_SPEED_LOG10, Math.max(UI_MIN_SPEED_LOG10, log10));
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'setFlySpeed', speedLog10: clamped });
        ui.update({ flySpeedLog10: clamped });
      },
      adjustFlySpeedDecade(delta) {
        if (!Number.isFinite(delta)) return;
        app.adjustSpeed(delta * UI_NOTCHES_PER_DECADE);
      },
      debugHop(kind) {
        const hop = toDebugHop(kind);
        // Ignore consecutive-view velocity deltas briefly so async hop teleports never spike the readout.
        lastViewMs = -1;
        suppressSpeedUntilMs = performance.now() + 250;
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'debugHop', ...hop });
        if (kind !== 'ground') ui.update({ mode: 'fly' });
      },
      repairArtificialSegment(segmentIndex) {
        if (
          isStopped() ||
          !Number.isInteger(segmentIndex) ||
          segmentIndex < 0 ||
          segmentIndex >= 24
        ) {
          return;
        }
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'repairArtificialSegment', segmentIndex });
      },
      navigate(path) {
        const target = buildNavigationUrl(path, location.search, location.origin);
        const dest = new URL(target, location.origin);
        if (!canSpaNavigateRing(target, location)) {
          try {
            sessionStorage.setItem(FRESH_NAV_KEY, dest.pathname);
          } catch {
            // Ignore blocked storage.
          }
        }
        navigateRingUrl(target, {
          app,
          win: typeof window !== 'undefined' ? window : { location },
        });
      },
      setTelemetryConsent(on) {
        setTelemetry(on);
        let cookie = '';
        try {
          cookie = document.cookie;
        } catch {
          // Ignore restricted cookie access (e.g. sandboxed iframe).
        }
        const stored = telemetryEnabled({ search: '', cookie, gpc: false }) === on;
        let url: URL;
        try {
          url = new URL(location.href);
        } catch {
          location.reload();
          return;
        }
        const existing = url.searchParams.get('telemetry');
        if (!stored) {
          url.searchParams.set('telemetry', on ? 'on' : 'off');
        } else if (existing !== null) {
          url.searchParams.delete('telemetry');
        } else {
          location.reload();
          return;
        }
        const nextPath = `${url.pathname}${url.search}${url.hash}`;
        const curPath = `${location.pathname}${location.search}${location.hash}`;
        if (nextPath !== curPath) {
          navigateRingUrl(nextPath, {
            app,
            win: typeof window !== 'undefined' ? window : { location },
          });
        } else {
          location.reload();
        }
      },
      getPerformanceReport() {
        return formatPerfSnapshotJson(
          perfRing.snapshot({
            ring: app.address.ring,
            device: buildPerfDeviceInfo(app, perfRing.deviceOverrides()),
          }),
        );
      },
      setPerfHud(enabled) {
        if (!isStopped()) setPerfProfilerSource(app, 'option', enabled);
      },
    });
    cleanups.push(() => ui.destroy());

    explore.attach(ui);
    app.hub.addSink(ui.sink);
    cleanups.push(() => app.hub.removeSink(ui.sink));
    let wasPreviewing = false;
    const offView = app.sim?.on('view', (m) => {
      if (
        isStopped() ||
        !Number.isFinite(m.pos.ts0) ||
        !Number.isFinite(m.pos.s) ||
        !Number.isFinite(m.pos.u) ||
        !Number.isFinite(m.pos.h) ||
        !Number.isFinite(m.timeS)
      ) {
        return;
      }
      const activeSpec = curSpec();
      const nowMs = performance.now();
      let speedMps: number | undefined;
      if (nowMs < suppressSpeedUntilMs) {
        lastViewMs = -1;
      } else {
        if (lastViewMs >= 0 && nowMs > lastViewMs) {
          const dtS = (nowMs - lastViewMs) / 1_000;
          if (dtS <= 5) {
            const ds = deltaPosS(lastViewPos, m.pos, activeSpec.circumferenceM);
            const du = m.pos.u - lastViewPos.u;
            const dh = m.pos.h - lastViewPos.h;
            const speed = Math.hypot(ds, du, dh) / dtS;
            if (Number.isFinite(speed)) speedMps = speed;
          }
        }
        lastViewMs = nowMs;
      }
      lastViewPos = m.pos;
      lastPos = m.pos;
      const address = addressFromView(activeSpec, app.address, m);
      // Ring time (design 61): "Return to now" ends a preview in the sim, which also puts
      // the speed back to 1. Show that in the Time panel.
      const previewEnded = wasPreviewing && m.previewing !== true;
      wasPreviewing = m.previewing === true;
      ui.update({
        address,
        dayFraction: dayFractionAt(activeSpec, absS(m.pos), m.timeS),
        mode: m.mode,
        altitudeM: m.pos.h,
        ...(speedMps !== undefined ? { speedMps } : {}),
        ...(previewEnded ? { timeScale: 1 } : {}),
      });
    });
    if (offView) cleanups.push(offView);
    const offRing = app.onRingChange?.((u) => {
      if (isStopped()) return;
      lastViewMs = -1;
      suppressSpeedUntilMs = performance.now() + 250;
      const nextPos = u.altM !== undefined ? { ...u.spawn, h: u.altM } : u.spawn;
      lastViewPos = nextPos;
      lastPos = nextPos;
      ui.update({
        ring: {
          name: u.address.ring,
          ringClass: u.spec.ringClass,
          radiusM: u.spec.radiusM,
          widthM: u.spec.widthM,
          dayLengthS: dayLengthS(u.spec),
          gravityG: u.spec.gravityG,
          spectacles: ringSpectacles(u.spec),
          ...(explore.enabled
            ? {
                circumferenceM: u.spec.circumferenceM,
                totalSectors: totalRingSectors(u.spec),
              }
            : {}),
        },
        address: u.address,
        dayFraction: dayFractionAt(u.spec, absS(u.spawn), u.timeS),
      });
    });
    if (offRing) cleanups.push(offRing);
    const offSurvey = app.sim?.on('survey', (m) => {
      if (isStopped()) return;
      const { v: _v, type: _t, ...result } = m;
      ui.update({ survey: result });
    });
    if (offSurvey) cleanups.push(offSurvey);
    const offRepairs = app.sim?.on('artificialRepairs', (m) => {
      if (isStopped()) return;
      app.render?.send({
        v: PROTOCOL_VERSION,
        type: 'setArtificialRepairs',
        repairedMask: m.repairedMask,
      });
    });
    if (offRepairs) cleanups.push(offRepairs);
    const offCraft = subscribeCraftTelemetry(app, (craft) => {
      if (!isStopped()) ui.update({ craft });
    });
    cleanups.push(offCraft);
    if (fourTierQuality.isActive && typeof app.onQualityChange === 'function') {
      const offQuality = app.onQualityChange((info) => {
        if (isStopped()) return;
        const infoPreset =
          info && typeof info === 'object' && 'preset' in info
            ? (info as { readonly preset?: unknown }).preset
            : undefined;
        const appPreset =
          'qualityPreset' in app
            ? (app as { readonly qualityPreset?: unknown }).qualityPreset
            : undefined;
        const nextPreset = isQualityPreset(infoPreset)
          ? infoPreset
          : isQualityPreset(appPreset)
            ? appPreset
            : undefined;
        if (nextPreset !== undefined) ui.update({ qualityPreset: nextPreset });
      });
      cleanups.push(offQuality);
    }

    return runCleanups;
  } catch (err) {
    runCleanups();
    throw err;
  }
}
