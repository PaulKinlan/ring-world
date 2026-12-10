// Unit tests for ?flags=shelter-hearth boot controller & render-worker MessagePort bridge.
import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachShelterHearth,
  buildHearthFromEnclosureDetail,
  buildHearthFromGearBeaconDetail,
  SHELTER_HEARTH_BEACON_EVENT,
  SHELTER_HEARTH_ENCLOSURE_EVENT,
  SHELTER_HEARTH_STATE_EVENT,
  wrapShelterHearthAbsS,
} from './boot.ts';
import {
  attachShelterHearthRenderBridge,
  type BridgedShelterHearthSource,
  createShelterHearthSender,
  isShelterHearthPortMessage,
  MAX_BRIDGED_HEARTHS,
  MAX_SHELTER_HEARTH_AIR_DENSITY,
  MAX_SHELTER_HEARTH_RING_KEY_CHARS,
  SHELTER_HEARTH_PORT_KEY,
  type ShelterHearthConfigInput,
  sanitizeShelterHearthConfig,
  sanitizeShelterHearthSources,
} from './render-bridge.ts';

describe('apps/web/shelter-hearth boot & render-bridge', () => {
  const specA = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
  const specB = ringSpecFromName('velvet-ridge', { ringClass: 'small' }).spec;
  const keyA = ringKey(specA);

  it('wraps extreme ts0 = 1e305 positions cleanly and blocks Option B window & prototype-polluted details', () => {
    const circ = specA.circumferenceM;
    const wrapped = wrapShelterHearthAbsS({ ts0: 1e305, s: 12.5, u: 0, h: 4 }, circ);
    expect(wrapped).not.toBeNull();
    expect(Number.isFinite(wrapped as number)).toBe(true);
    expect(wrapped as number).toBeGreaterThanOrEqual(0);
    expect(wrapped as number).toBeLessThan(circ);

    const hearthHuge = buildHearthFromEnclosureDetail(
      { active: true, sheltered: true, enclosure: 0.8, hearthWarmth: 0.7 },
      { ts0: 1e305, s: 12.5, u: 5, h: 2 },
      circ,
    );
    expect(hearthHuge).not.toBeNull();
    expect(hearthHuge?.s).toBe(wrapped);

    const beaconHuge = buildHearthFromGearBeaconDetail(
      { active: true, pos: { ts0: 1e305, s: 12.5, u: -3, h: 1 } },
      circ,
    );
    expect(beaconHuge).not.toBeNull();
    expect(beaconHuge?.s).toBe(wrapped);

    // Option B skylight glass bays suppress hearths.
    expect(
      buildHearthFromEnclosureDetail(
        { active: true, sheltered: true, onOptionBWindow: true, hearthWarmth: 0.9 },
        { ts0: 0, s: 10, u: 0, h: 2 },
        circ,
      ),
    ).toBeNull();

    // Prototype-inherited fields are ignored.
    const inheritedEnc = Object.create({ active: true, sheltered: true, hearthWarmth: 0.9 });
    expect(
      buildHearthFromEnclosureDetail(inheritedEnc, { ts0: 0, s: 10, u: 0, h: 2 }, circ),
    ).toBeNull();
    const inheritedPos = Object.create({ ts0: 0, s: 10, u: 0, h: 2 });
    expect(buildHearthFromGearBeaconDetail({ active: true, pos: inheritedPos }, circ)).toBeNull();
  });

  it('sanitizes hearth arrays/configs with own-property checks, air density cap & port handoff guards', () => {
    const inheritedConfig = Object.create({
      active: false,
      reducedMotion: true,
      hearths: [{ s: 1, u: 2, h: 3 }],
      airDensityOverride: 1.5,
    });
    const cleanInherited = sanitizeShelterHearthConfig(inheritedConfig);
    expect(cleanInherited.active).toBe(true);
    expect(Object.hasOwn(cleanInherited, 'hearths')).toBe(false);
    expect(Object.hasOwn(cleanInherited, 'airDensityOverride')).toBe(false);

    const clampedAir = sanitizeShelterHearthConfig({ active: true, airDensityOverride: 999 });
    expect(clampedAir.airDensityOverride).toBe(MAX_SHELTER_HEARTH_AIR_DENSITY);

    const rawSources = Array.from({ length: MAX_BRIDGED_HEARTHS + 8 }, (_, i) => ({
      s: i * 10,
      u: 0,
      h: 1,
      warmth: 2,
      radiusM: 99,
      plumeHeightM: 200,
    }));
    const cleanSources = sanitizeShelterHearthSources([
      Object.create({ s: 5, u: 5, h: 5 }),
      ...rawSources,
    ]);
    expect(cleanSources).toHaveLength(MAX_BRIDGED_HEARTHS);
    expect(cleanSources?.[0]?.s).toBe(0);
    expect(cleanSources?.[0]?.warmth).toBe(1);
    expect(cleanSources?.[0]?.radiusM).toBe(24);
    expect(cleanSources?.[0]?.plumeHeightM).toBe(80);

    const ch = new MessageChannel();
    try {
      expect(isShelterHearthPortMessage({ [SHELTER_HEARTH_PORT_KEY]: true, port: ch.port2 })).toBe(
        true,
      );
      expect(
        isShelterHearthPortMessage(
          Object.create({ [SHELTER_HEARTH_PORT_KEY]: true, port: ch.port2 }),
        ),
      ).toBe(false);
      expect(isShelterHearthPortMessage({ [SHELTER_HEARTH_PORT_KEY]: true, port: [] })).toBe(false);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('forwards sanitized hearths over the render bridge and isolates ring swaps & throwing passes', async () => {
    const scope = new EventTarget();
    const baseOnRing = vi.fn(() => {
      throw new Error('base ring boom');
    });
    const hooks = attachShelterHearthRenderBridge(scope as unknown as WorkerScope, {
      onRing: baseOnRing,
    });
    const receivedHearths: Array<readonly BridgedShelterHearthSource[] | null> = [];
    const receivedActive: boolean[] = [];
    const fakePass: RenderPass & {
      setActive(a: boolean): void;
      setHearths(h: readonly BridgedShelterHearthSource[] | null): void;
      setReducedMotion(r: boolean): void;
      setAirDensityOverride(d: number | null): void;
    } = {
      name: 'shelter-hearth',
      order: 350,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setActive(a) {
        receivedActive.push(a);
      },
      setHearths(h) {
        receivedHearths.push(h);
      },
      setReducedMotion() {},
      setAirDensityOverride() {},
    };

    hooks.onPasses?.([fakePass], specA);
    const ch = new MessageChannel();
    let delivered = 0;
    const onMsg = (): void => {
      delivered++;
    };
    ch.port2.addEventListener('message', onMsg);
    try {
      scope.dispatchEvent(
        Object.assign(new Event('message'), {
          data: { [SHELTER_HEARTH_PORT_KEY]: true, port: ch.port2 },
        }),
      );
      const sender = createShelterHearthSender(ch.port1);
      // Oversized ringKey is dropped cleanly.
      sender.send('z'.repeat(MAX_SHELTER_HEARTH_RING_KEY_CHARS + 1), { active: true });

      sender.send(keyA, {
        active: true,
        hearths: [{ s: 42, u: -4, h: 3, warmth: 0.8 }],
      });
      await vi.waitFor(() => expect(delivered).toBeGreaterThanOrEqual(1), {
        interval: 1,
        timeout: 5_000,
      });
      expect(receivedHearths.at(-1)?.[0]?.s).toBe(42);
      expect(receivedActive.at(-1)).toBe(true);

      // Ring swap to specB disables mismatched hearths cleanly even if baseOnRing throws.
      expect(() => hooks.onRing?.(specB)).not.toThrow();
      expect(baseOnRing).toHaveBeenCalledTimes(1);
      expect(receivedActive.at(-1)).toBe(false);
      expect(receivedHearths.at(-1)).toBeNull();
      sender.close();
    } finally {
      ch.port2.removeEventListener('message', onMsg);
      ch.port2.close();
    }
  });

  it('couples live enclosure + beacon events, isolates startup rejections & cleans up on stop()', async () => {
    const sent: Array<{ key: string; config: ShelterHearthConfigInput }> = [];
    const cleared: Array<string | undefined> = [];
    let closed = false;
    const docTarget = new EventTarget();
    const winTarget = new EventTarget();
    const app = {
      spec: specA,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 1e305, s: 15, u: 2, h: 3 },
        look: [0, 0] as const,
      }),
      onRingChange: () => () => {
        throw new Error('unsub boom');
      },
    } as unknown as App;

    const ctrl = attachShelterHearth(app, {
      doc: docTarget as unknown as Document,
      win: winTarget as unknown as Window,
      renderSender: {
        send: (key, config) => sent.push({ key, config }),
        setReducedMotion: () => {},
        clear: (key) => cleared.push(key),
        close: () => {
          closed = true;
        },
      },
    });

    docTarget.dispatchEvent(
      new CustomEvent(SHELTER_HEARTH_ENCLOSURE_EVENT, {
        detail: { ringKey: keyA, active: true, sheltered: true, hearthWarmth: 0.8 },
      }),
    );
    expect(sent.at(-1)?.config.hearths).toHaveLength(1);

    // Beacon at huge ts0 deduplicates within < 1 m.
    docTarget.dispatchEvent(
      new CustomEvent(SHELTER_HEARTH_BEACON_EVENT, {
        detail: { ringKey: keyA, active: true, pos: { ts0: 0, s: 50, u: 1, h: 2 } },
      }),
    );
    docTarget.dispatchEvent(
      new CustomEvent(SHELTER_HEARTH_BEACON_EVENT, {
        detail: { ringKey: keyA, active: true, pos: { ts0: 0, s: 50.4, u: 1.2, h: 2 } },
      }),
    );
    expect(sent.at(-1)?.config.hearths).toHaveLength(2);

    // Array patch & prototype-inherited state events are ignored cleanly.
    const countBefore = sent.length;
    ctrl.setHearthState([] as unknown as Partial<ShelterHearthConfigInput>);
    expect(sent).toHaveLength(countBefore);
    docTarget.dispatchEvent(
      new CustomEvent(SHELTER_HEARTH_STATE_EVENT, {
        detail: Object.create({ active: false, hearths: [] }),
      }),
    );
    expect(sent.at(-1)?.config.active).toBe(true);

    // Rejected app.started while spec is initially undefined never triggers unhandled rejection.
    const deferredCtrl = attachShelterHearth(
      {
        spec: undefined,
        started: Promise.reject(new Error('boot aborted')),
      } as unknown as App,
      { doc: docTarget as unknown as Document, win: winTarget as unknown as Window },
    );
    await Promise.resolve();
    expect(() => deferredCtrl.stop()).not.toThrow();

    expect(() => ctrl.stop()).not.toThrow();
    expect(closed).toBe(true);
    expect(cleared).toContain(keyA);
  });
});
