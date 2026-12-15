// ?flags=app-sector-link-landing (task app-sector-link-landing, issue #472):
// Drops sector links (`/r/<ring>/<sector>`, without coordinates) and bare ring links in
// front of the sector's best notable feature (50-300 m away, open ground, facing it),
// falling back cleanly to the existing start/sector-centre behaviour when no feature has
// a usable spot. Heavy worldgen/sim imports stay behind a dynamic import() so the default
// page bundle pays zero cost while this flag is off.
import type { MainToSim } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import { type Place, placeFromAddress, timeForT } from '../world.ts';

export const SECTOR_LINK_LANDING_FLAG = 'app-sector-link-landing';

const flag: FeatureFlag = {
  name: SECTOR_LINK_LANDING_FLAG,
  task: 'app-sector-link-landing',
  hub: {
    label: 'Sector Link Landing',
    milestone: 'm6-beyond-ring',
    description: 'Land bare ring & sector links 50-300 m facing the best notable feature.',
  },
  // Links land in front of something worth seeing; on by default since 2026-12-11 (decision
  // 2026-12-11-flags-on-as-much-as-possible). `?flags=no-app-sector-link-landing` switches it off.
  defaultEnabled: true,
  turnsOn:
    'Land sector links and bare ring links 50-300 m in front of the sector best notable feature, facing it',
  apply(app: App) {
    const spec = app.spec;
    const sim = app.sim;
    if (!spec || !sim) return undefined;
    const address = app.address;
    // Links with explicit coordinates or altitude stay untouched.
    if (address.alt !== undefined) return undefined;
    if (address.sector !== undefined && (address.x !== undefined || address.y !== undefined)) {
      return undefined;
    }

    const basePlace = placeFromAddress(spec, address);
    if (!basePlace) return undefined;

    // `startApp()` already ran `findStartPlace` before `app.started` resolved for bare ring
    // links and recorded that spawn in `readCurrentView()`; reuse it to avoid spawning a
    // duplicate `start-view` worker right after boot (#5620).
    let resolvedStartPlace: Place | undefined;
    if (address.sector === undefined) {
      const current = app.readCurrentView?.();
      if (
        current &&
        Number.isFinite(current.pos.ts0) &&
        Number.isFinite(current.pos.s) &&
        Number.isFinite(current.pos.u) &&
        Number.isFinite(current.look[0]) &&
        Number.isFinite(current.look[1])
      ) {
        resolvedStartPlace = {
          pos: { ts0: current.pos.ts0, s: current.pos.s, u: current.pos.u, h: 0 },
          look: address.look !== undefined ? basePlace.look : [current.look[0], current.look[1]],
        };
      }
    }

    let disposeWorkerPool: (() => void) | null = null;
    const disposePool = () => {
      disposeWorkerPool?.();
      disposeWorkerPool = null;
    };
    const ac = new AbortController();
    let userActed = false;
    const win = typeof window !== 'undefined' ? window : null;
    let offRing: (() => void) | undefined;
    const removeInputListeners = () => {
      win?.removeEventListener('keydown', onUserInput);
      win?.removeEventListener('pointerdown', onUserInput);
      offRing?.();
      offRing = undefined;
    };
    const onUserInput = () => {
      userActed = true;
      removeInputListeners();
      ac.abort();
      disposePool();
    };
    win?.addEventListener('keydown', onUserInput, { passive: true, once: true });
    win?.addEventListener('pointerdown', onUserInput, { passive: true, once: true });
    offRing = app.onRingChange?.(() => onUserInput());

    mountLazyFlag(
      () => import('../integration/start-view.ts'),
      ({ createSectorFeatureWorkerPool, findSectorLandingPlace }) => {
        if (ac.signal.aborted || userActed) return;
        const workerPool = createSectorFeatureWorkerPool(spec, app.flags);
        if (workerPool) disposeWorkerPool = workerPool.dispose;
        void findSectorLandingPlace(spec, address, basePlace, {
          signal: ac.signal,
          ...(resolvedStartPlace ? { resolvedStartPlace } : {}),
          ...(workerPool ? { jobPool: workerPool.pool } : {}),
        })
          .then(
            (res) => {
              if (!res || ac.signal.aborted || userActed || !res.feature) return;
              if (app.spec !== spec) return;
              if (app.readCurrentView?.()?.mode === 'fly') return;
              const { place } = res;
              const setRing: MainToSim = {
                v: 1,
                type: 'setRing',
                spec,
                spawn: place.pos,
                look: place.look,
              };
              sim.send(setRing);
              if (address.t !== undefined) {
                sim.send({
                  v: 1,
                  type: 'setTime',
                  timeS: timeForT(spec, place.pos, address.t, app.flags),
                });
              }
            },
            (err: unknown) => {
              if (ac.signal.aborted) return;
              obs.error(err, { kind: 'flag.sector-landing' });
            },
          )
          .finally(() => {
            disposePool();
            removeInputListeners();
          });
      },
      {
        isStopped: () => ac.signal.aborted || userActed,
        onError: (err) => {
          if (ac.signal.aborted) return;
          obs.error(err, { kind: 'flag.sector-landing' });
          disposePool();
          removeInputListeners();
        },
      },
    );

    return () => {
      ac.abort();
      disposePool();
      removeInputListeners();
    };
  },
};

export default flag;
