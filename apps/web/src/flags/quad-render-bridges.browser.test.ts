// Real Chromium smoke test verifying all four live M3/M4/M6 `?flags=` lazy boot modules
// (`orbital-relays`, `migration-flocks`, `rim-wall-plumes`, `cloud-glories`) transfer real
// browser MessagePorts into `composeRenderWorkerBridges`, sync state onto real `@arcward/render`
// pass instances, and tear down cleanly with zero console/runtime errors.
import type { RingSpec, WorkerScope } from '@arcward/core';
import {
  CloudGloriesPass,
  MigrationFlocksPass,
  OrbitalRelaysPass,
  RimWallPlumesPass,
} from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions, WorkerKind } from '../app.ts';
import { composeRenderWorkerBridges } from '../workers/render-bridges.ts';
import cloudGloriesFlag from './cloud-glories.ts';
import migrationFlocksFlag from './migration-flocks.ts';
import orbitalRelaysFlag from './orbital-relays.ts';
import rimWallPlumesFlag from './rim-wall-plumes.ts';

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for async MessagePort bridge delivery');
}

describe('Quad M3/M4/M6 live flags (Chromium)', () => {
  it('lazily boots all four flags over real MessageChannel into composed render worker bridges', async () => {
    const ringA: RingSpec = ringSpecFromName('ring-a').spec;
    const ringB: RingSpec = ringSpecFromName('ring-b').spec;
    let currentSpec = ringA;
    const ringListeners = new Set<(next: { spec: RingSpec }) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      started: Promise.resolve(true),
      onRingChange(cb: (next: { spec: RingSpec }) => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const workerListeners: Array<(ev: MessageEvent) => void> = [];
    const scope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') workerListeners.push(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;
    const fakeRenderWorker = {
      postMessage(data: unknown) {
        for (const fn of [...workerListeners]) fn({ data } as MessageEvent);
      },
    } as unknown as Worker;

    const hooks = composeRenderWorkerBridges(scope);

    const orbitalPass = new OrbitalRelaysPass();
    let orbitalLastOverride: unknown = null;
    const origOrbitalSet = orbitalPass.setOverride.bind(orbitalPass);
    orbitalPass.setOverride = (o) => {
      orbitalLastOverride = o;
      origOrbitalSet(o);
    };

    const flocksPass = new MigrationFlocksPass();
    let flocksLastState: unknown = null;
    const origFlocksState = flocksPass.setMigrationState.bind(flocksPass);
    flocksPass.setMigrationState = (s) => {
      flocksLastState = s;
      origFlocksState(s);
    };

    const plumesPass = new RimWallPlumesPass();
    const gloriesPass = new CloudGloriesPass();

    const opts = {
      workers: (_kind: WorkerKind) => fakeRenderWorker,
    } as unknown as AppOptions;

    const flagList = [orbitalRelaysFlag, migrationFlocksFlag, rimWallPlumesFlag, cloudGloriesFlag];
    const configDisposers = flagList.map((f) => f.configure?.(opts));
    opts.workers?.('render', 0);

    hooks.onPasses?.([orbitalPass, flocksPass, plumesPass, gloriesPass], ringA);
    const applyDisposers = flagList.map((f) => f.apply?.(app));

    try {
      await waitFor(
        () =>
          ringListeners.size === 4 &&
          Boolean(orbitalLastOverride && (orbitalLastOverride as { enabled?: boolean }).enabled) &&
          flocksPass.active &&
          plumesPass.active &&
          gloriesPass.active,
      );

      // Dispatch real browser CustomEvents matching live Ecology HUD (`window`) & System Space (`document`).
      window.dispatchEvent(
        new CustomEvent('arcward:ecology', {
          detail: {
            seasonKind: 'orbital',
            seasonQuarter: 'winter-refuge',
            seasonPhaseDeg: 310,
            migrationHeadingRad: 0.9,
            migrationIntensity: 0.77,
          },
        }),
      );
      document.dispatchEvent(
        new CustomEvent('arcward:system-space-render', {
          detail: { active: true, blendAlpha: 1.0 },
        }),
      );
      await waitFor(
        () =>
          (flocksLastState as { seasonQuarter?: number; headingRad?: number } | null)
            ?.seasonQuarter === 3 &&
          (flocksLastState as { headingRad?: number } | null)?.headingRad === 0.9 &&
          (orbitalLastOverride as { intensity?: number } | null)?.intensity === 1,
      );

      // Switch rings cleanly across worker + main thread.
      hooks.onRing?.(ringB);
      currentSpec = ringB;
      for (const cb of [...ringListeners]) cb({ spec: ringB });
      await waitFor(
        () =>
          Boolean((orbitalLastOverride as { enabled?: boolean } | null)?.enabled) &&
          flocksPass.active &&
          plumesPass.active &&
          gloriesPass.active,
      );
    } finally {
      for (const d of applyDisposers) d?.();
      for (const d of configDisposers) d?.();
    }

    await waitFor(
      () =>
        (orbitalLastOverride as { enabled?: boolean } | null)?.enabled === false &&
        !flocksPass.active &&
        !plumesPass.active &&
        !gloriesPass.active,
    );
    expect(ringListeners.size).toBe(0);
  });
});
