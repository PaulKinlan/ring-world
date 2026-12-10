// ?flags=ui-onboarding-and-privacy: mounts @arcward/ui (including first-run telemetry
// notice, contextual onboarding hints, and survey reticle) over the walking skeleton.
import {
  absS,
  type DebugHop,
  deltaPosS,
  fromAbsS,
  isQualityPreset,
  PROTOCOL_VERSION,
  QUALITY_PRESET_BASE,
  type Quality,
  type QualityPreset,
} from '@arcward/core';
import { dayFractionAt, dayLengthS, ringSpectacles, timeForDayFraction } from '@arcward/light';
import { obs, type Sink, setTelemetry, telemetryEnabled } from '@arcward/obs';
import { presets as ringPresets } from '@arcward/ringspec';
import type { DebugHopKind } from '@arcward/ui';
import { DEFAULT_START_DAY_FRACTION } from '../app.ts';
import { craftUiApi, subscribeCraftTelemetry } from '../craft/bridge.ts';
import { attachLauncherDock } from '../hud/launcher-dock.ts';
import { ensureHudLadderStyle } from '../hud/z-ladder.ts';
import { instantClassSwitchUiApi } from '../instant-class-switch/bridge.ts';
import { createExploreBinding, totalRingSectors } from '../integration/explore-api.ts';
import { mobileLayoutUiApi } from '../integration/mobile-layout-api.ts';
import { qualityUiApi } from '../integration/quality-api.ts';
import { touchUiApi } from '../integration/touch-api.ts';
import { buildPerfDeviceInfo } from '../perf-profiler/device.ts';
import { FrameProfilerRing, formatPerfSnapshotJson } from '../perf-profiler/model.ts';
import {
  attachPerfProfilerColdHotkey,
  disposePerfProfiler,
  setPerfProfilerSource,
} from '../perf-profiler/toggle.ts';
import { parseQualityParam } from '../quality.ts';
import { createShareActionsUiApi } from '../share/api.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { addressFromView, placeFromAddress } from '../world.ts';

const FRESH_NAV_KEY = 'arcward.ui.freshNav';
/** Matches `MIN_SPEED_LOG10`, `MAX_SPEED_LOG10`, and `NOTCHES_PER_DECADE` in `@arcward/sim` (`packages/sim/src/fly/fly.ts`), inlined to keep `@arcward/sim` and `@arcward/worldgen` off the cold-boot main thread. */
export const UI_MIN_SPEED_LOG10 = 0;
export const UI_MAX_SPEED_LOG10 = 6;
export const UI_NOTCHES_PER_DECADE = 4;

let pendingArrival: 'fresh' | 'shared' | undefined;

/**
 * Builds the destination URL for in-app navigation (class switch / "New world"), preserving
 * active `?telemetry=off|on` and `?q=low|high` query parameters unless overridden by `path`.
 */
export function buildNavigationUrl(path: string, currentSearch: string, origin: string): string {
  const dest = new URL(path, origin);
  const params = new URLSearchParams(currentSearch);
  const keptTelemetry = params.get('telemetry');
  if ((keptTelemetry === 'off' || keptTelemetry === 'on') && !dest.searchParams.has('telemetry')) {
    dest.searchParams.set('telemetry', keptTelemetry);
  }
  const keptQuality = parseQualityParam(currentSearch);
  if (keptQuality !== undefined && !dest.searchParams.has('q')) {
    dest.searchParams.set('q', keptQuality);
  }
  if (params.get('tour') === '1' && !dest.searchParams.has('tour')) {
    dest.searchParams.set('tour', '1');
  }
  return `${dest.pathname}${dest.search}${dest.hash}`;
}

function labelPreset(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/**
 * Classifies arrival before boot rewrites `/`: home page `/` and in-app "New world" /
 * class-change navigations are fresh starts; direct `/r/<ring>` links (with or without
 * a sector) are shared arrivals (docs/design/31-onboarding.md).
 */
function detectArrival(pathname: string): 'fresh' | 'shared' {
  if (pathname === '/' || pathname === '') return 'fresh';
  try {
    const expected = sessionStorage.getItem(FRESH_NAV_KEY);
    if (expected !== null) {
      sessionStorage.removeItem(FRESH_NAV_KEY);
      if (expected === pathname) return 'fresh';
    }
  } catch {
    // Ignore blocked storage.
  }
  return 'shared';
}

export const FOUR_TIER_QUALITY_FLAG = 'four-tier-quality';

interface FourTierAppLike {
  readonly flags?: readonly string[];
  readonly address?: { readonly flags?: readonly string[] };
  readonly qualityPreset?: unknown;
  setQualityPreset?(preset: QualityPreset): void;
  setQuality?(quality: Quality): void;
}

/**
 * Exposes `setQualityPreset` & `initialQualityPreset` to `@arcward/ui` ONLY when
 * `?flags=four-tier-quality` is active on `app`, preserving bare `/` 2-button Low/High
 * behavior while compiling cleanly regardless of PR #4654 merge order (#4603).
 */
export function fourTierQualityUiBridge(app: unknown): {
  readonly isActive: boolean;
  readonly initialQualityPreset?: QualityPreset;
  readonly api: { setQualityPreset?: (preset: QualityPreset) => void };
} {
  if (!app || typeof app !== 'object') {
    return { isActive: false, api: {} };
  }
  const a = app as FourTierAppLike;
  const active =
    (Array.isArray(a.flags) && a.flags.includes(FOUR_TIER_QUALITY_FLAG)) ||
    (Array.isArray(a.address?.flags) && a.address.flags.includes(FOUR_TIER_QUALITY_FLAG));
  if (!active) {
    return { isActive: false, api: {} };
  }
  const initialQualityPreset =
    'qualityPreset' in a && isQualityPreset(a.qualityPreset) ? a.qualityPreset : undefined;
  return {
    isActive: true,
    ...(initialQualityPreset !== undefined ? { initialQualityPreset } : {}),
    api: {
      setQualityPreset(preset: QualityPreset) {
        if (!isQualityPreset(preset)) return;
        if ('setQualityPreset' in a && typeof a.setQualityPreset === 'function') {
          a.setQualityPreset(preset);
        } else {
          a.setQuality?.(QUALITY_PRESET_BASE[preset]);
        }
      },
    },
  };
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

const flag: FeatureFlag = {
  name: 'ui-onboarding-and-privacy',
  task: 'ui-onboarding-and-privacy',
  turnsOn: 'Arcward overlay with onboarding hints, survey reticle and telemetry notice',
  replacesSkeletonHud: true,
  configure(opts) {
    const loc = opts.location ?? globalThis.location;
    pendingArrival = detectArrival(loc?.pathname ?? '');
    if (new URLSearchParams(loc?.search ?? '').get('tour') === '1') {
      try {
        sessionStorage.setItem('arcward.ui.tour', '1');
      } catch {
        // Ignore blocked storage.
      }
    }
  },
  apply(app) {
    const spec = app.spec;
    if (!spec) return undefined;
    const curSpec = () => app.spec ?? spec;
    const arrival = pendingArrival ?? detectArrival(globalThis.location?.pathname ?? '');
    pendingArrival = undefined;
    let stopped = false;
    let teardown: (() => void) | undefined;
    const explore = createExploreBinding(app, spec);

    void import('@arcward/ui')
      .then((uiPkg) => {
        if (stopped) return;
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
          cleanups.push(attachLauncherDock(document));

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
              if (stopped || !Array.isArray(records)) return;
              for (const rec of records) perfRing.recordObsRecord(rec);
            },
          };
          app.hub.addSink(perfSink);
          cleanups.push(() => app.hub.removeSink(perfSink));
          let lastPerfFrameMs = typeof performance !== 'undefined' ? performance.now() : 0;
          let perfRafId = 0;
          const schedulePerfRaf = () => {
            if (stopped || typeof requestAnimationFrame !== 'function') return;
            perfRafId = requestAnimationFrame((now) => {
              if (stopped) return;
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
          const ui = uiPkg.mountUi(root, {
            ...fourTierQuality.api,
            // Live 1-9 / Keep view ring preset hot-swap, when ?flags=instant-class-switch (#179).
            ...instantClassSwitchUiApi(app),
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
                stopped ||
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
              try {
                sessionStorage.setItem(FRESH_NAV_KEY, dest.pathname);
              } catch {
                // Ignore blocked storage.
              }
              location.assign(target);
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
                location.assign(nextPath);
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
              if (!stopped) setPerfProfilerSource(app, 'option', enabled);
            },
          });
          cleanups.push(() => ui.destroy());

          explore.attach(ui);
          app.hub.addSink(ui.sink);
          cleanups.push(() => app.hub.removeSink(ui.sink));
          const offView = app.sim?.on('view', (m) => {
            if (
              stopped ||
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
            ui.update({
              address,
              dayFraction: dayFractionAt(activeSpec, absS(m.pos), m.timeS),
              mode: m.mode,
              altitudeM: m.pos.h,
              ...(speedMps !== undefined ? { speedMps } : {}),
            });
          });
          if (offView) cleanups.push(offView);
          const offRing = app.onRingChange?.((u) => {
            if (stopped) return;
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
            if (stopped) return;
            const { v: _v, type: _t, ...result } = m;
            ui.update({ survey: result });
          });
          if (offSurvey) cleanups.push(offSurvey);
          const offRepairs = app.sim?.on('artificialRepairs', (m) => {
            if (stopped) return;
            app.render?.send({
              v: PROTOCOL_VERSION,
              type: 'setArtificialRepairs',
              repairedMask: m.repairedMask,
            });
          });
          if (offRepairs) cleanups.push(offRepairs);
          const offCraft = subscribeCraftTelemetry(app, (craft) => {
            if (!stopped) ui.update({ craft });
          });
          cleanups.push(offCraft);
          if (fourTierQuality.isActive && typeof app.onQualityChange === 'function') {
            const offQuality = app.onQualityChange((info) => {
              if (stopped) return;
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

          teardown = runCleanups;
        } catch (err) {
          runCleanups();
          throw err;
        }
      })
      .catch((e) => {
        explore.dispose();
        obs.error(e, { kind: 'flag.apply', flag: 'ui-onboarding-and-privacy' });
      });

    return () => {
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
      explore.dispose();
    };
  },
};

export default flag;
