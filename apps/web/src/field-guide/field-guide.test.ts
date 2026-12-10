// Deterministic unit tests for `?flags=field-guide` (contextual phenomena, O'Neill g(h) &
// Option B strips, auto-discovery persistence, cross-tab sync, and Alt+Shift+3 hotkey guards).
import type { RingPos, RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flag, { FIELD_GUIDE_FLAG } from '../flags/field-guide.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { timeForT } from '../world.ts';
import { attachFieldGuide, FIELD_GUIDE_CSS } from './boot.ts';
import {
  buildFieldGuideNoteText,
  evaluateFieldGuideContext,
  FIELD_GUIDE_BIOME_PROFILES,
  FIELD_GUIDE_ENTRIES,
  FIELD_GUIDE_MILESTONES,
  FIELD_GUIDE_STORAGE_KEY,
  FIELD_GUIDE_WEATHER_EVENT,
  filterFieldGuideBiomeProfiles,
  loadDiscoveredMilestones,
  resolveFieldGuideStrip,
  resolveGeneratorEcologyProfile,
  resolveHabitatGeometryClass,
  type StorageLike,
  shouldCloseFieldGuideOnEscape,
  shouldToggleFieldGuide,
} from './entries.ts';

function makeMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('field-guide (?flags=field-guide)', () => {
  it('stays opt-in off bare `/` defaults and registers cleanly in flag discovery', () => {
    expect(FIELD_GUIDE_FLAG).toBe('field-guide');
    expect(flag.name).toBe('field-guide');
    expect(flag.configure).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(FIELD_GUIDE_FLAG);
    expect(allFlags().some((f) => f.name === FIELD_GUIDE_FLAG)).toBe(true);
    expect(FIELD_GUIDE_ENTRIES.length).toBe(8);
    expect(FIELD_GUIDE_MILESTONES.length).toBe(7);
  });

  it("evaluates contextual Ringworld, O'Neill Option B g(h)/strips, dusk archlight, and storm triggers", () => {
    const open = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const coast = evaluateFieldGuideContext({
      spec: open,
      pos: { ts0: 0, s: 10, u: 0, h: 8 },
      groundH: 2,
      daylight: 0.9,
      stormSeverity: 'calm',
    });
    expect(coast.activeEntryIds).toContain('coastal-shelf');
    expect(coast.activeEntryIds).toContain('ringworld-horizon');
    expect(coast.triggeredMilestones).toContain('coastline');

    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const cyl = evaluateFieldGuideContext({
      spec: banded,
      pos: { ts0: 0, s: 4_500, u: 0, h: banded.radiusM * 0.7 },
      groundH: 0,
      daylight: 0.15,
      stormSeverity: 'warning',
    });
    expect(cyl.isCylinder).toBe(true);
    expect(cyl.effectiveGravityG).toBeCloseTo(0.3, 2);
    expect(cyl.stripLabel).toBe('Window Strip 1/3');
    expect(cyl.activeEntryIds).toContain('oneill-gravity');
    expect(cyl.activeEntryIds).toContain('oneill-mirrors');
    expect(cyl.activeEntryIds).toContain('archlight-eclipse');
    expect(cyl.activeEntryIds).toContain('living-storm');
    expect(cyl.triggeredMilestones).toEqual(
      expect.arrayContaining([
        'highland-overlook',
        'high-cruise',
        'oneill-visit',
        'axial-low-g',
        'dusk-archlight',
        'living-storm',
      ]),
    );
  });

  it('auto-discovers milestones across habitats, persists to storage, supports reset & ring swaps', () => {
    const storage = makeMemoryStorage();
    let currentSpec: RingSpec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    let pos: RingPos = { ts0: 0, s: 10, u: 0, h: 6 };
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as [number, number] }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachFieldGuide(app, {
      doc: null,
      win: null,
      storage,
      sampleMs: 0,
      readGroundH: () => 0,
      readDaylight: () => 0.85,
      mountHud: false,
    });

    expect(ctrl.getDiscovered()).toEqual(['coastline']);
    expect(loadDiscoveredMilestones(storage)).toEqual(['coastline']);

    // Swap to O'Neill Cylinder at 70% radius -> unlocks oneill-visit, axial-low-g, highland-overlook, high-cruise
    currentSpec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    pos = { ts0: 0, s: 100, u: 0, h: currentSpec.radiusM * 0.7 };
    for (const fn of ringListeners) fn({ spec: currentSpec } as unknown as AppRingUpdate);
    expect(ctrl.getDiscovered()).toContain('oneill-visit');
    expect(ctrl.getDiscovered()).toContain('axial-low-g');
    expect(storage.getItem(FIELD_GUIDE_STORAGE_KEY)).toContain('axial-low-g');

    // Reset clears checklist & storage
    ctrl.resetDiscoveries();
    expect(ctrl.getDiscovered()).toEqual([]);
    expect(loadDiscoveredMilestones(storage)).toEqual([]);

    ctrl.stop();
  });

  it('guards collision-free Alt+Shift+3 against bare Digit3, Shift+3, modifiers, IME, inputs, modals & Clean View', () => {
    expect(shouldToggleFieldGuide({ code: 'Digit3' })).toBe(false);
    expect(shouldToggleFieldGuide({ code: 'Digit3', shiftKey: true })).toBe(false);
    expect(shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true })).toBe(true);
    expect(
      shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true, isComposing: true }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({
        code: 'Digit3',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide(
        { code: 'Digit3', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null) },
      ),
    ).toBe(false);
  });

  it('triggers living-storm from window WeatherHudSnapshot payloads and dusk-archlight from default tAt daylight', () => {
    const storage = makeMemoryStorage();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const pos: RingPos = { ts0: 0, s: 120, u: 0, h: 12 };
    let currentTimeS = timeForT(spec, pos, 0.5); // local noon -> daylight ~ 1

    const winListeners = new Map<string, Set<EventListener>>();
    const mockWin = {
      addEventListener: (type: string, fn: EventListener) => {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        winListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: Event) => {
        for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
    } as unknown as Window;

    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as [number, number] }),
      readCurrentView: () => ({
        pos,
        look: [0, 0] as [number, number],
        timeS: currentTimeS,
      }),
    } as unknown as App;

    // Deliberately omit `readDaylight` to verify production default `tAt()` wiring.
    const ctrl = attachFieldGuide(app, {
      doc: null,
      win: mockWin,
      storage,
      sampleMs: 0,
      readGroundH: () => 2,
      mountHud: false,
    });

    expect(ctrl.getDiscovered()).not.toContain('dusk-archlight');
    expect(ctrl.getDiscovered()).not.toContain('living-storm');

    // Advance local time to midnight -> default daylight drops to ~0 and triggers dusk-archlight.
    currentTimeS = timeForT(spec, pos, 0);
    const midnightCtx = ctrl.sampleNow();
    expect(midnightCtx.activeEntryIds).toContain('archlight-eclipse');
    expect(ctrl.getDiscovered()).toContain('dusk-archlight');

    // Dispatch a real WeatherHudSnapshot (no `.severity` string) on `window`.
    mockWin.dispatchEvent(
      new CustomEvent(FIELD_GUIDE_WEATHER_EVENT, {
        detail: {
          ringKey: 'amber-hollow',
          precipKind: 'rain',
          precipRate: 0.72,
          windSpeedMps: 18.5,
          stormCellDistM: 3_200,
        },
      }),
    );
    expect(ctrl.getContext().activeEntryIds).toContain('living-storm');
    expect(ctrl.getDiscovered()).toContain('living-storm');

    // stop() detaches the window weather listener cleanly.
    ctrl.stop();
    expect(winListeners.get(FIELD_GUIDE_WEATHER_EVENT)?.size ?? 0).toBe(0);
  });

  it('resolves all 18 pluggable generator ecology profiles, search filter, field note builder, habitat geometry classes, even/odd Option B strips, and #5106/forced-colors CSS', async () => {
    const requiredIds = [
      'ring-v1',
      'oneill-habitat-v1',
      'oneill-banded-v1',
      'archipelago-v1',
      'canyon-rift-v1',
      'alpine-fjord-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
      'karst-towers-v1',
      'braided-delta-v1',
      'fist-of-god-v1',
      'mesa-buttes-v1',
      'basalt-columns-v1',
      'salt-flats-v1',
      'cloud-forest-v1',
    ];
    expect(FIELD_GUIDE_BIOME_PROFILES).toHaveLength(18);
    for (const id of requiredIds) {
      const profile = resolveGeneratorEcologyProfile(id);
      expect(profile.id).toBe(id);
      expect(profile.geology.length).toBeGreaterThan(10);
      expect(profile.floraAndPhenomena.length).toBeGreaterThan(10);
      expect(profile.elevationZones.length).toBeGreaterThan(10);
    }

    // Case-insensitive search across id, name, geology, flora & zones
    expect(filterFieldGuideBiomeProfiles(FIELD_GUIDE_BIOME_PROFILES, '')).toHaveLength(18);
    expect(
      filterFieldGuideBiomeProfiles(FIELD_GUIDE_BIOME_PROFILES, 'TEPUI').map((p) => p.id),
    ).toEqual(['cloud-forest-v1']);
    expect(
      filterFieldGuideBiomeProfiles(FIELD_GUIDE_BIOME_PROFILES, 'halite').map((p) => p.id),
    ).toEqual(['salt-flats-v1']);
    expect(
      filterFieldGuideBiomeProfiles(FIELD_GUIDE_BIOME_PROFILES, 'fist-of-god-v1').map((p) => p.id),
    ).toEqual(['fist-of-god-v1']);
    expect(filterFieldGuideBiomeProfiles(FIELD_GUIDE_BIOME_PROFILES, 'zzz-none')).toHaveLength(0);

    // Graceful fallback for unknown future generators
    const custom = resolveGeneratorEcologyProfile('basalt-arch-v2');
    expect(custom.id).toBe('basalt-arch-v2');
    expect(custom.name).toBe('Basalt Arch');
    expect(custom.geology).toContain('basalt-arch-v2');

    // Habitat geometry classes: Ringworld / Island Three / Rama
    const open = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const island3 = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const rama = ringSpecFromName('rama', cylinderPresets.rama).spec;
    expect(resolveHabitatGeometryClass(open)).toBe('Ringworld');
    expect(resolveHabitatGeometryClass(island3)).toBe('Island Three');
    expect(resolveHabitatGeometryClass(rama)).toBe('Rama');

    // Option B strip sensor normalizes both even bands=6 and odd bands=3 -> 6 alternating 3L+3W strips
    const oddSpec = { ...island3, bands: 3 };
    expect(resolveFieldGuideStrip(island3, { ts0: 0, s: 1_000, u: 0, h: 10 })).toEqual({
      kind: 'land',
      index: 1,
      total: 3,
      label: 'Land Strip 1/3',
      isOptionB: true,
    });
    expect(resolveFieldGuideStrip(island3, { ts0: 0, s: 4_500, u: 0, h: 10 })).toEqual({
      kind: 'window',
      index: 1,
      total: 3,
      label: 'Window Strip 1/3',
      isOptionB: true,
    });
    expect(resolveFieldGuideStrip(oddSpec, { ts0: 0, s: 4_500, u: 0, h: 10 })).toEqual({
      kind: 'window',
      index: 1,
      total: 3,
      label: 'Window Strip 1/3',
      isOptionB: true,
    });
    expect(resolveFieldGuideStrip(open, { ts0: 0, s: 4_500, u: 0, h: 10 }).isOptionB).toBe(false);

    // Context exposes generatorId, biomeProfile, habitatClass, and stripInfo cleanly
    const ctx = evaluateFieldGuideContext({
      spec: { ...open, generator: 'salt-flats-v1' } as RingSpec,
      pos: { ts0: 0, s: 50, u: 0, h: 45 },
    });
    expect(ctx.generatorId).toBe('salt-flats-v1');
    expect(ctx.biomeProfile.name).toBe('Mirror Salt Flats');
    expect(ctx.habitatClass).toBe('Ringworld');

    // Field Note builder exports ecology summary, Option B strip readout & discovery count
    const cylCtx = evaluateFieldGuideContext({
      spec: island3,
      pos: { ts0: 0, s: 1_000, u: 0, h: 10 },
    });
    const note = buildFieldGuideNoteText(cylCtx, ['oneill-visit']);
    expect(note).toContain('# Arcward Field Note — island-three-banded');
    expect(note).toContain('Habitat: Island Three');
    expect(note).toContain("O'Neill Banded · Option B (oneill-banded-v1)");
    expect(note).toContain('Strip Sensor: Land Strip 1/3');
    expect(note).toContain('Discoveries: 1/7 milestones');

    // Controller copyFieldNote uses copyText seam cleanly
    let copied = '';
    const app = {
      spec: island3,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 1_000, u: 0, h: 10 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;
    const ctrl = attachFieldGuide(app, {
      doc: null,
      win: null,
      storage: makeMemoryStorage(),
      sampleMs: 0,
      mountHud: false,
      copyText: async (text: string) => {
        copied = text;
      },
    });
    expect(await ctrl.copyFieldNote()).toBe(true);
    expect(copied).toContain('Strip Sensor: Land Strip 1/3');
    expect(ctrl.getFieldNoteText()).toBe(copied);
    ctrl.stop();

    // Exact anchor placement preserved byte-for-byte + #5106 + forced-colors compliance
    expect(FIELD_GUIDE_CSS).toContain('top: 12px;');
    expect(FIELD_GUIDE_CSS).toContain('left: 388px;');
    expect(FIELD_GUIDE_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(FIELD_GUIDE_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(FIELD_GUIDE_CSS).toContain('@media (forced-colors: active)');
  });

  it('guards Escape, Alt+Shift+3 (IME 229, ARIA searchbox, modifiers, Clean View, foreign modals) & ships full forced-colors + <=1280px COMPASS docking (#2744, #2946, #3124)', () => {
    const cleanDoc = {
      activeElement: null,
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const normalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
      querySelectorAll: () => [],
    };

    // IME keyCode === 229 & ARIA searchbox block both Alt+Shift+3 and Escape.
    expect(
      shouldToggleFieldGuide(
        { code: 'Digit3', altKey: true, shiftKey: true, keyCode: 229 },
        normalDoc,
      ),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide(
        {
          code: 'Digit3',
          altKey: true,
          shiftKey: true,
          target: {
            getAttribute: (k: string) => (k === 'role' ? 'searchbox' : null),
          } as unknown as EventTarget,
        },
        normalDoc,
      ),
    ).toBe(false);

    expect(shouldCloseFieldGuideOnEscape({ code: 'Escape' }, normalDoc, null)).toBe(true);
    expect(shouldCloseFieldGuideOnEscape({ code: 'Escape', keyCode: 229 }, normalDoc, null)).toBe(
      false,
    );
    expect(shouldCloseFieldGuideOnEscape({ code: 'Escape', ctrlKey: true }, normalDoc, null)).toBe(
      false,
    );
    expect(shouldCloseFieldGuideOnEscape({ code: 'Escape' }, cleanDoc, null)).toBe(false);
    expect(
      shouldCloseFieldGuideOnEscape(
        { code: 'Escape', target: { tagName: 'INPUT', type: 'search' } as unknown as EventTarget },
        normalDoc,
        null,
      ),
    ).toBe(false);

    // Own dialog with aria-modal="true" does NOT block Escape; foreign modal DOES block Escape.
    const ownDialog = { tagName: 'DIALOG' };
    const foreignModal = { tagName: 'DIV' };
    const ownOnlyDoc = {
      ...normalDoc,
      querySelectorAll: (sel: string) => (sel.includes('aria-modal') ? [ownDialog] : [ownDialog]),
    };
    const foreignDoc = {
      ...normalDoc,
      querySelectorAll: (sel: string) =>
        sel.includes('aria-modal') ? [ownDialog, foreignModal] : [ownDialog],
    };
    expect(shouldCloseFieldGuideOnEscape({ code: 'Escape' }, ownOnlyDoc, ownDialog)).toBe(true);
    expect(shouldCloseFieldGuideOnEscape({ code: 'Escape' }, foreignDoc, ownDialog)).toBe(false);

    // Forced-colors system colors & <= 1280px COMPASS non-overlap docking present.
    expect(FIELD_GUIDE_CSS).toContain('background: ButtonFace;');
    expect(FIELD_GUIDE_CSS).toContain('color: ButtonText;');
    expect(FIELD_GUIDE_CSS).toContain('.aw-fg-copy-btn:hover');
    expect(FIELD_GUIDE_CSS).toContain('.aw-fg-search::placeholder');
    expect(FIELD_GUIDE_CSS).toContain('outline: 2px solid Highlight;');
    expect(FIELD_GUIDE_CSS).toContain('@media (max-width: 1280px)');
  });
});
