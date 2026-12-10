// Parity and filtering unit tests for @arcward/ui lazy dormant panel registry (#4765).
import { describe, expect, it } from 'vitest';
import { discoverPanels } from './discover.ts';
import { DORMANT_PANEL_SPECS, EAGER_PANELS, isDormantDeactivationEvent } from './lazy.ts';

describe('@arcward/ui lazy panel partition & metadata parity', () => {
  it('partitions 100% of discoverPanels() into disjoint EAGER_PANELS and DORMANT_PANEL_SPECS', async () => {
    const discovered = discoverPanels();
    const byId = new Map(discovered.map((p) => [p.id, p]));
    expect(byId.size).toBe(discovered.length);

    const eagerIds = EAGER_PANELS.map((p) => p.id);
    const dormantIds = DORMANT_PANEL_SPECS.map((s) => s.id);

    expect(new Set(eagerIds).size).toBe(eagerIds.length);
    expect(new Set(dormantIds).size).toBe(dormantIds.length);

    for (const id of dormantIds) {
      expect(eagerIds.includes(id), `${id} cannot appear in both eager and dormant sets`).toBe(
        false,
      );
    }

    const combinedIds = [...eagerIds, ...dormantIds].sort();
    expect(combinedIds).toEqual(discovered.map((p) => p.id).sort());

    for (const spec of DORMANT_PANEL_SPECS) {
      const real = byId.get(spec.id);
      expect(real, `missing discovered panel for ${spec.id}`).toBeDefined();
      expect(spec.area, `${spec.id} area mismatch`).toBe(real?.area);
      expect(spec.order, `${spec.id} order mismatch`).toBe(real?.order);
      expect(Boolean(real?.toggled), `${spec.id} cannot be toggled`).toBe(false);
      expect(Boolean(real?.devOnly), `${spec.id} cannot be devOnly`).toBe(false);
      expect(
        spec.events.length,
        `${spec.id} must declare at least one trigger event`,
      ).toBeGreaterThan(0);

      const mod = await spec.load();
      expect(mod.default.id).toBe(spec.id);
    }
  });

  it('ignores non-object, array, and explicit inactive payloads while dormant', () => {
    const fakeEvent = (detail: unknown): Event => ({ detail }) as unknown as Event;

    expect(isDormantDeactivationEvent(fakeEvent(undefined))).toBe(true);
    expect(isDormantDeactivationEvent(fakeEvent(null))).toBe(true);
    expect(isDormantDeactivationEvent(fakeEvent('bad'))).toBe(true);
    expect(isDormantDeactivationEvent(fakeEvent([]))).toBe(true);
    expect(isDormantDeactivationEvent(fakeEvent({ active: false }))).toBe(true);
    expect(isDormantDeactivationEvent(fakeEvent({ enabled: false }))).toBe(true);
    expect(isDormantDeactivationEvent(fakeEvent({ visible: false }))).toBe(true);

    expect(isDormantDeactivationEvent(fakeEvent({ active: true }))).toBe(false);
    expect(isDormantDeactivationEvent(fakeEvent({ active: true, visible: false }))).toBe(false);
    expect(isDormantDeactivationEvent(fakeEvent({ enabled: true }))).toBe(false);
    expect(isDormantDeactivationEvent(fakeEvent({ visible: true }))).toBe(false);
    expect(isDormantDeactivationEvent(fakeEvent({ visible: false, open: true }))).toBe(false);
    expect(isDormantDeactivationEvent(fakeEvent({ id: 'cue-1', tag: 'WIND' }))).toBe(false);
  });
});
