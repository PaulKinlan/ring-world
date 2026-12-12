// Parity, contract, and stub unit tests for `@arcward/ui` lazy panel registry (#4765, #5374).
import type { ObsRecord } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { discoverPanels } from './discover.ts';
import {
  CONDITIONAL_PANEL_SPECS,
  DORMANT_PANEL_SPECS,
  EAGER_PANELS,
  installConditionalStub,
  isDormantDeactivationEvent,
} from './lazy.ts';
import { A11Y_SETTINGS_EVENT, A11Y_SETTINGS_READY_EVENT } from './panels/a11y-settings/types.ts';
import {
  PHYSICAL_ARTIFACTS_EVENT,
  PHYSICAL_ARTIFACTS_READY_EVENT,
} from './panels/artifacts/types.ts';
import { EXPLORE_FLAG } from './panels/atlas/helpers.ts';
import { BUILDING_HUD_EVENT, BUILDING_READY_EVENT } from './panels/building/types.ts';
import { SIGNAL_CAIRNS_EVENT, SIGNAL_CAIRNS_READY_EVENT } from './panels/cairns/types.ts';
import { CAVES_HUD_EVENT, CAVES_HUD_READY_EVENT } from './panels/caves-hud/types.ts';
import { CHORD_DRIVE_EVENT, CHORD_DRIVE_READY_EVENT } from './panels/chord-arc/types.ts';
import { CORIOLIS_HOPS_EVENT, CORIOLIS_HOPS_READY_EVENT } from './panels/coriolis-hops/types.ts';
import {
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
} from './panels/echo-stones/types.ts';
import { FAUNA_GUIDE_EVENT, FAUNA_GUIDE_READY_EVENT } from './panels/fauna-guide/types.ts';
import { FIELD_JOURNAL_EVENT, FIELD_JOURNAL_READY_EVENT } from './panels/field-journal/types.ts';
import { FLAG_HUB_EVENT, FLAG_HUB_READY_EVENT } from './panels/flag-hub/types.ts';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
} from './panels/flight-overdrive/types.ts';
import { GEAR_HUD_EVENT, GEAR_READY_EVENT } from './panels/gear/types.ts';
import { HYDRO_SKIMMER_EVENT, HYDRO_SKIMMER_READY_EVENT } from './panels/hydro-skimmer/types.ts';
import { INVENTORY_HUD_EVENT, INVENTORY_READY_EVENT } from './panels/inventory/types.ts';
import { SKY_ARCH_BEACONS_ACTION_EVENT, SKY_ARCH_BEACONS_EVENT } from './panels/presence/types.ts';
import { RIM_ASCENDER_EVENT, RIM_ASCENDER_READY_EVENT } from './panels/rim-ascender/types.ts';
import { SCRIPT_DECODER_EVENT, SCRIPT_DECODER_READY_EVENT } from './panels/script-decoder/types.ts';
import {
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_READY_EVENT,
} from './panels/survey-callouts/types.ts';
import { SURVIVAL_HUD_EVENT, SURVIVAL_READY_EVENT } from './panels/survival/types.ts';
import { RING_THERMALS_EVENT, RING_THERMALS_READY_EVENT } from './panels/thermals/types.ts';
import { TRANSIT_RIDE_EVENT, TRANSIT_RIDE_READY_EVENT } from './panels/transit-ride/types.ts';
import { UNIVERSE_CHART_EVENT, UNIVERSE_CHART_READY_EVENT } from './panels/universe-chart/types.ts';
import {
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
} from './panels/weather-hud/types.ts';
import { WORLD_LAB_EVENT, WORLD_LAB_READY_EVENT } from './panels/world-lab/types.ts';
import {
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
} from './panels/world-markings/types.ts';
import { fakeApi, fakeState } from './testing.ts';
import type { Panel, PanelContext } from './types.ts';

interface ExpectedDormantContract {
  readonly events: readonly string[];
  readonly readyEvent?: string;
  readonly readyAction?: {
    readonly event: string;
    readonly detail: Readonly<Record<string, unknown>>;
  };
  readonly datasetKey?: string;
}

const EXPECTED_DORMANT_CONTRACTS: Readonly<Record<string, ExpectedDormantContract>> = {
  'a11y-settings': { events: [A11Y_SETTINGS_EVENT], readyEvent: A11Y_SETTINGS_READY_EVENT },
  artifacts: { events: [PHYSICAL_ARTIFACTS_EVENT], readyEvent: PHYSICAL_ARTIFACTS_READY_EVENT },
  building: { events: [BUILDING_HUD_EVENT], readyEvent: BUILDING_READY_EVENT },
  cairns: { events: [SIGNAL_CAIRNS_EVENT], readyEvent: SIGNAL_CAIRNS_READY_EVENT },
  'caves-hud': { events: [CAVES_HUD_EVENT], readyEvent: CAVES_HUD_READY_EVENT },
  'chord-arc': { events: [CHORD_DRIVE_EVENT], readyEvent: CHORD_DRIVE_READY_EVENT },
  'coriolis-hops': { events: [CORIOLIS_HOPS_EVENT], readyEvent: CORIOLIS_HOPS_READY_EVENT },
  'echo-stones': {
    events: [ECHO_STONES_EVENT],
    readyEvent: ECHO_STONES_READY_EVENT,
    datasetKey: ECHO_STONES_DATASET_KEY,
  },
  'fauna-guide': { events: [FAUNA_GUIDE_EVENT], readyEvent: FAUNA_GUIDE_READY_EVENT },
  'field-journal': { events: [FIELD_JOURNAL_EVENT], readyEvent: FIELD_JOURNAL_READY_EVENT },
  'flag-hub': { events: [FLAG_HUB_EVENT], readyEvent: FLAG_HUB_READY_EVENT },
  'flight-overdrive': {
    events: [FLIGHT_OVERDRIVE_EVENT],
    readyEvent: FLIGHT_OVERDRIVE_READY_EVENT,
  },
  gear: { events: [GEAR_HUD_EVENT], readyEvent: GEAR_READY_EVENT },
  'hydro-skimmer': { events: [HYDRO_SKIMMER_EVENT], readyEvent: HYDRO_SKIMMER_READY_EVENT },
  inventory: { events: [INVENTORY_HUD_EVENT], readyEvent: INVENTORY_READY_EVENT },
  presence: {
    events: [SKY_ARCH_BEACONS_EVENT],
    readyAction: { event: SKY_ARCH_BEACONS_ACTION_EVENT, detail: { type: 'ready' } },
  },
  'rim-ascender': { events: [RIM_ASCENDER_EVENT], readyEvent: RIM_ASCENDER_READY_EVENT },
  'script-decoder': { events: [SCRIPT_DECODER_EVENT], readyEvent: SCRIPT_DECODER_READY_EVENT },
  'survey-callouts': {
    events: [SURVEY_CALLOUTS_EVENT],
    readyEvent: SURVEY_CALLOUTS_READY_EVENT,
    datasetKey: SURVEY_CALLOUTS_DATASET_KEY,
  },
  survival: { events: [SURVIVAL_HUD_EVENT], readyEvent: SURVIVAL_READY_EVENT },
  thermals: { events: [RING_THERMALS_EVENT], readyEvent: RING_THERMALS_READY_EVENT },
  'transit-ride': { events: [TRANSIT_RIDE_EVENT], readyEvent: TRANSIT_RIDE_READY_EVENT },
  'universe-chart': { events: [UNIVERSE_CHART_EVENT], readyEvent: UNIVERSE_CHART_READY_EVENT },
  'weather-hud': { events: [WEATHER_PRECIP_HUD_EVENT], readyEvent: WEATHER_PRECIP_HUD_READY_EVENT },
  'world-lab': { events: [WORLD_LAB_EVENT], readyEvent: WORLD_LAB_READY_EVENT },
  'world-markings': {
    events: [WORLD_MARKINGS_EVENT],
    readyAction: { event: WORLD_MARKINGS_ACTION_EVENT, detail: { type: 'ready' } },
  },
};

describe('@arcward/ui lazy panel partition & metadata parity', () => {
  it('partitions 100% of discoverPanels() into disjoint EAGER, DORMANT, and CONDITIONAL sets with exact contract strings', async () => {
    const discovered = discoverPanels();
    const byId = new Map(discovered.map((p) => [p.id, p]));
    expect(byId.size).toBe(discovered.length);

    const eagerIds = EAGER_PANELS.map((p) => p.id);
    const dormantIds = DORMANT_PANEL_SPECS.map((s) => s.id);
    const conditionalIds = CONDITIONAL_PANEL_SPECS.map((s) => s.id);

    expect(new Set(eagerIds).size).toBe(eagerIds.length);
    expect(new Set(dormantIds).size).toBe(dormantIds.length);
    expect(new Set(conditionalIds).size).toBe(conditionalIds.length);

    const seen = new Set<string>();
    for (const id of [...eagerIds, ...dormantIds, ...conditionalIds]) {
      expect(seen.has(id), `${id} duplicated across panel partitions`).toBe(false);
      seen.add(id);
    }

    const combinedIds = [...eagerIds, ...dormantIds, ...conditionalIds].sort();
    expect(combinedIds).toEqual(discovered.map((p) => p.id).sort());
    expect(Object.keys(EXPECTED_DORMANT_CONTRACTS).sort()).toEqual([...dormantIds].sort());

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

      const expectedContract = EXPECTED_DORMANT_CONTRACTS[spec.id];
      expect(spec.events, `${spec.id} events mismatch`).toEqual(expectedContract?.events);
      expect(spec.readyEvent, `${spec.id} readyEvent mismatch`).toBe(expectedContract?.readyEvent);
      expect(spec.readyAction, `${spec.id} readyAction mismatch`).toEqual(
        expectedContract?.readyAction,
      );
      expect(spec.datasetKey, `${spec.id} datasetKey mismatch`).toBe(expectedContract?.datasetKey);

      const mod = await spec.load();
      expect(mod.default.id).toBe(spec.id);
    }

    for (const spec of CONDITIONAL_PANEL_SPECS) {
      const real = byId.get(spec.id);
      expect(real, `missing discovered panel for ${spec.id}`).toBeDefined();
      expect(spec.area, `${spec.id} area mismatch`).toBe(real?.area);
      expect(spec.order, `${spec.id} order mismatch`).toBe(real?.order);
      expect(Boolean(spec.devOnly), `${spec.id} devOnly mismatch`).toBe(Boolean(real?.devOnly));
      expect(Boolean(spec.toggled), `${spec.id} toggled mismatch`).toBe(Boolean(real?.toggled));

      const mod = await spec.load();
      expect(mod.default.id).toBe(spec.id);
    }
  });

  it('activates conditional specs strictly when their host/state conditions hold', () => {
    const byId = new Map(CONDITIONAL_PANEL_SPECS.map((s) => [s.id, s]));
    const errors = byId.get('errors');
    const waypoints = byId.get('waypoints');
    const toast = byId.get('discovery-toast');
    expect(errors && waypoints && toast).toBeDefined();

    const base = fakeState();
    const flagOn = fakeState({ address: { ...base.address, flags: [EXPLORE_FLAG] } });

    expect(errors?.when(fakeApi({ dev: false }), base)).toBe(false);
    expect(errors?.when(fakeApi({ dev: true }), base)).toBe(true);

    for (const spec of [waypoints, toast]) {
      expect(spec?.when(fakeApi({ explore: false }), base)).toBe(false);
      expect(spec?.when(fakeApi({ explore: false }), flagOn)).toBe(false);
      expect(spec?.when(fakeApi({ explore: true }), base)).toBe(true);
      expect(spec?.when(fakeApi({ explore: undefined }), base)).toBe(false);
      expect(spec?.when(fakeApi({ explore: undefined }), flagOn)).toBe(true);
    }
  });

  it('installConditionalStub defers load until active, replays buffered errors, and cancels on destroy', async () => {
    let active = false;
    let loadCount = 0;
    const mountedSpy = vi.fn();
    const receivedBatches: unknown[][] = [];
    const el = { hidden: true, ownerDocument: {}, remove: vi.fn() } as unknown as HTMLElement;
    const ctx: PanelContext = {
      api: fakeApi({ dev: true }),
      state: fakeState(),
      el,
      toast: vi.fn(),
      invalidate: vi.fn(),
      set: vi.fn(),
    };
    const fakePanel: Panel = {
      id: 'errors',
      area: 'bottom-right',
      order: 10,
      devOnly: true,
      mount() {
        return {
          records(batch) {
            receivedBatches.push([...batch]);
          },
        };
      },
    };
    const slot = installConditionalStub(
      {
        id: 'errors',
        area: 'bottom-right',
        order: 10,
        devOnly: true,
        when: () => active,
        load: async () => {
          loadCount++;
          return { default: fakePanel };
        },
      },
      ctx,
      {
        isDestroyed: () => false,
        onMounted: mountedSpy,
        onLoadError: vi.fn(),
        onMountError: vi.fn(),
      },
    );

    expect(slot.check()).toBe(true);
    expect(loadCount).toBe(0);
    expect(el.hidden).toBe(true);

    // Buffers only error records up to cap while loading.
    slot.panelInst.records?.([
      { k: 'hist', n: 'gpu', th: 'render', t: 1, count: 1, p50: 1, p95: 1, p99: 1, max: 1 },
      ...Array.from({ length: 25 }, (_, i) => ({
        k: 'error' as const,
        th: 'sim' as const,
        t: i,
        msg: `err-${i}`,
      })),
    ]);

    active = true;
    expect(slot.check()).toBe(false);
    expect(loadCount).toBe(1);

    await vi.waitFor(() => expect(mountedSpy).toHaveBeenCalledTimes(1));
    expect(el.hidden).toBe(false);
    expect(receivedBatches).toHaveLength(1);
    const firstBatch = receivedBatches[0] ?? [];
    expect(firstBatch).toHaveLength(20);
    expect((firstBatch[0] as { msg: string }).msg).toBe('err-5');

    // Destruction while in-flight ignores resolution cleanly.
    let resolveLate!: (mod: { default: Panel }) => void;
    const lateMount = vi.fn();
    const lateSlot = installConditionalStub(
      {
        id: 'waypoints',
        area: 'top-left',
        order: 52,
        when: () => true,
        load: () =>
          new Promise((r) => {
            resolveLate = r;
          }),
      },
      { ...ctx, el: { hidden: true, ownerDocument: {} } as unknown as HTMLElement },
      {
        isDestroyed: () => false,
        onMounted: lateMount,
        onLoadError: vi.fn(),
        onMountError: vi.fn(),
      },
    );
    expect(lateSlot.check()).toBe(false);
    lateSlot.panelInst.destroy?.();
    resolveLate({ default: fakePanel });
    await Promise.resolve();
    expect(lateMount).not.toHaveBeenCalled();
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

  it('buffers bounded perf records in toggled conditional stubs and replays visible state safely', async () => {
    let resolveLoad!: (mod: { readonly default: Panel }) => void;
    const loadedRecords: ObsRecord[] = [];
    const visibleCalls: boolean[] = [];
    const el = {
      hidden: true,
      dataset: {} as Record<string, string>,
      ownerDocument: { defaultView: null },
      replaceChildren() {},
    } as unknown as HTMLElement;

    let hudShown = false;
    const slot = installConditionalStub(
      {
        id: 'perf-hud',
        area: 'top-right',
        order: 3,
        toggled: true,
        bufferRecords: 'perf',
        when: () => hudShown,
        load: () =>
          new Promise<{ readonly default: Panel }>((r) => {
            resolveLoad = r;
          }),
      },
      {
        api: fakeApi({ dev: false }),
        state: fakeState(),
        el,
        set() {},
        toast() {},
        invalidate() {},
      },
      {
        isDestroyed: () => false,
        onMounted() {},
        onLoadError: vi.fn(),
        onMountError: vi.fn(),
      },
      { getHudShown: () => hudShown },
    );

    // Feed 140 perf records before toggle -> keeps latest 128 only.
    for (let i = 0; i < 140; i++) {
      slot.panelInst.records?.([
        { k: 'val', t: i, th: 'main', n: `m${i}`, v: i } as unknown as ObsRecord,
      ]);
    }
    expect(slot.check()).toBe(true);

    // Toggle on to start lazy load, then toggle back off mid-flight before resolve.
    hudShown = true;
    el.hidden = false;
    expect(slot.check()).toBe(false);
    hudShown = false;
    slot.panelInst.setVisible?.(false);

    resolveLoad({
      default: {
        id: 'perf-hud',
        area: 'top-right',
        order: 3,
        mount() {
          return {
            records(batch) {
              loadedRecords.push(...batch);
            },
            setVisible(show) {
              visibleCalls.push(show);
            },
          };
        },
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(loadedRecords).toHaveLength(128);
    expect((loadedRecords[0] as { n?: string }).n).toBe('m12');
    expect(visibleCalls).toEqual([false]);
    expect(el.hidden).toBe(true);
  });
});
