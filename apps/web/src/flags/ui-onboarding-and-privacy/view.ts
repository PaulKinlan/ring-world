import { type DebugHop, deltaPosS, fromAbsS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { dayLengthS, ringSpectacles } from '@arcward/light';
import type { DebugHopKind, UiApi, UiHandle, UiRing } from '@arcward/ui';
import type { App } from '../../app.ts';
import { totalRingSectors } from '../../integration/explore-api.ts';
import { addressFromView, placeFromAddress, tAt, timeForT } from '../../world.ts';
import { UI_MAX_SPEED_LOG10, UI_MIN_SPEED_LOG10, UI_NOTCHES_PER_DECADE } from './speed.ts';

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

export function ringInfo(name: string, spec: RingSpec, explore: boolean): UiRing {
  return {
    name,
    ringClass: spec.ringClass,
    radiusM: spec.radiusM,
    widthM: spec.widthM,
    dayLengthS: dayLengthS(spec),
    gravityG: spec.gravityG,
    spectacles: ringSpectacles(spec),
    ...(explore
      ? {
          circumferenceM: spec.circumferenceM,
          totalSectors: totalRingSectors(spec),
        }
      : {}),
  };
}

// Keep the position used by time controls and the speed readout in sync across hops and ring switches.
export function createViewBinding(
  app: App,
  curSpec: () => RingSpec,
  explore: boolean,
  isStopped: () => boolean,
) {
  const liveSpec = curSpec();
  const initialPlace = placeFromAddress(liveSpec, app.address);
  let lastPos = initialPlace?.pos ?? fromAbsS(0, liveSpec.circumferenceM, 0, 0);
  let lastViewPos = lastPos;
  let lastViewMs = -1;
  let suppressSpeedUntilMs = 0;
  let ui: UiHandle;
  const api = {
    setTimeScale(x) {
      if (!Number.isFinite(x)) return;
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setTimeScale', x });
    },
    setTimeOfDay(fraction) {
      if (!Number.isFinite(fraction)) return;
      const timeS = timeForT(curSpec(), lastPos, fraction, app.flags);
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
  } satisfies Partial<UiApi>;
  return {
    api,
    attach(handle: UiHandle, cleanups: Array<() => void>) {
      ui = handle;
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
        const address = addressFromView(activeSpec, app.address, m, app.flags);
        // Ring time (design 61): "Return to now" ends a preview in the sim, which also puts
        // the speed back to 1. Show that in the Time panel.
        const previewEnded = wasPreviewing && m.previewing !== true;
        wasPreviewing = m.previewing === true;
        ui.update({
          address,
          dayFraction: tAt(activeSpec, m.pos, m.timeS, app.flags),
          mode: m.mode,
          altitudeM: m.pos.h,
          ...(Number.isFinite(m.flySpeedLog10) ? { flySpeedLog10: m.flySpeedLog10 } : {}),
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
          ring: ringInfo(u.address.ring, u.spec, explore),
          flySpeedLog10: undefined,
          address: u.address,
          dayFraction: tAt(u.spec, u.spawn, u.timeS, app.flags),
        });
      });
      if (offRing) cleanups.push(offRing);
      const offSurvey = app.sim?.on('survey', (m) => {
        if (isStopped()) return;
        const { v: _v, type: _t, ...result } = m;
        ui.update({ survey: result });
      });
      if (offSurvey) cleanups.push(offSurvey);
    },
  };
}
