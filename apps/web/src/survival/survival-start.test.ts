// Comprehensive Node tests & 60-minute Expedition playtest for Wave 50 `web-survival-start` (#5967).
import type { RenderPass, RingPos, WorkerScope } from '@arcward/core';
import { TILE_BASE_M } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { INVENTORY_ACTION_EVENT } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import survivalFlag from '../flags/survival.ts';
import { attachSurvivalBridge } from './boot.ts';
import { computeDroppedPackMarker } from './helpers.ts';
import {
  attachRenderBridge,
  createSurvivalRenderSender,
  SURVIVAL_PORT_KEY,
} from './render-bridge.ts';
import {
  buildSurvivalScopeKey,
  loadSurvivalPreferences,
  loadSurvivalSave,
  nextUnseenSurvivalHint,
  saveSurvivalPreferences,
} from './save-store.ts';
import { SURVIVAL_PREFS_KEY, SURVIVAL_SAVE_PREFIX } from './types.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
});

class TestDoc extends EventTarget {
  readonly documentElement = { classList: { contains: () => false } };
  readonly activeElement = null;
  visibilityState: DocumentVisibilityState = 'visible';
  querySelector(): null {
    return null;
  }
}

function makeMemoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    storage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    },
  };
}

function makeTestApp(ringName = 'verdant-halo') {
  const { spec } = ringSpecFromName(ringName, { ringClass: 'small' });
  let pos: RingPos = { ts0: 5, s: 12, u: 0, h: 12 };
  let look: [number, number] = [0, 0];
  let timeS = 0;
  const teleports: RingPos[] = [];
  const surveyHandlers = new Set<(msg: Record<string, unknown>) => void>();

  const app = {
    spec,
    flags: ['survival'],
    readLiveView: () => ({ tick: 1, pos: { ...pos }, look: [...look] as const }),
    readCurrentView: () => ({
      pos: { ...pos },
      look: [...look] as const,
      timeS,
      mode: 'walk' as const,
    }),
    onRingChange: () => () => {},
    sim: {
      send(msg: { type?: string; pos?: RingPos }) {
        if (msg.type === 'teleport' && msg.pos) {
          pos = { ...msg.pos };
          teleports.push({ ...msg.pos });
        }
      },
      on(type: string, fn: (msg: Record<string, unknown>) => void) {
        if (type === 'survey') surveyHandlers.add(fn);
        return () => surveyHandlers.delete(fn);
      },
    },
  } as unknown as App;

  return {
    spec,
    app,
    teleports,
    setPos(next: RingPos) {
      pos = { ...next };
    },
    getPos: () => pos,
    setLook(next: [number, number]) {
      look = next;
    },
    setTimeS(next: number) {
      timeS = next;
    },
    emitSurvey(sector: string) {
      for (const fn of surveyHandlers) {
        fn({ v: 1, type: 'survey', kind: 'ground', sector, material: 'soil', distanceM: 90 });
      }
    },
  };
}

describe('web-survival-start core mechanics (#5967, Design 75)', () => {
  it('isolates Survival saves from Explore saves and sanitizes corrupt/polluted payloads', () => {
    const { data, storage } = makeMemoryStorage();
    data.set('arcward.atlas.v1', '{"bookmarks":3}');

    expect(buildSurvivalScopeKey('ring-a', '/r/ring-a', 'p1')).toBe('r:ring-a');
    expect(buildSurvivalScopeKey('ring-a', '/w/ring-a', 'player-42')).toBe('w:ring-a:player-42');
    expect(buildSurvivalScopeKey('ring-a', '/w/ring-a', '__proto__')).toBe('w:ring-a:local-player');

    // Oversized or prototype-polluted JSON returns null safely.
    data.set(`${SURVIVAL_SAVE_PREFIX}r:bad`, '{"__proto__":{},"v":1}');
    expect(loadSurvivalSave('r:bad', storage)).toBeNull();
    data.set(SURVIVAL_PREFS_KEY, '{"__proto__":{}}');
    expect(loadSurvivalPreferences(storage).newRingMode).toBe('survival');
    expect(data.get('arcward.atlas.v1')).toBe('{"bookmarks":3}');

    const prefs = loadSurvivalPreferences(storage);
    expect(nextUnseenSurvivalHint(prefs)).toBe('check-yourself');
    saveSurvivalPreferences(storage, {
      ...prefs,
      hintsSeen: { ...prefs.hintsSeen, 'check-yourself': true },
    });
    expect(nextUnseenSurvivalHint(loadSurvivalPreferences(storage))).toBe('make-camp');
  });

  it('pauses needs drain completely while tab visibilityState === hidden (SM4)', () => {
    const doc = new TestDoc();
    const { storage } = makeMemoryStorage();
    const { app, setPos, setTimeS } = makeTestApp('verdant-halo');

    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      audio: null,
      storage,
      getGroundHeightM: () => 12,
      waterLevelM: 0,
    });

    setPos({ ts0: 25, s: 10, u: 120, h: 12 });
    setTimeS(60);
    const beforeHide = ctrl.sampleNow().survival.hydration;

    // Hide tab across a massive clock jump -> zero drain on resume!
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    setTimeS(7_200);
    const duringHidden = ctrl.sampleNow().survival.hydration;
    expect(duringHidden).toBe(beforeHide);

    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    const rightOnResume = ctrl.sampleNow().survival.hydration;
    expect(rightOnResume).toBe(beforeHide);

    ctrl.stop();
  });

  it('computes wrap-safe dropped-pack compass bearing and bridges cues to SurvivalCuesPass', () => {
    const { spec } = makeTestApp('amber-arc');
    const viewer: RingPos = { ts0: 100, s: 10, u: 0, h: 12 };
    const packPos: RingPos = { ts0: 100, s: 110, u: 100, h: 12 };
    const marker = computeDroppedPackMarker(spec, viewer, 0, {
      id: 'pack-1',
      owner: 'local-player',
      pos: packPos,
      items: [{ itemId: 'rock', count: 2 }],
      createdS: 10,
    });
    expect(marker).not.toBeNull();
    expect(marker?.bearingDeg).toBe(45);
    expect(Math.round(marker?.distanceM ?? 0)).toBe(141);

    // Render-worker bridge test (dedupe + pass update + clean clear).
    const received: unknown[] = [];
    const passCalls: unknown[] = [];
    const fakeScope = new EventTarget() as EventTarget & WorkerScope;
    const hooks = attachRenderBridge(fakeScope);
    const fakePass: RenderPass & { set: (p: unknown) => void } = {
      name: 'survival-cues',
      order: 860,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      set(p: unknown) {
        passCalls.push(p);
      },
    } as unknown as RenderPass & { set: (p: unknown) => void };
    hooks.onPasses?.([fakePass], spec);

    const sender = createSurvivalRenderSender({
      postMessage: (m) => received.push(m),
      close() {},
    });
    sender.send({ cold: 0.4, thirst: 0, air: 0, enabled: true, reducedMotion: false });
    sender.send({ cold: 0.4, thirst: 0, air: 0, enabled: true, reducedMotion: false });
    expect(received).toHaveLength(1);

    const ch = new MessageChannel();
    const realSender = createSurvivalRenderSender(ch.port1);
    fakeScope.dispatchEvent(
      new MessageEvent('message', { data: { [SURVIVAL_PORT_KEY]: true, port: ch.port2 } }),
    );
    realSender.send({ cold: 0.5, thirst: 0.25, air: 0, enabled: true, reducedMotion: true });
    expect(passCalls.length).toBeGreaterThanOrEqual(1);
    realSender.close();
    ch.port1.close();
    ch.port2.close();
  });

  it('transfers survival render port in apply(app) without configure() for live options-drawer compatibility', async () => {
    const { spec } = makeTestApp('amber-arc');
    expect(survivalFlag.configure).toBeUndefined();
    const sentToRender: Array<{ msg: Record<string, unknown>; transfer?: Transferable[] }> = [];
    const flagApp = {
      spec,
      flags: ['survival'],
      render: {
        send(msg: Record<string, unknown>, transfer?: Transferable[]) {
          sentToRender.push({ msg, transfer });
        },
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 100, s: 10, u: 0, h: 12 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;
    const stopFlag = survivalFlag.apply?.(flagApp);
    expect(typeof stopFlag).toBe('function');
    expect(sentToRender).toHaveLength(1);
    const first = sentToRender[0];
    expect(first?.msg[SURVIVAL_PORT_KEY]).toBe(true);
    expect(first?.msg.port).toBeTruthy();
    expect(first?.transfer).toEqual([first?.msg.port]);
    await import('./boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    stopFlag?.();
    if (first?.msg.port && typeof (first.msg.port as MessagePort).close === 'function') {
      (first.msg.port as MessagePort).close();
    }
  });

  it('plays through a 60-minute simulated Expedition against Design 75 §12 pacing goals', () => {
    const doc = new TestDoc();
    const { data, storage } = makeMemoryStorage();
    const { spec, app, setPos, setTimeS, getPos, teleports, emitSurvey } =
      makeTestApp('verdant-halo');

    // Locate bright daylight longitude so the explorer does not start outdoors in freezing umbra.
    const light = createLightSample();
    let dayS = 0;
    for (let i = 0; i < 64; i++) {
      const candS = (spec.circumferenceM * i) / 64;
      lightAtInto(spec, candS, 0, 0, light);
      if (light.sunVisible > 0.7) {
        dayS = candS;
        break;
      }
    }
    const dayTs0 = Math.floor(dayS / TILE_BASE_M);
    setPos({ ts0: dayTs0, s: 12, u: 0, h: 12 });

    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      audio: null,
      storage,
      pathname: '/r/verdant-halo',
      playerId: 'playtester',
      getGroundHeightM: () => 12,
      waterLevelM: 0,
    });

    // Minute 0..10: check yourself, dismiss hint, read sector danger rating.
    ctrl.openCheckYourself(true);
    ctrl.dismissHint('check-yourself');
    emitSurvey('basne-gen');
    expect(ctrl.getSnapshot().view.lastSurveyDanger).not.toBeNull();

    setPos({ ts0: dayTs0, s: 12, u: 80, h: 12 });
    for (let i = 0; i < 18; i++) ctrl.gatherMaterial();
    ctrl.forageNearest();
    ctrl.forageNearest();

    // Craft fire-kit + lean-to and establish Camp #1 (Ladder Step 2).
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'fire-kit' },
      }),
    );
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, { detail: { action: 'craft', recipeId: 'lean-to' } }),
    );
    const campRes = ctrl.makeCampHere('First Camp');
    expect(campRes.ok).toBe(true);
    const campPos = { ...getPos() };
    expect(ctrl.getSnapshot().view.ladder.step).toBeGreaterThanOrEqual(2);

    // Offload heavy surplus soil/clay/rock/sand to Camp #1 so pack stays light, craft Step 3..5 gear.
    const dropSurplusToCamp = () => {
      const curSlots = ctrl.getSnapshot().inventory.slots;
      for (let i = curSlots.length - 1; i >= 0; i--) {
        const s = curSlots[i];
        if (
          s &&
          (s.itemId === 'soil' ||
            s.itemId === 'sand' ||
            s.itemId === 'clay' ||
            s.itemId === 'rock' ||
            s.itemId === 'wood')
        ) {
          ctrl.storeInActiveCamp(i, s.count);
        }
      }
    };
    dropSurplusToCamp();
    ctrl.salvageRuin();
    ctrl.salvageRuin();
    ctrl.salvageRuin();
    ctrl.takeFromActiveCamp('sand', 2);
    ctrl.takeFromActiveCamp('rock', 4);
    ctrl.takeFromActiveCamp('clay', 2);
    for (let i = 0; i < 18; i++) {
      // Only keep fibre (lightweight) and ditch extra soil if needed; pack is < 22 kg cleanly.
      ctrl.gatherMaterial();
    }
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'survey-lens' },
      }),
    );
    expect(ctrl.getSnapshot().view.ladder.step).toBeGreaterThanOrEqual(3);
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'warm-cloak' },
      }),
    );
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'builder-part' },
      }),
    );
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, {
        detail: { action: 'craft', recipeId: 'station-repair-kit' },
      }),
    );
    const repairOut = ctrl.repairCurrentStation('relay-alpha');
    expect(repairOut.ok).toBe(true);
    expect(ctrl.getSnapshot().view.ladder.step).toBeGreaterThanOrEqual(5);

    // Craft 2 flasks + a torch, then simulate a 60-minute walking Expedition across sectors.
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, { detail: { action: 'craft', recipeId: 'flask' } }),
    );
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, { detail: { action: 'craft', recipeId: 'flask' } }),
    );
    doc.dispatchEvent(
      new CustomEvent(INVENTORY_ACTION_EVENT, { detail: { action: 'craft', recipeId: 'torch' } }),
    );
    let t = 0;
    let drinks = 0;
    let meals = 0;
    for (let step = 1; step <= 30; step++) {
      t += 120;
      // Follow sunlit arc segment smoothly as ring rotates during the 60-minute walk.
      let walkS = dayS + t * 2;
      lightAtInto(spec, walkS, 140, t, light);
      if (light.sunVisible < 0.4) {
        for (let probe = 0; probe < 16; probe++) {
          const cand = (spec.circumferenceM * probe) / 16;
          lightAtInto(spec, cand, 140, t, light);
          if (light.sunVisible > 0.7) {
            walkS = cand;
            break;
          }
        }
      }
      setPos({ ts0: Math.floor(walkS / TILE_BASE_M), s: walkS % TILE_BASE_M, u: 140, h: 12 });
      setTimeS(t);
      const snap = ctrl.sampleNow();
      if (snap.survival.hydration < 45 && ctrl.drinkHere().ok) drinks += 1;
      if (snap.survival.nutrition < 50 && ctrl.eatNearest().ok) meals += 1;
    }

    const hourSnap = ctrl.getSnapshot();
    expect(drinks).toBeGreaterThanOrEqual(1);
    expect(meals).toBeGreaterThanOrEqual(1);
    expect(hourSnap.survival.needsRespawn).toBe(false);

    // Store surplus at camp, then suffer thin-air blackout far away, wake at camp, recover dropped pack.
    const storeOut = ctrl.storeInActiveCamp(0, 1);
    expect(storeOut.ok).toBe(true);

    setPos({ ts0: campPos.ts0 + 200, s: 5, u: 250, h: 12_000 });
    ctrl.gatherMaterial();
    for (let k = 0; k < 60 && !ctrl.getSnapshot().survival.needsRespawn; k++) {
      t += 120;
      setTimeS(t);
      ctrl.sampleNow();
    }
    expect(ctrl.getSnapshot().survival.needsRespawn).toBe(true);
    const wakeOut = ctrl.wakeFromBlackoutNow();
    expect(wakeOut.ok).toBe(true);
    expect(teleports.length).toBeGreaterThanOrEqual(1);
    expect(Math.abs(getPos().ts0 - campPos.ts0)).toBeLessThan(5);

    expect(ctrl.fetchDroppedPackNow().ok).toBe(false);
    setPos({ ts0: campPos.ts0 + 200, s: 5, u: 250, h: 12_000 });
    expect(ctrl.fetchDroppedPackNow().ok).toBe(true);
    expect(ctrl.getSnapshot().view.droppedPackMarker).toBeNull();
    expect([...data.keys()].some((k) => k.startsWith(SURVIVAL_SAVE_PREFIX))).toBe(true);

    console.log(
      `[web-survival-start-playtest] 60m sim: drinks=${drinks}, meals=${meals}, ladder=${hourSnap.view.ladder.step}, camps=${hourSnap.view.camps.length}, teleports=${teleports.length}`,
    );

    ctrl.stop();
  });
});
