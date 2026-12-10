// Deterministic unit tests for `?flags=field-guide` (contextual phenomena, O'Neill g(h) &
// Option B strips, auto-discovery persistence, cross-tab sync, and Alt+Shift+3 hotkey guards).
import type { RingPos, RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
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
  hasCuratedFieldGuideBiomeProfile,
  isFieldGuideCleanViewActive,
  loadDiscoveredMilestones,
  MAX_FIELD_GUIDE_LABEL_CHARS,
  MAX_FIELD_GUIDE_OPTION_B_PAIRS,
  MAX_FIELD_GUIDE_STORAGE_BYTES,
  normalizeDiscoveredMilestones,
  resolveFieldGuideStrip,
  resolveGeneratorEcologyProfile,
  resolveHabitatGeometryClass,
  type StorageLike,
  sanitizeFieldGuideLabel,
  shouldCloseFieldGuideOnEscape,
  shouldToggleFieldGuide,
  wrapFieldGuideAbsS,
} from './entries.ts';
import {
  applyFieldGuideDiscoveryUpdate,
  FIELD_GUIDE_ECOLOGY_EVENT,
  FIELD_GUIDE_FAUNA_EVENT,
  FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT,
  FIELD_GUIDE_LIVE_DISCOVERY_EVENTS,
  FIELD_GUIDE_SALVAGE_EVENT,
  FIELD_GUIDE_SHELTER_EVENT,
  FIELD_GUIDE_SYSTEM_SPACE_EVENT,
  FIELD_GUIDE_TRANSIT_EVENT,
  MAX_FIELD_GUIDE_LIVE_LABEL_CHARS,
  parseFieldGuideLiveDiscovery,
  sanitizeFieldGuideLiveLabel,
} from './live-discoveries.ts';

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

  it('resolves all 24 curated pluggable generator ecology profiles, search filter, field note builder, habitat geometry classes, even/odd Option B strips, and #5106/forced-colors CSS', async () => {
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
      'badlands-hoodoos-v1',
      'glacial-lagoons-v1',
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
    ];
    expect(FIELD_GUIDE_BIOME_PROFILES.length).toBeGreaterThanOrEqual(24);
    for (const id of requiredIds) {
      const profile = resolveGeneratorEcologyProfile(id);
      expect(profile.id).toBe(id);
      expect(profile.geology.length).toBeGreaterThan(10);
      expect(profile.floraAndPhenomena.length).toBeGreaterThan(10);
      expect(profile.elevationZones.length).toBeGreaterThan(10);
    }

    // Case-insensitive search across id, name, geology, flora & zones
    expect(filterFieldGuideBiomeProfiles(FIELD_GUIDE_BIOME_PROFILES, '')).toHaveLength(
      FIELD_GUIDE_BIOME_PROFILES.length,
    );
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

  it('v3: covers >=24 live generators, defaulted oneill-banded-v1 Option B 3L+3W, all 7 live M3-M6 discovery hooks, doc->win dedup, ring-swap reset & Clean View/forced-colors hygiene', () => {
    // >= 24 live built-in generators all resolve cleanly + synthetic unknown-slug fallback.
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(24);
    for (const g of liveGens) {
      const profile = resolveGeneratorEcologyProfile(g.id);
      expect(profile.id).toBe(g.id);
      expect(profile.name.length).toBeGreaterThan(2);
      expect(profile.geology.length).toBeGreaterThan(10);
    }
    expect(resolveGeneratorEcologyProfile('sea-stacks-v1').name).toBe('Sea-Stack Headland Coast');
    expect(resolveGeneratorEcologyProfile('limestone-cenotes-v1').name).toBe(
      'Limestone Cenotes & Sinkholes',
    );
    expect(resolveGeneratorEcologyProfile('mangrove-deltas-v1').name).toBe('Tidal Mangrove Deltas');
    expect(resolveGeneratorEcologyProfile('obsidian-steppes-v1').name).toBe(
      'Obsidian Basalt Steppes',
    );
    const future = resolveGeneratorEcologyProfile('unregistered-future-biome-v9');
    expect(future.name).toBe('Unregistered Future Biome');
    expect(future.geology).toContain('unregistered-future-biome-v9');

    // Option B normalization covers even bands=6, odd bands=3, AND omitted bands on oneill-banded-v1 -> 3L+3W.
    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const omittedBandsSpec: RingSpec = {
      ...banded,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    expect(resolveFieldGuideStrip(omittedBandsSpec, { ts0: 0, s: 4_500, u: 0, h: 10 })).toEqual({
      kind: 'window',
      index: 1,
      total: 3,
      label: 'Window Strip 1/3',
      isOptionB: true,
    });
    const omittedCtx = evaluateFieldGuideContext({
      spec: omittedBandsSpec,
      pos: { ts0: 0, s: 4_500, u: 0, h: 10 },
    });
    expect(omittedCtx.activeEntryIds).toContain('oneill-mirrors');
    expect(omittedCtx.liveNotes['oneill-mirrors']).toContain('3L+3W · 45° solar mirrors');

    // Pure live discovery parsers across all 7 M3/M4/M5/M6 schemas + all 5 #3410 flight regimes.
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_FAUNA_EVENT, {
        speciesId: 'sky-heron',
        callKind: 'chorus',
      }),
    ).toMatchObject({
      action: 'set',
      highlight: { kind: 'fauna', tier: 'M3', title: 'Wildlife Sighting · Sky Heron' },
    });
    // Live FaunaCallResult payload (`apps/web/src/fauna/calls.ts:52-62`)
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_FAUNA_EVENT, {
        kind: 'beckon',
        affectedCount: 4,
        direction: 'spinward',
        cooledDown: false,
      }),
    ).toMatchObject({
      action: 'set',
      highlight: {
        kind: 'fauna',
        tier: 'M3',
        title: 'Wildlife Call · Beckon',
        summary: '4 nearby wildlife responded (spinward).',
      },
    });
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_FAUNA_EVENT, {
        kind: 'beckon',
        affectedCount: 0,
        cooledDown: true,
      }),
    ).toBeNull();
    // Live EcologyHudSnapshot payload (`apps/web/src/ecology/boot.ts:55-82`)
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_ECOLOGY_EVENT, {
        seasonKind: 'orbital',
        seasonQuarter: 'autumn-drift',
        seasonPhaseDeg: 215,
        migrationIntensity: 0.65,
        migrationHeadingLabel: 'spinward',
      }),
    ).toMatchObject({
      action: 'set',
      highlight: {
        kind: 'ecology',
        tier: 'M3',
        summary: 'Active phase: Autumn Drift · Orbital cycle · Seasonal Migration Spinward.',
      },
    });
    // Phase-degree fallback when seasonQuarter is omitted
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_ECOLOGY_EVENT, {
        seasonKind: 'squares',
        seasonPhaseDeg: 310,
      }),
    ).toMatchObject({
      action: 'set',
      highlight: {
        kind: 'ecology',
        tier: 'M3',
        summary: 'Active phase: Winter Refuge · Squares cycle.',
      },
    });
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_TRANSIT_EVENT, {
        stationId: 'rim-north',
        stage: 'damaged',
      }),
    ).toBeNull();
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_TRANSIT_EVENT, {
        stationId: 'rim-north',
        stage: 'online',
      }),
    ).toMatchObject({
      action: 'set',
      highlight: { kind: 'transit', tier: 'M4', title: 'Transit Relay Online · Rim North' },
    });
    // Live BuildingEnclosureDetail payload (`apps/web/src/building/enclosure.ts:20-33`)
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_SHELTER_EVENT, {
        active: true,
        sheltered: true,
        enclosure: 0.9,
        hearthWarmth: 0.85,
        material: 'timber',
      }),
    ).toMatchObject({
      action: 'set',
      highlight: {
        kind: 'shelter',
        tier: 'M5',
        title: 'Pressurized Hearth Shelter',
        summary: 'Timber Thermal enclosure active (90% sealed · hearth warm).',
      },
    });
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_SHELTER_EVENT, {
        active: false,
        sheltered: false,
        enclosure: 0,
        hearthWarmth: 0,
      }),
    ).toEqual({ action: 'clear', kind: 'shelter' });
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_SALVAGE_EVENT, {
        stratum: 'basalt',
        excavatedVolumeM3: 3.4,
        soil: 0,
        basalt: 2,
        calcite: 0,
        builderAlloy: 1,
      }),
    ).toMatchObject({
      action: 'set',
      highlight: {
        kind: 'salvage',
        tier: 'M5',
        title: 'Strata Survey · Basalt',
        summary: 'Sampled 1 Builder Alloy, 2 Basalt.',
      },
    });
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT, { regime: 'surface-aero' }),
    ).toEqual({ action: 'clear', kind: 'flight' });
    for (const [regime, expectedTitle] of [
      ['stratosphere-blend', 'Stratosphere Aero/RCS Blend'],
      ['exosphere-rcs', 'Exosphere RCS Flight'],
      ['orbital-handoff', 'Orbital Handoff Envelope'],
      ['oneill-axial-lowg', "O'Neill Axial Low-G Corridor"],
    ] as const) {
      expect(
        parseFieldGuideLiveDiscovery(FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT, { regime }),
      ).toMatchObject({
        action: 'set',
        highlight: { kind: 'flight', tier: 'M6', title: expectedTitle },
      });
    }
    expect(
      parseFieldGuideLiveDiscovery(FIELD_GUIDE_SYSTEM_SPACE_EVENT, {
        active: true,
        landmark: 'builders-gate',
      }),
    ).toMatchObject({
      action: 'set',
      highlight: { kind: 'space', tier: 'M6', title: 'System Space · Builders Gate' },
    });
    expect(parseFieldGuideLiveDiscovery(FIELD_GUIDE_SYSTEM_SPACE_EVENT, { active: false })).toEqual(
      { action: 'clear', kind: 'space' },
    );

    const u1 = parseFieldGuideLiveDiscovery(FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT, {
      regime: 'orbital-handoff',
    });
    const u2 = parseFieldGuideLiveDiscovery(FIELD_GUIDE_FAUNA_EVENT, { speciesId: 'heron' });
    expect(u1 && u2).toBeTruthy();
    if (u1 && u2) {
      let list = applyFieldGuideDiscoveryUpdate([], u1);
      list = applyFieldGuideDiscoveryUpdate(list, u2);
      expect(list.map((x) => x.kind)).toEqual(['fauna', 'flight']);
    }

    // Live controller integration: passive doc -> win WeakSet dedup, field note export, ring-swap reset & stop() detach.
    const docListeners = new Map<string, Set<EventListener>>();
    const winListeners = new Map<string, Set<EventListener>>();
    let bodyClean = false;
    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' && bodyClean } },
      activeElement: null as unknown,
      addEventListener: (type: string, fn: EventListener) => {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent: () => true,
    } as unknown as Document;
    const stubWin = {
      addEventListener: (type: string, fn: EventListener) => {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;
    const dispatchBubbling = (type: string, detail: unknown) => {
      const ev = { type, detail } as unknown as Event;
      for (const fn of docListeners.get(type) ?? []) fn(ev);
      for (const fn of winListeners.get(type) ?? []) fn(ev);
    };

    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const app = {
      spec: omittedBandsSpec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 1_000, u: 0, h: 10 },
        look: [0, 0] as [number, number],
      }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachFieldGuide(app, {
      doc: stubDoc,
      win: stubWin,
      storage: makeMemoryStorage(),
      sampleMs: 0,
      mountHud: false,
    });

    dispatchBubbling(FIELD_GUIDE_FAUNA_EVENT, { speciesId: 'sky-heron', callKind: 'call' });
    dispatchBubbling(FIELD_GUIDE_TRANSIT_EVENT, { stationId: 'r1', stage: 'damaged' });
    dispatchBubbling(FIELD_GUIDE_TRANSIT_EVENT, { stationId: 'r1', stage: 'online' });
    dispatchBubbling(FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT, { regime: 'orbital-handoff' });
    expect(ctrl.getLiveDiscoveries().map((d) => d.kind)).toEqual(['fauna', 'transit', 'flight']);
    expect(ctrl.getFieldNoteText()).toContain('Live Field Observations:');
    expect(ctrl.getFieldNoteText()).toContain('[M6] Orbital Handoff Envelope');

    // Descending to surface-aero clears flight highlight cleanly.
    dispatchBubbling(FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT, { regime: 'surface-aero' });
    expect(ctrl.getLiveDiscoveries().map((d) => d.kind)).toEqual(['fauna', 'transit']);

    // Ring swap clears live discoveries cleanly.
    for (const fn of ringListeners) fn({ spec: omittedBandsSpec } as unknown as AppRingUpdate);
    expect(ctrl.getLiveDiscoveries()).toEqual([]);

    // Clean View `body.aw-clean` + forced-colors parity CSS checks.
    bodyClean = true;
    expect(isFieldGuideCleanViewActive(stubDoc)).toBe(true);
    expect(shouldCloseFieldGuideOnEscape({ code: 'Escape' }, stubDoc, null)).toBe(false);
    bodyClean = false;

    expect(FIELD_GUIDE_CSS).toContain('body.aw-clean .aw-fg-host');
    expect(FIELD_GUIDE_CSS).toContain('.aw-fg-pill:disabled');
    expect(FIELD_GUIDE_CSS).toContain('.aw-fg-tab:disabled');
    expect(FIELD_GUIDE_CSS).toContain('GrayText');
    expect(FIELD_GUIDE_CSS).toContain('opacity: 1;');
    expect(FIELD_GUIDE_CSS).toContain('.aw-fg-tab[aria-selected="true"]:focus-visible');
    expect(FIELD_GUIDE_CSS).toContain('color: inherit;');
    expect(FIELD_GUIDE_CSS).not.toContain('!important');

    // Full stop() detaches ALL 7 live discovery listeners from BOTH doc and win cleanly.
    ctrl.stop();
    for (const evType of FIELD_GUIDE_LIVE_DISCOVERY_EVENTS) {
      expect(docListeners.get(evType)?.size ?? 0).toBe(0);
      expect(winListeners.get(evType)?.size ?? 0).toBe(0);
    }
  });

  it('v4: pins 26/26 (100%) curated live generator coverage, prototype safety, case-insensitive Option B default & mobile clamp CSS', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    expect(FIELD_GUIDE_BIOME_PROFILES.length).toBeGreaterThanOrEqual(liveIds.length);
    for (const id of liveIds) {
      expect(
        hasCuratedFieldGuideBiomeProfile(id),
        `missing curated field-guide profile for ${id}`,
      ).toBe(true);
      const prof = resolveGeneratorEcologyProfile(id);
      expect(prof.id).toBe(id);
      expect(prof.geology).not.toContain('Pluggable procedural terrain profile');
    }

    // Prototype-safe & 27+ graceful fallback
    expect(hasCuratedFieldGuideBiomeProfile('toString')).toBe(false);
    expect(hasCuratedFieldGuideBiomeProfile('constructor')).toBe(false);
    expect(resolveGeneratorEcologyProfile('crystal-spires-v1').name).toBe('Crystal Spires');

    // Case-insensitive defaulted oneill-banded-v1 -> 3L+3W Option B
    const strip = resolveFieldGuideStrip(
      {
        ends: 'caps',
        bands: undefined,
        circumferenceM: 12_000,
        generator: ' ONEILL-BANDED-V1 ',
      },
      { ts0: 0, s: 3_000, u: 0, h: 10 },
    );
    expect(strip.isOptionB).toBe(true);
    expect(strip.kind).toBe('window');
    expect(strip.total).toBe(3);

    expect(FIELD_GUIDE_CSS).toContain('@media (max-width: 600px)');
    expect(FIELD_GUIDE_CSS).toContain('body.aw-clean .aw-fg-dialog');
    expect(FIELD_GUIDE_CSS).not.toContain('!important');
  });

  it('v5: guards prototype-inherited event/storage payloads, caps storage bytes & label control chars, wraps extreme ts0/s, isolates readLiveView & storageArea, and orders mobile/caption CSS', () => {
    // 1) Prototype-inherited properties cannot spoof any of the 7 live discovery event parsers
    const protoDetail = Object.create({
      speciesName: 'spoof-hawk',
      seasonQuarter: 'winter-refuge',
      stationId: 'spoof-relay',
      stage: 'online',
      sheltered: true,
      active: true,
      stratum: 'builder-alloy',
      builderAlloy: 99,
      regime: 'orbital-handoff',
      orbitalHandoffReady: true,
      altitudeKm: 120,
      landmark: 'spoof-ring',
    }) as Record<string, unknown>;
    for (const evName of FIELD_GUIDE_LIVE_DISCOVERY_EVENTS) {
      expect(parseFieldGuideLiveDiscovery(evName, protoDetail)).toBeNull();
    }

    // 2) Live label control-char stripping & length cap
    const hasCtrl = (s: string) => {
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if ((c >= 0 && c <= 0x1f) || (c >= 0x7f && c <= 0x9f)) return true;
      }
      return false;
    };
    const dirtySpecies = `sky\u0000\u001b[31m-heron\n\r${'x'.repeat(200)}`;
    const cleanedLive = sanitizeFieldGuideLiveLabel(dirtySpecies);
    expect(cleanedLive).not.toBeNull();
    expect(cleanedLive?.length).toBeLessThanOrEqual(MAX_FIELD_GUIDE_LIVE_LABEL_CHARS);
    expect(hasCtrl(cleanedLive ?? '')).toBe(false);
    const faunaParsed = parseFieldGuideLiveDiscovery(FIELD_GUIDE_FAUNA_EVENT, {
      speciesName: dirtySpecies,
      callKind: 'beckon\u0007\n',
    });
    expect(faunaParsed?.action).toBe('set');
    if (faunaParsed?.action === 'set') {
      expect(hasCtrl(faunaParsed.highlight.title)).toBe(false);
      expect(hasCtrl(faunaParsed.highlight.summary)).toBe(false);
    }

    // 3) Prototype-inherited milestones & pre-JSON.parse byte cap
    const protoMilestones = Object.create({ discovered: ['coastline', 'high-cruise'] });
    expect(normalizeDiscoveredMilestones(protoMilestones)).toEqual([]);

    const mem = makeMemoryStorage();
    const oversized = JSON.stringify({
      v: 1,
      discovered: ['coastline'],
      pad: 'a'.repeat(MAX_FIELD_GUIDE_STORAGE_BYTES + 128),
    });
    expect(oversized.length).toBeGreaterThan(MAX_FIELD_GUIDE_STORAGE_BYTES);
    mem.setItem(FIELD_GUIDE_STORAGE_KEY, oversized);
    expect(loadDiscoveredMilestones(mem)).toEqual([]);

    // 4) Overflow-safe wrapFieldGuideAbsS & Option B pair cap
    expect(
      wrapFieldGuideAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 10 }, 12_000),
    ).toBeGreaterThanOrEqual(0);
    expect(wrapFieldGuideAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 10 }, 12_000)).toBeLessThan(12_000);
    expect(Object.is(wrapFieldGuideAbsS({ ts0: -0, s: -0, u: 0, h: 0 }, 12_000), 0)).toBe(true);
    expect(
      wrapFieldGuideAbsS({ ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: 0, h: 0 }, 12_000),
    ).toBe(0);
    const cappedStrip = resolveFieldGuideStrip(
      { ends: 'caps', bands: 1e9, circumferenceM: 12_000, generator: 'oneill-banded-v1' },
      { ts0: 1e305, s: 1e308, u: 0, h: 10 },
    );
    expect(cappedStrip.isOptionB).toBe(true);
    expect(cappedStrip.total).toBe(MAX_FIELD_GUIDE_OPTION_B_PAIRS);
    expect(cappedStrip.index).toBeGreaterThanOrEqual(1);
    expect(cappedStrip.index).toBeLessThanOrEqual(MAX_FIELD_GUIDE_OPTION_B_PAIRS);

    // 5) Sanitized world name & custom generator IDs
    const dirtyWorld = `Ring\u0000\nWorld\u001b[1m-${'z'.repeat(180)}`;
    expect(sanitizeFieldGuideLabel(dirtyWorld).length).toBeLessThanOrEqual(
      MAX_FIELD_GUIDE_LABEL_CHARS,
    );
    const ctx = evaluateFieldGuideContext({
      spec: {
        ...ringSpecFromName('test-ring').spec,
        name: dirtyWorld,
        generator: `crystal\u0000-spires\n-v1`,
      },
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(hasCtrl(ctx.ringName)).toBe(false);
    expect(ctx.ringName.length).toBeLessThanOrEqual(MAX_FIELD_GUIDE_LABEL_CHARS);
    expect(hasCtrl(ctx.generatorId)).toBe(false);
    expect(hasCtrl(ctx.biomeProfile.name)).toBe(false);

    // 6) attachFieldGuide: throwing readLiveView, prototype weather detail, and storageArea filter
    const winListeners = new Map<string, Set<EventListener>>();
    const stubWin = {
      addEventListener: (type: string, fn: EventListener) => {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;
    const storeA = makeMemoryStorage();
    const storeB = makeMemoryStorage();
    const throwingApp = {
      spec: ringSpecFromName('throwing-ring').spec,
      readLiveView: () => {
        throw new Error('camera not ready');
      },
    } as unknown as App;
    const ctrl = attachFieldGuide(throwingApp, {
      doc: null,
      win: stubWin,
      storage: storeA,
      sampleMs: 0,
      mountHud: false,
    });
    expect(ctrl.getContext().altitudeM).toBe(0);

    // Prototype-inherited weather detail must NOT trigger living-storm
    const protoWeather = Object.create({ severity: 'warning', stormCellDistM: 500 });
    for (const fn of winListeners.get(FIELD_GUIDE_WEATHER_EVENT) ?? []) {
      fn({ type: FIELD_GUIDE_WEATHER_EVENT, detail: protoWeather } as unknown as Event);
    }
    expect(ctrl.getContext().activeEntryIds).not.toContain('living-storm');

    // Unrelated storageArea event must be ignored; matching storageArea syncs
    storeA.setItem(FIELD_GUIDE_STORAGE_KEY, JSON.stringify({ v: 1, discovered: ['high-cruise'] }));
    for (const fn of winListeners.get('storage') ?? []) {
      fn({
        type: 'storage',
        key: FIELD_GUIDE_STORAGE_KEY,
        storageArea: storeB,
      } as unknown as Event);
    }
    expect(ctrl.getDiscovered()).not.toContain('high-cruise');

    for (const fn of winListeners.get('storage') ?? []) {
      fn({
        type: 'storage',
        key: FIELD_GUIDE_STORAGE_KEY,
        storageArea: storeA,
      } as unknown as Event);
    }
    expect(ctrl.getDiscovered()).toContain('high-cruise');
    ctrl.stop();

    // 7) CSS cascade order & modern dvh / caption-yield / mobile touch targets
    const searchIdx = FIELD_GUIDE_CSS.indexOf('.aw-fg-search {');
    const mobileIdx = FIELD_GUIDE_CSS.indexOf('@media (max-width: 600px)');
    const captionYieldIdx = FIELD_GUIDE_CSS.indexOf(
      ':where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-fg-dialog',
    );
    const forcedIdx = FIELD_GUIDE_CSS.indexOf('@media (forced-colors: active)');
    expect(searchIdx).toBeGreaterThan(-1);
    expect(mobileIdx).toBeGreaterThan(searchIdx);
    expect(captionYieldIdx).toBeGreaterThan(mobileIdx);
    expect(forcedIdx).toBeGreaterThan(captionYieldIdx);
    expect(FIELD_GUIDE_CSS).toContain('max-height: min(82dvh, 680px);');
    expect(FIELD_GUIDE_CSS).toContain('min-height: 36px;');
    expect(FIELD_GUIDE_CSS).toContain('overflow-wrap: anywhere;');
    expect(FIELD_GUIDE_CSS).not.toContain('!important');
  });

  it('v5: exact modular wrap at huge circumferenceM, array spec guards, 100dvw CSS, safe nullish opts & hidden-tab skip', () => {
    // 1. Exact modular mulModFinite stays finite when ts0 = 1e305 AND circumferenceM = 1e307.
    const hugeC = 1e307;
    const wrapped = wrapFieldGuideAbsS({ ts0: 1e305, s: 25, u: 0, h: 0 }, hugeC);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(hugeC);
    expect(Object.is(wrapFieldGuideAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, 1000), -0)).toBe(false);
    expect(wrapFieldGuideAbsS([] as unknown as RingPos, 1000)).toBe(0);
    expect(resolveHabitatGeometryClass([] as unknown as RingSpec)).toBe('Ringworld');
    expect(
      resolveFieldGuideStrip([] as unknown as RingSpec, { ts0: 0, s: 0, u: 0, h: 0 }).isOptionB,
    ).toBe(false);

    // 2. Dynamic viewport width (100dvw, zero 100vw).
    expect(FIELD_GUIDE_CSS).toContain('calc(100dvw - 28px)');
    expect(FIELD_GUIDE_CSS).not.toContain('100vw');

    // 3. Safe nullish/array opts & hidden-tab interval skip.
    let reads = 0;
    const spec = ringSpecFromName('amber-reach').spec;
    const app = {
      spec,
      readLiveView: () => {
        reads += 1;
        return { pos: { ts0: 0, s: 10, u: 0, h: 5 } };
      },
    } as unknown as App;
    expect(() => {
      const cNull = attachFieldGuide(
        app,
        null as unknown as Parameters<typeof attachFieldGuide>[1],
      );
      cNull.stop();
    }).not.toThrow();

    const fakeDoc = {
      hidden: true,
      visibilityState: 'hidden',
      getElementById: () => null,
      createElement: () => ({}),
      head: null,
      body: null,
    } as unknown as Document;
    vi.useFakeTimers();
    try {
      const ctrl = attachFieldGuide(app, {
        doc: fakeDoc,
        win: null,
        storage: null,
        sampleMs: 500,
        mountHud: false,
      });
      const readsAfterBoot = reads;
      vi.advanceTimersByTime(1500);
      expect(reads).toBe(readsAfterBoot);
      (fakeDoc as unknown as { hidden: boolean; visibilityState: string }).hidden = false;
      (fakeDoc as unknown as { hidden: boolean; visibilityState: string }).visibilityState =
        'visible';
      vi.advanceTimersByTime(500);
      expect(reads).toBe(readsAfterBoot + 1);
      ctrl.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
