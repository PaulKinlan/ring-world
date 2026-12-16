import { absS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { createRingRepairsController, type RingRepairStorage } from './model.ts';
import {
  computeWaterHouseProximity,
  createWaterHouseEncounter,
  isSharedWorldPathname,
  isWaterHouseEligibleEnv,
  isWaterHousePreviewClock,
  loadWaterHouseState,
  matchWaterHouseSite,
  saveWaterHouseState,
  WATER_HOUSE_DOOR_OFFSET_S,
  WATER_HOUSE_FAULT_ID,
  WATER_HOUSE_PRIMARY_RING_KEYS,
  WATER_HOUSE_REPLAY_PATH,
} from './water-house.ts';
import { createWaterHouseAudioBridge } from './water-house-audio.ts';

function sillWeirSpec(condition: 'failing' | 'pristine' = 'failing'): RingSpec {
  const { spec } = ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  );
  return { ...spec, condition };
}

function memoryStorage(throwOnRead = false, throwOnWrite = false): RingRepairStorage {
  const map = new Map<string, string>();
  return {
    getItem(key) {
      if (throwOnRead) throw new Error('storage read denied');
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      if (throwOnWrite) throw new Error('storage write denied');
      map.set(key, value);
    },
    removeItem(key) {
      if (throwOnWrite) throw new Error('storage write denied');
      map.delete(key);
    },
  };
}

function posOffsetFromSite(sitePos: RingPos, circ: number, ds: number, du: number): RingPos {
  const nextAbsS = floorMod(absS(sitePos) + ds, circ);
  return fromAbsS(nextAbsS, circ, sitePos.u + du, sitePos.h);
}

describe('water-house encounter logic (#6499)', () => {
  it('enforces eligibility flags, primary Sill Weir site, and /w/ shared-world block', () => {
    expect(isSharedWorldPathname('/w/amber-hollow')).toBe(true);
    expect(isSharedWorldPathname('/w')).toBe(true);
    expect(isSharedWorldPathname('/r/sill-weir')).toBe(false);
    expect(isSharedWorldPathname('/')).toBe(false);

    expect(
      isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs'],
        pathname: '/r/sill-weir',
      }),
    ).toBe(true);
    expect(isWaterHouseEligibleEnv({ flags: ['ring-repairs'], pathname: '/r/sill-weir' })).toBe(
      false,
    );
    expect(isWaterHouseEligibleEnv({ flags: ['hero-landmarks'], pathname: '/r/sill-weir' })).toBe(
      false,
    );
    expect(
      isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs'],
        pathname: '/w/sill-weir',
      }),
    ).toBe(false);
    expect(
      isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs'],
        shared: true,
        pathname: '/r/sill-weir',
      }),
    ).toBe(false);
    expect(
      isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs', 'shared-worlds'],
        pathname: '/r/sill-weir',
      }),
    ).toBe(false);

    const spec = sillWeirSpec('failing');
    const ctrl = createRingRepairsController(spec, {
      storage: null,
      contextFor: ringContext,
    });
    expect(WATER_HOUSE_PRIMARY_RING_KEYS).toContain(ctrl.key);

    const matched = matchWaterHouseSite(ctrl, {
      flags: ['hero-landmarks', 'ring-repairs'],
      pathname: '/r/sill-weir/fon-bol',
    });
    expect(matched).not.toBeNull();
    expect(matched?.faultId).toBe(WATER_HOUSE_FAULT_ID);

    expect(
      matchWaterHouseSite(ctrl, {
        flags: ['hero-landmarks', 'ring-repairs'],
        pathname: '/w/sill-weir',
      }),
    ).toBeNull();
    expect(matchWaterHouseSite(ctrl, { flags: ['ring-repairs'], pathname: '/' })).toBeNull();
    ctrl.destroy();

    const pristineCtrl = createRingRepairsController(sillWeirSpec('pristine'), {
      storage: null,
      contextFor: ringContext,
    });
    expect(
      matchWaterHouseSite(pristineCtrl, {
        flags: ['hero-landmarks', 'ring-repairs'],
        pathname: '/r/sill-weir',
      }),
    ).toBeNull();
    pristineCtrl.destroy();
  });

  it('guards live preview clock without blocking free-clock ?t=0.35 arrival route', () => {
    // Free-clock arrival route (/r/...?t=0.35) has ringRealTime = false -> allowed.
    expect(
      isWaterHousePreviewClock({
        ringRealTime: false,
        addressTimeT: 0.35,
        viewPreviewing: undefined,
      }),
    ).toBe(false);

    // Real-time ring previewing or explicit viewPreviewing = true -> blocked.
    expect(
      isWaterHousePreviewClock({
        ringRealTime: true,
        addressTimeT: 0.35,
        viewPreviewing: true,
      }),
    ).toBe(true);
    expect(
      isWaterHousePreviewClock({
        ringRealTime: true,
        addressTimeT: 0.35,
        viewPreviewing: undefined,
      }),
    ).toBe(true);
    expect(
      isWaterHousePreviewClock({
        ringRealTime: false,
        addressTimeT: undefined,
        viewPreviewing: true,
      }),
    ).toBe(true);
  });

  it('walks approach -> doorway threshold -> scan -> early leave -> return -> repair -> revisit', () => {
    const storage = memoryStorage();
    const spec = sillWeirSpec('failing');
    const ctrl = createRingRepairsController(spec, {
      storage,
      contextFor: ringContext,
    });
    const site = matchWaterHouseSite(ctrl, {
      flags: ['hero-landmarks', 'ring-repairs'],
      pathname: '/r/sill-weir/fon-bol',
    });
    expect(site).not.toBeNull();
    if (!site) return;

    const encounter = createWaterHouseEncounter(site, false, storage);
    const circ = site.circumferenceM;

    // 1. Far (>1600 m) stays hidden.
    const veryFar = posOffsetFromSite(site.sitePos, circ, 2_200, 0);
    expect(encounter.snapshot(ctrl.snapshot(veryFar, 0), veryFar, Math.PI, false).visible).toBe(
      false,
    );

    // 2. Ridge start (900 m) -> distant discoverable cue pointing toward water house.
    const ridgePos = posOffsetFromSite(site.sitePos, circ, 900, 0);
    const ridgeSnap = encounter.snapshot(ctrl.snapshot(ridgePos, 0), ridgePos, Math.PI, false);
    expect(ridgeSnap.visible).toBe(true);
    expect(ridgeSnap.phase).toBe('distant');
    expect(ridgeSnap.inSiteRadius).toBe(false);
    expect(ridgeSnap.heading).toContain('Sky Segment #9 (Solo)');
    expect(ridgeSnap.heading).toContain('Water House');

    // 3. Inside stone walls reports insideWalls, disables repair work, and avoids doorway threshold.
    const wallInterior = posOffsetFromSite(site.sitePos, circ, 0, 0);
    const wallProx = computeWaterHouseProximity(wallInterior, Math.PI, site);
    expect(wallProx.insideWalls).toBe(true);
    expect(wallProx.atDoorThreshold).toBe(false);
    const wallSnap = encounter.snapshot(
      ctrl.snapshot(wallInterior, 0),
      wallInterior,
      Math.PI,
      false,
    );
    expect(wallSnap.canWork).toBe(false);
    expect(wallSnap.workActionLabel).toBe('Step outside doorway');
    expect(encounter.noteInsideWallsBlocked()).toContain('doorway threshold');

    // 4. Exterior +s doorway threshold is reachable, dry-apron clear, and inside siteRadiusM.
    const doorApron = posOffsetFromSite(site.sitePos, circ, WATER_HOUSE_DOOR_OFFSET_S + 2, 0);
    const doorProx = computeWaterHouseProximity(doorApron, Math.PI, site);
    expect(doorProx.insideWalls).toBe(false);
    expect(doorProx.inSiteRadius).toBe(true);
    expect(doorProx.atDoorThreshold).toBe(true);

    // 5. Scan explains blocked west inlet shutter + circuit connection.
    const scanSnap = encounter.scan(ctrl.snapshot(doorApron, 0), doorApron, Math.PI, false);
    expect(scanSnap.scanned).toBe(true);
    expect(scanSnap.scanSummary).toContain('inlet shutter');
    expect(scanSnap.scanSummary).toContain(
      'Isolate bus -> Replace emitter -> Rebalance rail -> Restore power',
    );
    expect(scanSnap.phase).toBe('threshold');
    expect(scanSnap.canWork).toBe(true);

    // 6. Do 1 step, leave early -> paused-away preserves progress.
    const step1 = ctrl.performWorkStep(site.faultId, doorApron, 0);
    expect(step1.ok).toBe(true);
    expect(step1.completed).toBe(false);

    const awayPos = posOffsetFromSite(site.sitePos, circ, 180, 0);
    const pausedSnap = encounter.snapshot(ctrl.snapshot(awayPos, 20), awayPos, Math.PI, false);
    expect(pausedSnap.phase).toBe('paused-away');
    expect(pausedSnap.stepsDone).toBe(1);
    expect(pausedSnap.canWork).toBe(false);

    // Returning cleanly resumes threshold state at 1/4 steps.
    const returnSnap = encounter.snapshot(ctrl.snapshot(doorApron, 20), doorApron, Math.PI, false);
    expect(returnSnap.phase).toBe('threshold');
    expect(returnSnap.stepsDone).toBe(1);
    expect(returnSnap.canWork).toBe(true);

    // Preview clock blocks work while active.
    const previewSnap = encounter.snapshot(ctrl.snapshot(doorApron, 20), doorApron, Math.PI, true);
    expect(previewSnap.canWork).toBe(false);
    expect(previewSnap.workActionLabel).toBe('Exit preview to repair');

    // Complete remaining steps at the doorway threshold.
    let t = 20;
    let guard = 0;
    while (
      !ctrl.snapshot().rows.find((r) => r.fault.id === site.faultId)?.completed &&
      guard < 20
    ) {
      const out = ctrl.performWorkStep(site.faultId, doorApron, t);
      expect(out.ok).toBe(true);
      t += 20;
      guard++;
    }

    // Completion fires single quiet audio cue, exposes optional Look at arch and replay link.
    const c1 = encounter.handleCompletion();
    const c2 = encounter.handleCompletion();
    expect(c1.fireAudioCue).toBe(true);
    expect(c2.fireAudioCue).toBe(false);

    const doneSnap = encounter.snapshot(ctrl.snapshot(doorApron, t), doorApron, Math.PI, false);
    expect(doneSnap.completed).toBe(true);
    expect(doneSnap.phase).toBe('repaired');
    expect(doneSnap.showLookArch).toBe(true);
    expect(doneSnap.replayUrl).toBe(WATER_HOUSE_REPLAY_PATH);

    // Walking away and returning from the path transitions to 'revisiting' identifying running state.
    encounter.snapshot(ctrl.snapshot(awayPos, t + 1), awayPos, Math.PI, false);
    const revisitSnap = encounter.snapshot(
      ctrl.snapshot(doorApron, t + 2),
      doorApron,
      Math.PI,
      false,
    );
    expect(revisitSnap.phase).toBe('revisiting');
    expect(revisitSnap.heading).toContain('Running');
    expect(revisitSnap.scanSummary).toContain('spring water runs through the collecting race');

    // Reloading from persisted storage pre-marks audioCued so completion cue does NOT replay.
    ctrl.destroy();
    const reloadedCtrl = createRingRepairsController(spec, {
      storage,
      contextFor: ringContext,
    });
    const reloadedEncounter = createWaterHouseEncounter(site, true, storage);
    expect(reloadedEncounter.restoredCompleted).toBe(true);
    expect(reloadedEncounter.handleCompletion().fireAudioCue).toBe(false);
    const reloadSnap = reloadedEncounter.snapshot(
      reloadedCtrl.snapshot(ridgePos, 0),
      ridgePos,
      Math.PI,
      false,
    );
    expect(reloadSnap.phase).toBe('revisiting');
    reloadedCtrl.destroy();
  });

  it('tolerates throwing/denied storage and ignores prototype-polluted payloads', () => {
    const denying = memoryStorage(true, true);
    expect(loadWaterHouseState(denying, WATER_HOUSE_PRIMARY_RING_KEYS[0] ?? '')).toEqual({
      scanned: false,
      audioCued: false,
    });
    expect(() =>
      saveWaterHouseState(denying, WATER_HOUSE_PRIMARY_RING_KEYS[0] ?? '', {
        scanned: true,
        audioCued: false,
      }),
    ).not.toThrow();

    const pollutedStorage: RingRepairStorage = {
      getItem: () => '{"__proto__":{"polluted":true},"scanned":true}',
      setItem: () => {
        throw new Error('quota exceeded');
      },
      removeItem: () => {
        throw new Error('quota exceeded');
      },
    };
    const loaded = loadWaterHouseState(pollutedStorage, 'k1');
    expect(loaded).toEqual({ scanned: true, audioCued: false });
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('emits caption cues once and tears down listeners cleanly via createWaterHouseAudioBridge', () => {
    const dispatched: Array<{ type: string; detail?: unknown }> = [];
    const listeners = new Map<string, Set<EventListener>>();
    const fakeDoc = {
      hidden: false,
      defaultView: null,
      addEventListener(type: string, fn: EventListener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        dispatched.push({ type: ev.type, detail: (ev as CustomEvent).detail });
        return true;
      },
    } as unknown as Document;

    const bridge = createWaterHouseAudioBridge(fakeDoc);
    bridge.playCompletionCue();
    expect(dispatched.some((e) => e.type === 'arcward:audio-sting-caption')).toBe(true);
    expect(dispatched.some((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)).toBe(true);

    bridge.dispose();
    const prevLen = dispatched.length;
    bridge.playCompletionCue();
    expect(dispatched).toHaveLength(prevLen);
    for (const set of listeners.values()) {
      expect(set.size).toBe(0);
    }
  });
});
