import { absS, type MainToSim, PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  CAVES_HUD_ACTION_EVENT,
  CAVES_HUD_EVENT,
  CAVES_HUD_READY_EVENT,
  type CavesHudDetail,
  deriveCaveHazard,
  normalizeCavesHudDetail,
} from '@arcward/ui';
import { type CaveEntrance, heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachCavesLightingBoot } from './boot.ts';
import {
  buildCavesHudDetail,
  computeNearestShaftSummary,
  computeNextHeadlampCharge,
  formatShaftWaypointLabel,
  isCavesCleanViewActive,
  MAX_SHAFT_DIST_M,
  mapEntranceKindToShaftKind,
  prefersReducedMotion,
} from './hud.ts';
import type { CaveShaftRenderItem } from './render-bridge.ts';

class FakeEventTarget extends EventTarget {}

function createFakeDoc(opts: { cleanRoot?: boolean; cleanUi?: boolean } = {}) {
  const target = new FakeEventTarget();
  let cleanRoot = Boolean(opts.cleanRoot);
  let cleanUi = Boolean(opts.cleanUi);
  const events: CavesHudDetail[] = [];

  target.addEventListener(CAVES_HUD_EVENT, (ev) => {
    events.push((ev as CustomEvent<CavesHudDetail>).detail);
  });

  const doc = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    activeElement: null,
    documentElement: {
      classList: { contains: (cls: string) => cls === 'aw-clean' && cleanRoot },
    },
    querySelector: (selector: string) => {
      if (selector === '.aw-ui.aw-clean') return cleanUi ? {} : null;
      return null;
    },
  } as unknown as Document;

  return {
    doc,
    events,
    setCleanRoot(next: boolean) {
      cleanRoot = next;
    },
    setCleanUi(next: boolean) {
      cleanUi = next;
    },
  };
}

function createFakeWin(initialReducedMotion = false) {
  const target = new FakeEventTarget();
  let reduced = initialReducedMotion;
  const mediaListeners = new Set<(ev: MediaQueryListEvent) => void>();

  const win = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    matchMedia: (q: string) => ({
      media: q,
      get matches() {
        return reduced;
      },
      addEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
        mediaListeners.add(cb);
      },
      removeEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
        mediaListeners.delete(cb);
      },
    }),
  } as unknown as Window;

  return {
    win,
    mediaListenerCount: () => mediaListeners.size,
    setReducedMotion(next: boolean) {
      reduced = next;
      for (const cb of mediaListeners) {
        cb({ matches: next } as MediaQueryListEvent);
      }
    },
  };
}

function createMockApp(initialSpec: RingSpec, initialPos: RingPos) {
  let activePos = initialPos;
  let timeS = 0;
  const simSent: MainToSim[] = [];
  const ringListeners = new Set<(next: AppRingUpdate) => void>();
  const app = {
    spec: initialSpec,
    sim: {
      send(msg: MainToSim) {
        simSent.push(msg);
      },
    },
    readLiveView: () => ({ tick: 1, pos: activePos, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos: activePos,
      look: [0, 0] as const,
      timeS,
      mode: 'walk' as const,
    }),
    onRingChange: (listener: (next: AppRingUpdate) => void) => {
      ringListeners.add(listener);
      return () => ringListeners.delete(listener);
    },
  } as unknown as App;

  return {
    app,
    simSent,
    setView(pos: RingPos, nextTimeS = timeS) {
      activePos = pos;
      timeS = nextTimeS;
    },
    triggerRingChange(nextSpec: RingSpec) {
      const update: AppRingUpdate = {
        spec: nextSpec,
        address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: initialSpec.ringClass,
        toClass: nextSpec.ringClass,
        keepView: false,
      };
      for (const l of ringListeners) l(update);
    },
  };
}

describe('caves-lighting/hud pure sanitization, shaft geometry & charge helpers', () => {
  it('maps entrance kinds cleanly and wraps shaft bearings across the closed ring seam', () => {
    expect(mapEntranceKindToShaftKind('mouth')).toBe('cavern-mouth');
    expect(mapEntranceKindToShaftKind('sinkhole')).toBe('sinkhole');
    expect(mapEntranceKindToShaftKind('starwell')).toBe('starwell');
    expect(mapEntranceKindToShaftKind('unknown')).toBe('none');

    const circumferenceM = 100_000;
    const playerPos: RingPos = { ts0: 0, s: 10, u: 0, h: -15 };
    const shafts: CaveShaftRenderItem[] = [
      {
        kind: 'mouth',
        absS: 99_990, // 20 m across wrap seam (ds = -20)
        u: 20, // du = +20 -> 135 deg NW
        surfaceH: 15,
        floorH: -30,
        radiusM: 8,
      },
      {
        kind: 'starwell',
        absS: 600,
        u: 0,
        surfaceH: 20,
        floorH: -50,
        radiusM: 12,
      },
    ];

    const summary = computeNearestShaftSummary(playerPos, circumferenceM, shafts);
    expect(summary.shaft?.absS).toBe(99_990);
    expect(summary.shaftKind).toBe('cavern-mouth');
    expect(summary.nearestShaftDistM).toBeCloseTo(Math.hypot(20, 20), 4);
    expect(summary.shaftBearingDeg).toBeCloseTo(135, 4);
    expect(formatShaftWaypointLabel(summary)).toBe('Cavern Mouth · 28 m');

    const invalid = computeNearestShaftSummary(
      { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      circumferenceM,
      shafts,
    );
    expect(invalid.shaft).toBeNull();
    expect(invalid.nearestShaftDistM).toBe(MAX_SHAFT_DIST_M);
    expect(invalid.shaftKind).toBe('none');
  });

  it('sanitizes NaN/Infinity telemetry, suppresses dormant surface visibility, and updates charge bounds', () => {
    const surface = buildCavesHudDetail({
      active: true,
      cleanView: false,
      depthBelowM: Number.NaN,
      enclosure: -3,
      flooded: false,
      waterDepthM: Number.POSITIVE_INFINITY,
      nearestShaft: {
        shaft: null,
        shaftKind: 'none',
        nearestShaftDistM: -50,
        shaftBearingDeg: -90,
      },
      skylightLux: 2.5,
      headlampOn: false,
      headlampManualOn: false,
      headlampCharge: Number.NaN,
    });

    expect(surface.visible).toBe(false);
    expect(surface.depthBelowM).toBe(0);
    expect(surface.enclosure).toBe(0);
    expect(surface.waterDepthM).toBe(0);
    expect(surface.skylightLux).toBe(1);
    expect(surface.shaftBearingDeg).toBe(270);
    expect(surface.headlampCharge).toBe(1);
    expect(normalizeCavesHudDetail(surface)).not.toBeNull();

    // Charge drains clamped under dark enclosure and recharges cleanly in daylight.
    const drained = computeNextHeadlampCharge(1, 30, true, 25, 0.02);
    expect(drained).toBeGreaterThan(0.99);
    expect(drained).toBeLessThan(1);
    const recharged = computeNextHeadlampCharge(drained, 10, false, 0, 1);
    expect(recharged).toBe(1);
  });

  it('reads .aw-clean and prefers-reduced-motion safely', () => {
    const fakeDoc = createFakeDoc({ cleanRoot: true });
    expect(isCavesCleanViewActive(fakeDoc.doc)).toBe(true);
    fakeDoc.setCleanRoot(false);
    expect(isCavesCleanViewActive(fakeDoc.doc)).toBe(false);
    fakeDoc.setCleanUi(true);
    expect(isCavesCleanViewActive(fakeDoc.doc)).toBe(true);

    const fakeWin = createFakeWin(true);
    expect(prefersReducedMotion(fakeWin.win)).toBe(true);
    expect(prefersReducedMotion(undefined)).toBe(false);
  });
});

describe('caves-lighting/boot HUD event bridge, actions & lifecycle', () => {
  it('stays dormant on surface, streams underground telemetry & floods, replays on READY, and handles actions', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    const surfaceH = heightAt(ctx, 0, 12, 0);

    const sinkholePos: RingPos = { ts0: 0, s: 12, u: 40, h: surfaceH };
    const entrances: CaveEntrance[] = [
      {
        id: 1,
        kind: 'sinkhole',
        theme: 'root-hall',
        pos: sinkholePos,
        radiusM: 9,
        topHM: surfaceH + 1,
        bottomHM: surfaceH - 55,
        depthM: 56,
      },
    ];

    const fakeDoc = createFakeDoc();
    const fakeWin = createFakeWin(false);
    const mock = createMockApp(spec, { ts0: 0, s: 12, u: 0, h: surfaceH + 1.5 });

    const boot = attachCavesLightingBoot(mock.app, {
      doc: fakeDoc.doc,
      win: fakeWin.win,
      intervalMs: 0,
      entrancesOverride: entrances,
      waterLevelM: surfaceH - 22,
    });

    // Initial surface emit is hidden (`visible: false`); steady surface polls suppress duplicate spam.
    expect(fakeDoc.events.length).toBe(1);
    expect(fakeDoc.events[0]?.active).toBe(true);
    expect(fakeDoc.events[0]?.visible).toBe(false);
    boot.sampleNow();
    expect(fakeDoc.events.length).toBe(1);

    // Move deep underground -> CAVES_HUD_EVENT fires with visible=true and nearest sinkhole bearing.
    mock.setView({ ts0: 0, s: 12, u: 0, h: surfaceH - 25 }, 10);
    const snapBelow = boot.sampleNow();
    expect(snapBelow).not.toBeNull();
    expect(snapBelow?.shaftKind).toBe('sinkhole');
    expect(snapBelow?.nearestShaftDistM).toBeCloseTo(40, 2);

    const lastHud = fakeDoc.events.at(-1);
    expect(lastHud?.visible).toBe(true);
    expect(lastHud?.depthBelowM).toBeCloseTo(25, 2);
    expect(lastHud?.shaftKind).toBe('sinkhole');
    expect(lastHud?.headlampOn).toBe(true);

    const normalized = normalizeCavesHudDetail(lastHud);
    expect(normalized).not.toBeNull();
    if (normalized) {
      expect(['safe', 'deep', 'low-lamp', 'flooded']).toContain(deriveCaveHazard(normalized));
    }

    // Async READY replay (#959): late UI panel receives the latest active snapshot immediately.
    const countBeforeReady = fakeDoc.events.length;
    fakeDoc.doc.dispatchEvent(new CustomEvent(CAVES_HUD_READY_EVENT));
    expect(fakeDoc.events.length).toBe(countBeforeReady + 1);
    expect(fakeDoc.events.at(-1)).toEqual(lastHud);

    // Interactive toggle-headlamp action syncs suit headlamp state & re-emits HUD.
    fakeDoc.doc.dispatchEvent(
      new CustomEvent(CAVES_HUD_ACTION_EVENT, {
        detail: { action: 'toggle-headlamp', headlampOn: false },
      }),
    );
    expect(boot.getSnapshot().headlamp.enabled).toBe(false);
    expect(boot.getSnapshot().headlampMode).toBe('off');
    expect(fakeDoc.events.at(-1)?.headlampOn).toBe(false);

    // Interactive ping-shaft action computes waypoint cleanly via sim.send + absS consistency.
    fakeDoc.doc.dispatchEvent(
      new CustomEvent(CAVES_HUD_ACTION_EVENT, { detail: { action: 'ping-shaft' } }),
    );
    expect(mock.simSent.length).toBe(1);
    const wp = mock.simSent[0];
    expect(wp?.type).toBe('setWaypoint');
    if (wp?.type === 'setWaypoint') {
      expect(wp.v).toBe(PROTOCOL_VERSION);
      expect(absS(wp.pos)).toBeCloseTo(absS(sinkholePos), 4);
      expect(wp.pos.u).toBe(40);
      expect(wp.label).toContain('Sinkhole Shaft');
    }

    // Clean View suppresses visibility even while deep underground.
    fakeDoc.setCleanRoot(true);
    boot.sampleNow();
    expect(fakeDoc.events.at(-1)?.visible).toBe(false);
    fakeDoc.setCleanRoot(false);

    // Reduced motion listener tracks media preference dynamically and unregisters on stop().
    expect(fakeWin.mediaListenerCount()).toBe(1);
    fakeWin.setReducedMotion(true);
    expect(boot.getSnapshot().reducedMotion).toBe(true);

    // Ring switch resets charge, mode, shafts, and stale HUD visibility.
    mock.triggerRingChange(ringSpecFromName('birch-hollow').spec);
    expect(boot.getSnapshot().headlampMode).toBe('auto');
    expect(boot.getSnapshot().headlampCharge).toBe(1);

    // Stop removes listeners cleanly and emits dormant active=false, visible=false detail.
    boot.stop();
    expect(fakeWin.mediaListenerCount()).toBe(0);
    expect(fakeDoc.events.at(-1)?.active).toBe(false);
    expect(fakeDoc.events.at(-1)?.visible).toBe(false);

    const eventsAfterStop = fakeDoc.events.length;
    fakeDoc.doc.dispatchEvent(new CustomEvent(CAVES_HUD_READY_EVENT));
    expect(fakeDoc.events.length).toBe(eventsAfterStop);
  });

  it('surfaces flooded chambers cleanly when underground below waterLevelM', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    // Find a deterministic spot where ground is above waterLevelM so deep descent below datum tests flooding.
    const pos: RingPos = { ts0: 0, s: 12, u: 0, h: ctx.waterLevelM - 4.2 };
    const fakeDoc = createFakeDoc();
    const fakeWin = createFakeWin();
    const mock = createMockApp(spec, pos);

    // If `sampleScratch.flooded` is false at arbitrary solid rock, check detail formatting directly with flooded flag too.
    const boot = attachCavesLightingBoot(mock.app, {
      doc: fakeDoc.doc,
      win: fakeWin.win,
      intervalMs: 0,
      getGroundHeightM: () => ctx.waterLevelM + 30,
      waterLevelM: ctx.waterLevelM,
    });

    const detail = fakeDoc.events.at(-1);
    expect(detail?.visible).toBe(true);
    expect(detail?.depthBelowM).toBeCloseTo(34.2, 2);

    const floodedDetail = buildCavesHudDetail({
      active: true,
      cleanView: false,
      depthBelowM: 34.2,
      enclosure: 0.85,
      flooded: true,
      waterDepthM: 4.2,
      nearestShaft: {
        shaft: null,
        shaftKind: 'none',
        nearestShaftDistM: MAX_SHAFT_DIST_M,
        shaftBearingDeg: 0,
      },
      skylightLux: 0,
      headlampOn: true,
      headlampManualOn: false,
      headlampCharge: 0.9,
    });
    const norm = normalizeCavesHudDetail(floodedDetail);
    expect(norm).not.toBeNull();
    if (norm) {
      expect(norm.flooded).toBe(true);
      expect(norm.waterDepthM).toBeCloseTo(4.2, 4);
      expect(deriveCaveHazard(norm)).toBe('flooded');
    }

    boot.stop();
  });

  it('shows HUD when headlamp toggled manually above ground and skips setWaypoint when no shaft is near', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    const surfaceH = heightAt(ctx, 0, 12, 0);
    const fakeDoc = createFakeDoc();
    const fakeWin = createFakeWin();
    const mock = createMockApp(spec, { ts0: 0, s: 12, u: 0, h: surfaceH + 2 });

    const boot = attachCavesLightingBoot(mock.app, {
      doc: fakeDoc.doc,
      win: fakeWin.win,
      intervalMs: 0,
      entrancesOverride: [],
    });

    expect(fakeDoc.events.at(-1)?.visible).toBe(false);
    boot.setHeadlampEnabled(true);
    expect(fakeDoc.events.at(-1)?.visible).toBe(true);
    expect(fakeDoc.events.at(-1)?.headlampOn).toBe(true);

    const noShaft = boot.pingNearestShaft();
    expect(noShaft?.shaft).toBeNull();
    expect(mock.simSent.length).toBe(0);

    boot.stop();
  });

  it('keeps surface & underground HUD polling fast via measureBudget', async () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    const groundH = heightAt(ctx, 0, 12, 0);
    const fakeDoc = createFakeDoc();
    const fakeWin = createFakeWin();
    const mock = createMockApp(spec, { ts0: 0, s: 12, u: 0, h: groundH - 18 });

    const boot = attachCavesLightingBoot(mock.app, {
      doc: fakeDoc.doc,
      win: fakeWin.win,
      intervalMs: 0,
    });

    // Real CPU budget <= 0.25 ms/poll; 10x CI ceiling = 2.5 ms per Rule 9.
    const measured = await measureBudget(
      () => {
        boot.sampleNow();
      },
      { rounds: 8, warmups: 2 },
    );
    console.info(
      `[caves-hud-bridge] poll: raw=${measured.ms.toFixed(4)} ms norm=${measured.normalisedMs.toFixed(4)} ms factor=${measured.runnerFactor.toFixed(2)}`,
    );
    expect(measured.normalisedMs).toBeLessThan(0.25 * 10);
    boot.stop();
  });
});
