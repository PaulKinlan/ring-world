// Unit & lifecycle tests for `?flags=fast-travel` Scenic Waypoint Warp & Express Transit (#331, #2219).
import { absS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag, { FAST_TRAVEL_FLAG } from '../flags/fast-travel.ts';
import { attachFastTravel } from './boot.ts';
import {
  addFastTravelBookmark,
  buildBookmarkShareUrl,
  computeSwoopPose,
  FAST_TRAVEL_STORAGE_KEY,
  isWindowStripAt,
  loadFastTravelBookmarks,
  removeFastTravelBookmark,
  saveFastTravelBookmarks,
  scanScenicDestinations,
  shouldToggleFastTravelKey,
  snapToSafeLandStripS,
} from './model.ts';

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    gen: 'test',
    name: 'amber-hollow',
    seed: 42n,
    ringClass: 'bishop',
    radiusM: 1_000_000,
    widthM: 64_000,
    circumferenceM: 262_144,
    gravityG: 1,
    spinMps: 3_131,
    rotationS: 2_007,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 2_007, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 50_000,
    ...overrides,
  };
}

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(k: string) {
      return data.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      data.set(k, v);
    },
  };
}

describe('fast-travel model: scenic scanner, O’Neill window safety, swoop-warp & bookmarks (#331, #2219)', () => {
  it('enforces collision-free Alt+Shift+2 hotkey guard (rejects bare Digit2, Shift+2 & repeat)', () => {
    expect(
      shouldToggleFastTravelKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
      }),
    ).toBe(true);
    expect(
      shouldToggleFastTravelKey({
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
      }),
    ).toBe(false);
    expect(
      shouldToggleFastTravelKey({
        altKey: false,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
      }),
    ).toBe(false);
    expect(
      shouldToggleFastTravelKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
        repeat: true,
      }),
    ).toBe(false);
  });

  it('discovers Coastline, High Alpine Peak, Deep Valley & Spinward +25 km Hop on open rings', () => {
    const spec = makeSpec();
    // Deterministic synthetic relief with shoreline near s = +1500, peak at u = +4000, valley at u = -3000
    const sampler = (ts0: number, s: number, u: number): number => {
      const sAbs = ts0 * 64 + s;
      if (sAbs > 1600 && sAbs < 3200 && Math.abs(u) < 2500) return -18;
      if (sAbs >= 1200 && sAbs <= 1600 && Math.abs(u) < 2500) return 8;
      return 120 + 0.09 * u + 40 * Math.sin(sAbs / 1200);
    };

    const list = scanScenicDestinations(spec, { ts0: 0, s: 0, u: 0, h: 120 }, sampler);
    const kinds = list.map((d) => d.kind);
    expect(kinds).toContain('coastline');
    expect(kinds).toContain('peak');
    expect(kinds).toContain('valley');
    expect(kinds).toContain('spinward-hop');
    expect(kinds).not.toContain('axial-core');
    expect(kinds).not.toContain('opposite-strip');

    const peak = list.find((d) => d.kind === 'peak');
    const valley = list.find((d) => d.kind === 'valley');
    expect(peak && valley && peak.groundH > valley.groundH).toBe(true);
  });

  it('adds Zero-G Axial Core & Opposite Land Strip on O’Neill Banded cylinders and NEVER lands on window glass', () => {
    const banded = makeSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
    });
    const sampler = (_ts0: number, _s: number, u: number): number => 45 + Math.abs(u) * 0.01;
    // Start centered in Land Strip 0 (sNorm = 1/12)
    const originS = banded.circumferenceM / 12;
    const origin = {
      ts0: Math.floor(originS / 64),
      s: originS % 64,
      u: 0,
      h: 47,
    };

    const list = scanScenicDestinations(banded, origin, sampler);
    const axial = list.find((d) => d.kind === 'axial-core');
    const opp = list.find((d) => d.kind === 'opposite-strip');
    expect(axial).toBeDefined();
    expect(axial?.mode).toBe('fly');
    expect(axial?.pos.h).toBeCloseTo(3_200 * 0.88, -1);
    expect(opp).toBeDefined();

    // Every single destination (including spinward-hop and opposite-strip) must avoid Option B window strips!
    for (const dest of list) {
      const sAbs = absS(dest.pos);
      expect(isWindowStripAt(banded, sAbs)).toBe(false);
    }

    // Snapping from deep inside Window Strip 0 (sNorm = 0.25 -> phase 0.75) moves strictly onto land
    const winS = banded.circumferenceM * 0.25;
    expect(isWindowStripAt(banded, winS)).toBe(true);
    const snapped = snapToSafeLandStripS(banded, winS);
    expect(isWindowStripAt(banded, snapped)).toBe(false);
  });

  it('computes wrap-safe swoop arc clearing terrain & cylinder axis, and instant-snaps under reducedMotion', () => {
    const spec = makeSpec({
      ends: 'caps',
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
    });
    const from = {
      pos: { ts0: 319, s: 54, u: 0, h: 40 }, // 10 m before s = C wrap
      look: [0, 0] as const,
      mode: 'walk' as const,
    };
    const to = {
      pos: { ts0: 1, s: 10, u: 200, h: 60 }, // 74 m past s = 0 wrap -> total ds = +84 m!
      look: [0.5, -0.1] as const,
      mode: 'walk' as const,
    };

    // Mid-swoop arcs cleanly above high terrain obstacle (ground = 400 m) without piercing axis
    const mid = computeSwoopPose(from, to, 0.5, spec, 400, false);
    expect(mid.mode).toBe('fly');
    expect(mid.pos.h).toBeGreaterThanOrEqual(414);
    expect(mid.pos.h).toBeLessThanOrEqual(3_200 * 0.92);

    // Reduced-motion snaps immediately to destination mode & pose even at t = 0.2
    const snap = computeSwoopPose(from, to, 0.2, spec, 400, true);
    expect(snap.mode).toBe('walk');
    expect(snap.pos.h).toBe(60);
    expect(snap.pos.u).toBe(200);
  });

  it('persists, deletes & validates per-ring bookmarks and builds safe shareable links', () => {
    const storage = makeMemoryStorage();
    const ringKey = 'amber-hollow:42:rim:ring-v1';
    const initial = addFastTravelBookmark(
      [],
      ringKey,
      '  Fjord\nOverlook  ',
      { pos: { ts0: 10, s: 12, u: -400, h: 180 }, look: [1.1, -0.1], mode: 'walk' },
      262_144,
      1_000,
    );
    expect(initial).toHaveLength(1);
    expect(initial[0]?.name).toBe('Fjord Overlook');
    expect(saveFastTravelBookmarks(storage, ringKey, initial)).toBe(true);

    const loaded = loadFastTravelBookmarks(storage, ringKey);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.name).toBe('Fjord Overlook');

    const url = buildBookmarkShareUrl(
      '/w/amber-hollow',
      'amber-hollow',
      loaded[0] as (typeof loaded)[number],
      262_144,
    );
    expect(url).toBe('/w/amber-hollow?s=652&u=-400&h=180&mode=walk');

    const afterDelete = removeFastTravelBookmark(loaded, loaded[0]?.id ?? '');
    expect(afterDelete).toHaveLength(0);

    // Corrupt storage degrades gracefully to empty list
    storage.setItem(FAST_TRAVEL_STORAGE_KEY, '{broken');
    expect(loadFastTravelBookmarks(storage, ringKey)).toEqual([]);
  });

  it('registers cold-boot-diet-safe lazy flag and executes swoop-warp & clean stop()', async () => {
    expect(flag.name).toBe(FAST_TRAVEL_FLAG);
    expect(flag.configure).toBeUndefined();

    const spec = makeSpec();
    const simSent: unknown[] = [];
    const ringListeners = new Set<() => void>();
    const storage = makeMemoryStorage();
    let clockMs = 100;
    const rafQueue: FrameRequestCallback[] = [];
    const mockWin = {
      location: { pathname: '/r/amber-hollow' },
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Window;

    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: () => () => {},
      },
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 50 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: (fn: () => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachFastTravel(app, {
      doc: undefined,
      win: mockWin,
      storage,
      nowMs: () => clockMs,
      reducedMotion: false,
      swoopDurationMs: 1_000,
      sampleHeightM: () => 25,
    });

    const found = await ctrl.refreshDestinations();
    expect(found.length).toBeGreaterThanOrEqual(2);

    const saved = ctrl.saveCurrentBookmark('Camp Alpha');
    expect(saved?.name).toBe('Camp Alpha');
    expect(ctrl.bookmarks).toHaveLength(1);

    // Start swoop-warp and step through midpoint + completion
    ctrl.warpTo({ pos: { ts0: 40, s: 0, u: 500, h: 80 }, look: [0.4, 0], mode: 'walk' }, 'Camp');
    expect(ctrl.swooping).toBe(true);
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });

    clockMs = 600;
    rafQueue.shift()?.(clockMs);
    expect(ctrl.swooping).toBe(true);

    clockMs = 1_200;
    rafQueue.shift()?.(clockMs);
    expect(ctrl.swooping).toBe(false);
    expect(simSent[simSent.length - 2]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'setMode',
      mode: 'walk',
    });

    ctrl.stop();
    ctrl.stop();
    expect(ringListeners.size).toBe(0);
  });
});
