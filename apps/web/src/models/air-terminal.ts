import type { RingPos, RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import {
  createWebTransitTimetableSample,
  defaultRelayStageForSpec,
  sampleWebTransitTimetableInto,
} from '../transit/relay-bridge.ts';
import { type ModelFixture, safeModelSiteDeltaS } from './packer.ts';

// Survey each generator independently. Keep terrain queries off the frame path.
const ALPINE = '1-dev:91cd84ceb72a7d0c:411e60f81c40d07e';
const ALPINE_HUB = {
  id: 'st:286:0',
  kind: 'surface-hub',
  surfacePos: {
    ts0: 107841258,
    s: 29.607142448425293,
    u: -150843.14823906196,
    h: 100.8360619248531,
  },
  ground: 98.89956073339413,
} as const;
const CANOPY = '1-dev:e79a99e2c89122ca:72df4972dbfe7551';
const CANOPY_HUB = {
  id: 'st:47:0',
  kind: 'surface-hub',
  surfacePos: { ts0: 17649383, s: 55.52420735359192, u: 68316.19929153344, h: 41.381561430468324 },
  ground: 41.42756794308065,
} as const;

/** One visual feeder at the surface entrance, not a ride on the tube below. */
export function createAirTerminal(key: string, app?: Pick<App, 'readCurrentView'>) {
  if (key !== ALPINE && key !== CANOPY) return undefined;
  const alpine = key === ALPINE;
  const hub = alpine ? ALPINE_HUB : CANOPY_HUB;
  const pos = { ...hub.surfacePos, u: hub.surfacePos.u - 12, h: hub.ground };
  const terminal: ModelFixture = {
    modelKind: 'station',
    modelId: alpine
      ? 'station/alpine-fjord-cable-terminal'
      : 'station/cloud-canopy-aerostat-mooring',
    pos,
    yawRad: 0,
    scale: 1,
    seed: 948362185,
  };
  // +z ramp faces +s. Hang the trolley in line with the left bullwheel,
  // or point the +z nose at the middle crown (r=2.62 + .14 tube + .04 gap).
  const stopS = pos.s + (alpine ? 4.5 : 8 + 2.8);
  const craft: ModelFixture = {
    modelKind: 'craft',
    modelId: alpine ? 'craft/sky-gondola' : 'craft/solar-dirigible',
    pos: {
      ...pos,
      s: stopS,
      u: pos.u - (alpine ? 6.45 : 0),
      h: pos.h + (alpine ? 8.45 - 5.2 : 12.15 - 4.3),
    },
    yawRad: Math.PI,
    scale: 1,
    seed: 290,
  };
  const empty = [terminal];
  const occupied = [terminal, craft];
  const clock = createWebTransitTimetableSample();
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let notice: HTMLElement | undefined;
  let frame: number | undefined;
  function readClock() {
    try {
      return app?.readCurrentView?.()?.timeS;
    } catch {
      // The shared snapshot may be unavailable during a ring change.
      return undefined;
    }
  }
  function cancelFrame() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }
  function updateNotice(distance: number) {
    if (distance > 32) {
      notice?.remove();
      notice = undefined;
      return;
    }
    if (notice?.isConnected || typeof document === 'undefined') return;
    const area = document.querySelector('.aw-area.aw-bottom-left');
    if (!area) return;
    notice = document.createElement('div');
    notice.className = 'aw-panel';
    notice.setAttribute('role', 'status');
    notice.textContent = `${alpine ? 'Sky gondola' : 'Solar dirigible'} · No passenger service`;
    area.append(notice);
  }
  function sample(spec: RingSpec, timeS: number, reduced = motion?.matches) {
    sampleWebTransitTimetableInto(spec, hub, defaultRelayStageForSpec(spec), 'tube', timeS, clock);
    if (!clock.doorsOpen && (reduced || clock.boardingPhase === 'in-transit')) return empty;
    const travel =
      clock.boardingPhase === 'approaching'
        ? 1 - clock.boardingProgress
        : clock.boardingPhase === 'departing'
          ? clock.boardingProgress
          : 0;
    // Ease to rest; dither out the far end rather than popping off the line.
    craft.pos.s = stopS + 42 * travel * travel;
    craft.visibility = Math.min(1, (1 - travel) * 5);
    return occupied;
  }
  return {
    sample,
    clear() {
      cancelFrame();
      notice?.remove();
    },
    fixtures(spec: RingSpec, camera: RingPos, repack: () => void) {
      cancelFrame();
      const distance = Math.hypot(
        safeModelSiteDeltaS(camera, pos, spec.circumferenceM),
        camera.u - pos.u,
        camera.h - pos.h,
      );
      updateNotice(distance);
      const timeS = readClock();
      if (timeS === undefined) return empty;
      const batch = sample(spec, timeS);
      // View messages arrive at 2 Hz. During nearby approach/departure only,
      // read the shared simulation clock between them and reuse the tile sweep.
      if (
        distance < 120 &&
        batch === occupied &&
        !clock.doorsOpen &&
        typeof requestAnimationFrame === 'function'
      ) {
        // Allow displays faster than the sim tick, but don't poll indefinitely
        // when paused. The next view message restarts the sampler.
        let retries = 4;
        const animate = () => {
          frame = undefined;
          const next = readClock();
          if (next === undefined) return;
          if (next !== timeS) repack();
          else if (retries-- > 0) frame = requestAnimationFrame(animate);
        };
        frame = requestAnimationFrame(animate);
      }
      return batch;
    },
  };
}
