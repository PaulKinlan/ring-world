// ?flags=ui-onboarding-and-privacy: mounts @arcward/ui (including first-run telemetry
// notice, contextual onboarding hints, and survey reticle) over the walking skeleton.
import { absS, fromAbsS, PROTOCOL_VERSION, type RingPos } from '@arcward/core';
import { dayFractionAt, dayLengthS, timeForDayFraction } from '@arcward/light';
import { obs, setTelemetry, telemetryEnabled } from '@arcward/obs';
import { presets as ringPresets } from '@arcward/ringspec';
import type { DebugHopKind } from '@arcward/ui';
import { mobileLayoutUiApi } from '../integration/mobile-layout-api.ts';
import { touchUiApi } from '../integration/touch-api.ts';
import { parseQualityParam } from '../quality.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { addressFromView, placeFromAddress } from '../world.ts';

const FRESH_NAV_KEY = 'arcward.ui.freshNav';
// Mirrors packages/sim/src/fly/fly.ts so presets avoid statically loading @arcward/sim on boot.
const FLY_MIN_LOG10 = 0;
const FLY_MAX_LOG10 = 6;
const FLY_NOTCHES_PER_DECADE = 4;
const FLY_FULL_SPAN_NOTCHES = (FLY_MAX_LOG10 - FLY_MIN_LOG10) * FLY_NOTCHES_PER_DECADE;
/** Poll cadence (ms) while waiting for the shared 60 Hz ViewSnapshot to confirm a speed reset. */
const SPEED_POLL_MS = 16;
/** Two tick writes guarantee at least one full sim tick read input strictly after our write. */
const MIN_CONFIRMED_TICKS = 2;
/** Two FIFO `view` messages confirm input consumption when shared ViewSnapshot is unavailable. */
const MIN_CONFIRMED_VIEWS = 2;

interface PendingSpeed {
  baseTick: number | null;
  baseViewSeq: number;
  upNotches: number;
}

function ticksElapsed(nowTick: number, baseTick: number): number {
  return (nowTick - baseTick) >>> 0;
}

let pendingArrival: 'fresh' | 'shared' | undefined;

/**
 * Builds the destination URL for in-app navigation (class switch / "New world"), preserving
 * active `?telemetry=off|on` and `?q=low|high` query parameters unless overridden by `path`.
 */
export function buildNavigationUrl(path: string, currentSearch: string, origin: string): string {
  const dest = new URL(path, origin);
  const keptTelemetry = new URLSearchParams(currentSearch).get('telemetry');
  if ((keptTelemetry === 'off' || keptTelemetry === 'on') && !dest.searchParams.has('telemetry')) {
    dest.searchParams.set('telemetry', keptTelemetry);
  }
  const keptQuality = parseQualityParam(currentSearch);
  if (keptQuality !== undefined && !dest.searchParams.has('q')) {
    dest.searchParams.set('q', keptQuality);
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

function computeFlyHopPos(
  kind: Exclude<DebugHopKind, 'ground'>,
  pos: RingPos,
  circumferenceM: number,
): RingPos {
  switch (kind) {
    case 'up-200m':
      return { ...pos, h: pos.h + 200 };
    case 'up-5km':
      return { ...pos, h: pos.h + 5_000 };
    case 'orbit-50km':
      return { ...pos, h: 50_000 };
    case 'fwd-10km':
      return fromAbsS(absS(pos) + 10_000, circumferenceM, pos.u, pos.h);
    case 'fwd-500km':
      return fromAbsS(absS(pos) + 500_000, circumferenceM, pos.u, pos.h);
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
  },
  apply(app) {
    const spec = app.spec;
    if (!spec) return undefined;
    const arrival = pendingArrival ?? detectArrival(globalThis.location?.pathname ?? '');
    pendingArrival = undefined;
    let stopped = false;
    let teardown: (() => void) | undefined;

    void import('@arcward/ui')
      .then((uiPkg) => {
        if (stopped) return;
        const root = document.createElement('div');
        root.id = 'arcward-ui';
        root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
        document.body.append(root);

        const initialPlace = placeFromAddress(spec, app.address);
        let lastPos = initialPlace?.pos ?? fromAbsS(0, spec.circumferenceM, 0, 0);
        let lastLook: [number, number] = initialPlace
          ? [initialPlace.look[0], initialPlace.look[1]]
          : [0, 0];
        let viewSeq = 0;
        let pendingSpeed: PendingSpeed | null = null;
        let lastCommittedUp = 0;
        let speedPollTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
        let pendingTeleport: { baseTick: number; pos: RingPos; look: [number, number] } | null =
          null;
        let hopSeq = 0;
        const clearSpeedPoll = (): void => {
          if (speedPollTimer !== undefined) {
            globalThis.clearTimeout(speedPollTimer);
            speedPollTimer = undefined;
          }
        };
        const scheduleSpeedPoll = (): void => {
          if (
            !stopped &&
            pendingSpeed !== null &&
            (app.shared || pendingSpeed.baseTick !== null) &&
            speedPollTimer === undefined
          ) {
            speedPollTimer = globalThis.setTimeout(() => {
              speedPollTimer = undefined;
              tryCommitPendingSpeed();
            }, SPEED_POLL_MS);
          }
        };
        const tryCommitPendingSpeed = (): void => {
          if (stopped || pendingSpeed === null) {
            clearSpeedPoll();
            return;
          }
          const live = app.readLiveView();
          let consumed = false;
          if (live !== null) {
            if (pendingSpeed.baseTick === null) {
              // Anchor once the first live snapshot arrives, then wait MIN_CONFIRMED_TICKS.
              pendingSpeed.baseTick = live.tick;
            } else {
              consumed = ticksElapsed(live.tick, pendingSpeed.baseTick) >= MIN_CONFIRMED_TICKS;
            }
          } else {
            consumed = viewSeq - pendingSpeed.baseViewSeq >= MIN_CONFIRMED_VIEWS;
          }
          if (!consumed) {
            scheduleSpeedPoll();
            return;
          }
          const { upNotches } = pendingSpeed;
          pendingSpeed = null;
          clearSpeedPoll();
          lastCommittedUp = upNotches;
          if (upNotches > 0) app.adjustSpeed(upNotches);
        };
        const currentPose = (): { tick: number | null; pos: RingPos; look: [number, number] } => {
          const live = app.readLiveView();
          if (live !== null) {
            if (
              pendingTeleport !== null &&
              ticksElapsed(live.tick, pendingTeleport.baseTick) < MIN_CONFIRMED_TICKS
            ) {
              return {
                tick: live.tick,
                pos: { ...pendingTeleport.pos },
                look: [pendingTeleport.look[0], pendingTeleport.look[1]],
              };
            }
            pendingTeleport = null;
            return {
              tick: live.tick,
              pos: { ...live.pos },
              look: [live.look[0], live.look[1]],
            };
          }
          return { tick: null, pos: { ...lastPos }, look: [lastLook[0], lastLook[1]] };
        };
        const dayLen = dayLengthS(spec);
        const presets = Object.keys(ringPresets).map((id) => ({
          id,
          name: labelPreset(id),
        }));

        const ui = uiPkg.mountUi(root, {
          // Touch controls and drag-look reticle, when ?flags=input-touch-and-drag-look (#381).
          ...touchUiApi(app),
          // Phone layout (one Menu button, thumb zones clear) with ?flags=ui-mobile-layout (#382).
          ...mobileLayoutUiApi(app),
          presets,
          dev: app.dev ?? import.meta.env.DEV,
          telemetry: app.hub.telemetry,
          arrival,
          initial: {
            ring: {
              name: app.address.ring,
              ringClass: spec.ringClass,
              radiusM: spec.radiusM,
              widthM: spec.widthM,
              dayLengthS: dayLen,
              gravityG: spec.gravityG,
            },
            address: app.address,
            dayFraction: app.address.t ?? dayFractionAt(spec, absS(lastPos), 0),
            timeScale: 1,
            mode: 'walk',
            survey: null,
          },
          setTimeScale(x) {
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setTimeScale', x });
          },
          setTimeOfDay(fraction) {
            const timeS = timeForDayFraction(spec, absS(lastPos), fraction);
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setTime', timeS });
          },
          setMode(mode) {
            hopSeq += 1;
            pendingTeleport = null;
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode });
          },
          exitPointerLock() {
            app.exitPointerLock();
          },
          setFlySpeedLog10(log10) {
            if (!Number.isFinite(log10)) return;
            const clamped = Math.min(FLY_MAX_LOG10, Math.max(FLY_MIN_LOG10, log10));
            const upNotches = (clamped - FLY_MIN_LOG10) * FLY_NOTCHES_PER_DECADE;
            // Reuse an in-flight reset-to-min so rapid preset changes (including 1,000 km/s)
            // never cancel the unconsumed reset delta before sim clamps speedLog10 to 0.
            if (pendingSpeed !== null) {
              pendingSpeed.upNotches = upNotches;
              tryCommitPendingSpeed();
              return;
            }
            const live = app.readLiveView();
            pendingSpeed = {
              baseTick: live ? live.tick : null,
              baseViewSeq: viewSeq,
              upNotches,
            };
            // Include any previously emitted upward preset step in case sim has not drained it yet.
            const resetNotches = FLY_FULL_SPAN_NOTCHES + lastCommittedUp;
            lastCommittedUp = 0;
            app.adjustSpeed(-resetNotches);
            scheduleSpeedPoll();
          },
          debugHop(kind) {
            hopSeq += 1;
            const seq = hopSeq;
            if (kind === 'ground') {
              void import('@arcward/sim')
                .then(({ defaultGroundForRing, EYE_HEIGHT_M, resolvePlacement }) => {
                  if (stopped || seq !== hopSeq) return;
                  const { tick, pos: originPos, look: originLook } = currentPose();
                  const ground = defaultGroundForRing(spec);
                  const placed = resolvePlacement(ground, originPos, {
                    circumferenceM: spec.circumferenceM,
                    widthM: spec.widthM,
                  });
                  const eyePos: RingPos =
                    placed.mode === 'walk'
                      ? { ...placed.pos, h: placed.pos.h + EYE_HEIGHT_M }
                      : { ...placed.pos };
                  lastPos = eyePos;
                  lastLook = originLook;
                  pendingTeleport =
                    tick !== null ? { baseTick: tick, pos: eyePos, look: originLook } : null;
                  if (placed.mode === 'walk') {
                    // Teleport before leaving fly mode so gravity never runs for a tick at altitude.
                    app.sim?.send({
                      v: PROTOCOL_VERSION,
                      type: 'teleport',
                      pos: eyePos,
                      look: originLook,
                    });
                    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
                  } else {
                    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: placed.mode });
                    app.sim?.send({
                      v: PROTOCOL_VERSION,
                      type: 'teleport',
                      pos: eyePos,
                      look: originLook,
                    });
                  }
                  ui.update({ mode: placed.mode });
                })
                .catch((e) => {
                  obs.error(e, { kind: 'ui.debug-hop', hop: kind });
                });
              return;
            }
            const { tick, pos: originPos, look: nextLook } = currentPose();
            const nextPos = computeFlyHopPos(kind, originPos, spec.circumferenceM);
            lastPos = nextPos;
            lastLook = nextLook;
            pendingTeleport =
              tick !== null ? { baseTick: tick, pos: nextPos, look: nextLook } : null;
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'teleport', pos: nextPos, look: nextLook });
            ui.update({ mode: 'fly' });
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
            const stored =
              telemetryEnabled({ search: '', cookie: document.cookie, gpc: false }) === on;
            const url = new URL(location.href);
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
        });

        app.hub.addSink(ui.sink);
        const offView = app.sim?.on('view', (m) => {
          viewSeq += 1;
          lastPos = m.pos;
          lastLook = [m.look[0], m.look[1]];
          tryCommitPendingSpeed();
          const address = addressFromView(spec, app.address, m);
          ui.update({
            address,
            dayFraction: dayFractionAt(spec, absS(m.pos), m.timeS),
            mode: m.mode,
          });
        });
        const offSurvey = app.sim?.on('survey', (m) => {
          const { v: _v, type: _t, ...result } = m;
          ui.update({ survey: result });
        });

        teardown = () => {
          pendingSpeed = null;
          pendingTeleport = null;
          clearSpeedPoll();
          hopSeq += 1;
          offSurvey?.();
          offView?.();
          app.hub.removeSink(ui.sink);
          ui.destroy();
          root.remove();
        };
      })
      .catch((e) => {
        obs.error(e, { kind: 'flag.apply', flag: 'ui-onboarding-and-privacy' });
      });

    return () => {
      stopped = true;
      teardown?.();
    };
  },
};

export default flag;
