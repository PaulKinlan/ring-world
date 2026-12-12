// Real Chromium end-to-end MessageChannel verification for M3/M4/M5 Trio Render Bridges:
// `?flags=physical-artifacts`, `?flags=shelter-hearth`, and `?flags=subsun-glitter`.
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { PHYSICAL_ARTIFACTS_EVENT } from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import type { BridgedArtifactRenderItem } from '../artifacts/render-bridge.ts';
import {
  SHELTER_HEARTH_BEACON_EVENT,
  SHELTER_HEARTH_ENCLOSURE_EVENT,
} from '../shelter-hearth/boot.ts';
import type { BridgedShelterHearthSource } from '../shelter-hearth/render-bridge.ts';
import { SUBSUN_GLITTER_STATE_EVENT } from '../subsun-glitter/boot.ts';
import { composeRenderWorkerBridges } from '../workers/render-bridges.ts';
import physicalArtifactsFlag from './physical-artifacts.ts';
import shelterHearthFlag from './shelter-hearth.ts';
import subsunGlitterFlag from './subsun-glitter.ts';

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('waitFor timed out');
}

describe('M3/M4/M5 trio render flags Chromium MessageChannel integration', () => {
  it('connects physical-artifacts, shelter-hearth, and subsun-glitter over real MessageChannels and tears down cleanly', async () => {
    const spec: RingSpec = ringSpecFromName('ring-trio-e2e').spec;
    const key = ringKey(spec);

    // 1. Compose real auto-discovered worker render bridges onto an EventTarget worker scope.
    const workerScope = new EventTarget();
    const hooks = composeRenderWorkerBridges(
      workerScope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );

    let artifactItems: readonly BridgedArtifactRenderItem[] | null = null;
    let artifactReduced = false;
    let hearthActive = false;
    let hearthSources: readonly BridgedShelterHearthSource[] | null = null;
    let subsunActive = false;
    let subsunReduced = false;

    const passes: RenderPass[] = [
      {
        name: 'artifacts',
        order: 252,
        init: async () => {},
        encode: () => {},
        destroy: () => {},
        setRing: () => {},
        setArtifacts: (items: readonly BridgedArtifactRenderItem[] | null) => {
          artifactItems = items;
        },
        setReducedMotion: (r: boolean) => {
          artifactReduced = r;
        },
      } as unknown as RenderPass,
      {
        name: 'shelter-hearth',
        order: 311,
        init: async () => {},
        encode: () => {},
        destroy: () => {},
        setRing: () => {},
        setActive: (a: boolean) => {
          hearthActive = a;
        },
        setHearths: (h: readonly BridgedShelterHearthSource[] | null) => {
          hearthSources = h;
        },
        setReducedMotion: () => {},
        setAirDensityOverride: () => {},
      } as unknown as RenderPass,
      {
        name: 'subsun-glitter',
        order: 315,
        init: async () => {},
        encode: () => {},
        destroy: () => {},
        setRing: () => {},
        setActive: (a: boolean) => {
          subsunActive = a;
        },
        setReducedMotion: (r: boolean) => {
          subsunReduced = r;
        },
      } as unknown as RenderPass,
    ];

    hooks.onPasses?.(passes, spec);

    // 2. Run configure(opts) on all 3 flags with a fake render worker forwarding MessagePorts.
    const fakeRenderWorker = {
      postMessage(msg: unknown) {
        workerScope.dispatchEvent(new MessageEvent('message', { data: msg }));
      },
    };
    const opts = {
      workers: (_kind: string) => fakeRenderWorker,
      location: { search: '?flags=physical-artifacts,shelter-hearth,subsun-glitter' },
    } as unknown as Parameters<NonNullable<typeof shelterHearthFlag.configure>>[0];

    const cleanA = physicalArtifactsFlag.configure?.(opts);
    const cleanB = shelterHearthFlag.configure?.(opts);
    const cleanC = subsunGlitterFlag.configure?.(opts);
    opts.workers?.('render', 0);

    // 3. Apply all 3 flags to a minimal App stub and wait for all 3 lazy boots to subscribe.
    const ringListeners = new Set<(next: { readonly spec: RingSpec }) => void>();
    const fakeApp = {
      spec,
      started: Promise.resolve(true),
      readLiveView: () => ({ pos: { ts0: 1, s: 80, u: 15, h: 24 } }),
      onView: () => () => {},
      onRingChange: (fn: (next: { readonly spec: RingSpec }) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    // loadRing publishes once before storage reads and again after hydration. A late
    // second snapshot would overwrite the synthetic chime, even with render-sync ready.
    let artifactSnapshots = 0;
    const onSnapshot = () => {
      artifactSnapshots++;
    };
    document.addEventListener(PHYSICAL_ARTIFACTS_EVENT, onSnapshot);
    const stopA = physicalArtifactsFlag.apply?.(fakeApp);
    const stopB = shelterHearthFlag.apply?.(fakeApp);
    const stopC = subsunGlitterFlag.apply?.(fakeApp);

    // Artifact boot and render-sync subscribe independently, alongside hearth and glitter.
    try {
      await waitFor(
        () => hearthActive && subsunActive && ringListeners.size >= 4 && artifactSnapshots >= 2,
      );
    } finally {
      document.removeEventListener(PHYSICAL_ARTIFACTS_EVENT, onSnapshot);
    }

    // 4. Drive live CustomEvents across all 3 bridges in real Chromium!
    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, {
        detail: {
          active: true,
          artifacts: [
            {
              id: 'live-chime-1',
              kind: 'chime',
              pos: { ts0: 1, s: 85, u: 16, h: 25 },
              label: 'Harmonic · Brass',
              distanceM: 5,
              patina: 0.25,
              author: 'local',
              audible: true,
            },
          ],
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(SHELTER_HEARTH_ENCLOSURE_EVENT, {
        detail: {
          active: true,
          ringKey: key,
          sheltered: true,
          enclosure: 0.85,
          hearthWarmth: 0.92,
          hasBeacon: true,
          onOptionBWindow: false,
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(SHELTER_HEARTH_BEACON_EVENT, {
        detail: {
          ringKey: key,
          pos: { ts0: 1, s: 120, u: 18, h: 26 },
          label: 'Campsite Beacon',
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(SUBSUN_GLITTER_STATE_EVENT, {
        detail: { active: true, reducedMotion: true },
      }),
    );

    await waitFor(
      () =>
        Array.isArray(artifactItems) &&
        artifactItems.length === 1 &&
        Array.isArray(hearthSources) &&
        hearthSources.length === 2 &&
        subsunReduced === true,
    );

    expect(artifactItems?.[0]).toMatchObject({
      id: 'live-chime-1',
      kind: 'chime',
      material: 'brass',
      scaleMode: 'harmonic',
      resonance: 0.92,
    });
    expect(artifactReduced).toBe(false);
    expect(hearthSources).toHaveLength(2);
    expect(subsunReduced).toBe(true);

    // 5. Full teardown clears active state & unsubscribes all listeners.
    stopA?.();
    stopB?.();
    stopC?.();
    cleanA?.();
    cleanB?.();
    cleanC?.();

    await waitFor(() => !hearthActive && !subsunActive && ringListeners.size === 0);
  });
});
