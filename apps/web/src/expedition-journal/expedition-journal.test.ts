// Deterministic Node tests for `?flags=expedition-journal` (#3540).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import expeditionJournalFlag, { EXPEDITION_JOURNAL_FLAG } from '../flags/expedition-journal.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachExpeditionJournal, EXPEDITION_JOURNAL_CSS } from './boot.ts';
import {
  createJournalLiveEventTracker,
  JOURNAL_BEACON_EVENT,
  JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
  JOURNAL_DIG_SALVAGE_EVENT,
  JOURNAL_ECOLOGY_EVENT,
  JOURNAL_FAUNA_CALL_EVENT,
  JOURNAL_FLIGHT_ENVELOPE_EVENT,
  JOURNAL_LIVE_EVENTS,
  JOURNAL_LORE_CLUE_EVENT,
  JOURNAL_LORE_DISCOVERED_EVENT,
  JOURNAL_SHELTER_EVENT,
  JOURNAL_SYSTEM_SPACE_EVENT,
  JOURNAL_TRANSIT_RELAY_EVENT,
  MAX_JOURNAL_LIVE_LABEL_CHARS,
  parseJournalLiveEvent,
  sanitizeJournalLiveLabel,
} from './live-hooks.ts';
import {
  computeCylinderGravityG,
  createEmptyExpeditionRecord,
  createJournalEntry,
  EXPEDITION_JOURNAL_STORAGE_KEY,
  EXPEDITION_MILESTONES,
  filterJournalEntries,
  formatAltitudeMetric,
  formatDistanceMetric,
  formatDurationMetric,
  formatExpeditionTravelogue,
  formatJournalEntriesMarkdown,
  formatJournalGeneratorName,
  hasCuratedJournalGenerator,
  isExpeditionJournalCleanViewActive,
  isJournalOneillHabitat,
  isTwilightDayFraction,
  JOURNAL_FILTER_MODES,
  JOURNAL_GENERATOR_LABELS,
  loadJournalStore,
  MAX_EXPEDITION_JOURNAL_LABEL_CHARS,
  MAX_EXPEDITION_JOURNAL_RINGS,
  MAX_EXPEDITION_JOURNAL_STORAGE_BYTES,
  MAX_TELEPORT_STEP_M,
  mergeExpeditionRecords,
  mergeJournalEntries,
  normalizeJournalSearchQuery,
  resolveExpeditionJournalOrigin,
  resolveJournalBandPairs,
  resolveJournalGeneratorId,
  resolveJournalHabitatClass,
  resolveJournalStripLabel,
  ringJournalKey,
  sanitizeExpeditionDeepLinkUrl,
  sanitizeExpeditionText,
  saveJournalStore,
  shouldHandleExpeditionJournalEscape,
  shouldIgnoreExpeditionJournalHotkey,
  stepExpeditionRecord,
  wrapExpeditionAbsS,
  wrapExpeditionDeltaS,
} from './model.ts';
import { SAVE_RECOVERED_TEXT, SAVE_WARNING_TEXT } from './save-warning.ts';

function makeRingSpec(over: Partial<RingSpec> = {}): RingSpec {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return { ...spec, ...over };
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

describe('expedition-journal (?flags=expedition-journal, #3540)', () => {
  it('stays opt-in off bare `/` defaults and registers cleanly in allFlags()', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(EXPEDITION_JOURNAL_FLAG);
    expect(expeditionJournalFlag.name).toBe(EXPEDITION_JOURNAL_FLAG);
    expect(allFlags().some((f) => f.name === EXPEDITION_JOURNAL_FLAG)).toBe(true);
    expect(EXPEDITION_MILESTONES.length).toBe(8);
    expect(formatDistanceMetric(450)).toBe('450 m');
    expect(formatDistanceMetric(1250)).toBe('1.25 km');
    expect(formatDurationMetric(125)).toBe('2m 5s');
    expect(isTwilightDayFraction(0.24)).toBe(true);
    expect(isTwilightDayFraction(0.5)).toBe(false);
  });

  it('tracks wrap-safe deltaPosS walk/flight distances, guards >500m teleports, computes O’Neill min g(h) & unlocks milestones', () => {
    const cylSpec = makeRingSpec({
      ends: 'caps',
      bands: 6,
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
      gravityG: 1.0,
    });
    expect(computeCylinderGravityG(cylSpec, 0)).toBeCloseTo(1.0, 4);
    expect(computeCylinderGravityG(cylSpec, 2400)).toBeCloseTo(0.25, 4);
    expect(computeCylinderGravityG(makeRingSpec({ ends: 'rim' }), 500)).toBeNull();

    let rec = createEmptyExpeditionRecord();
    // Wrap-safe walk step crossing s = 0 / C boundary (20475 -> 15 = +20 m)
    const step1 = stepExpeditionRecord(rec, {
      spec: cylSpec,
      prevPos: { ts0: 0, s: 20475, u: 0, h: 3 },
      pos: { ts0: 0, s: 15, u: 0, h: 3 },
      mode: 'walk',
      dtS: 2,
      timeS: 0,
      nowMs: 1000,
    });
    rec = step1.next;
    expect(rec.walkDistanceM).toBeCloseTo(20, 2);
    expect(rec.peakSpeedMps).toBeCloseTo(10, 2);
    expect(step1.newlyUnlocked).toContain('first-steps');
    expect(step1.newlyUnlocked).toContain('coastal-shore');

    // Teleport > 500 m must NOT inflate walk/flight distance or peak speed
    const teleportStep = stepExpeditionRecord(rec, {
      spec: cylSpec,
      prevPos: { ts0: 0, s: 15, u: 0, h: 3 },
      pos: { ts0: 0, s: 15 + MAX_TELEPORT_STEP_M + 200, u: 0, h: 3 },
      mode: 'walk',
      dtS: 0.25,
      timeS: 0,
      nowMs: 1250,
    });
    rec = teleportStep.next;
    expect(rec.walkDistanceM).toBeCloseTo(20, 2);
    expect(rec.peakSpeedMps).toBeCloseTo(10, 2);

    // High-altitude O'Neill flight into microgravity (< 0.5 g) above 2 km
    const flyStep = stepExpeditionRecord(rec, {
      spec: cylSpec,
      prevPos: { ts0: 0, s: 1000, u: 0, h: 2400 },
      pos: { ts0: 0, s: 1200, u: 0, h: 2400 },
      mode: 'fly',
      dtS: 2,
      timeS: 0,
      nowMs: 3250,
    });
    rec = flyStep.next;
    expect(rec.flightDistanceM).toBeCloseTo(200, 2);
    expect(rec.peakAltitudeM).toBe(2400);
    expect(rec.minGravityG).toBeCloseTo(0.25, 3);
    expect(flyStep.newlyUnlocked).toContain('took-flight');
    expect(flyStep.newlyUnlocked).toContain('high-altitude');
    expect(flyStep.newlyUnlocked).toContain('oneill-microgravity');

    // Shareable Markdown travelogue includes all metrics + deep-link URL
    const md = formatExpeditionTravelogue({
      worldName: 'amber-hollow',
      isCylinder: true,
      record: rec,
      deepLinkUrl: 'https://arcward.app/r/amber-hollow?ends=caps',
    });
    expect(md).toContain('# Arcward Expedition Travelogue — amber-hollow');
    expect(md).toContain("O'Neill Cylinder");
    expect(md).toContain('Min Gravity Experienced:');
    expect(md).toContain('0.25 g');
    expect(md).toContain("O'Neill Microgravity < 0.5 g");
    expect(md).toContain('https://arcward.app/r/amber-hollow?ends=caps');
  });

  it('persists per ring seed in localStorage, merges cross-tab updates, and guards Alt+Shift+1 cleanly', async () => {
    const storage = makeMemoryStorage();
    const spec = makeRingSpec({ ends: 'rim' });
    const key = ringJournalKey(spec);

    saveJournalStore(storage, {
      v: 1,
      rings: {
        [key]: {
          ...createEmptyExpeditionRecord(),
          walkDistanceM: 320,
          milestones: { 'first-steps': 500 },
        },
      },
    });
    const loaded = loadJournalStore(storage);
    expect(loaded.rings[key]?.walkDistanceM).toBe(320);

    const merged = mergeExpeditionRecords(
      {
        ...createEmptyExpeditionRecord(),
        walkDistanceM: 320,
        minGravityG: 0.6,
        milestones: { 'first-steps': 500 },
      },
      {
        ...createEmptyExpeditionRecord(),
        walkDistanceM: 450,
        minGravityG: 0.3,
        milestones: { 'took-flight': 900 },
      },
    );
    expect(merged.walkDistanceM).toBe(450);
    expect(merged.minGravityG).toBe(0.3);
    expect(merged.milestones['first-steps']).toBe(500);
    expect(merged.milestones['took-flight']).toBe(900);

    // Hotkey guard: Alt+Shift+1 passes; bare Digit1 (ring class switch), Shift+1, IME, inputs blocked.
    const fakeDoc = {
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
    } as unknown as Document;
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 49,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'Digit1',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;
    expect(shouldIgnoreExpeditionJournalHotkey(mkKey(), fakeDoc)).toBe(false);
    expect(
      shouldIgnoreExpeditionJournalHotkey(mkKey({ altKey: false, shiftKey: false }), fakeDoc),
    ).toBe(true);
    expect(shouldIgnoreExpeditionJournalHotkey(mkKey({ altKey: false }), fakeDoc)).toBe(true);
    expect(shouldIgnoreExpeditionJournalHotkey(mkKey({ keyCode: 229 }), fakeDoc)).toBe(true);

    // Controller integration: persists on stop() & copies Markdown travelogue cleanly.
    let copied = '';
    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 120, u: 0, h: 5 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 120, u: 0, h: 5 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      storage,
      sampleMs: 10000,
      copyText: async (text) => {
        copied = text;
      },
    });
    expect(ctrl.record.walkDistanceM).toBe(320);
    const md = await ctrl.copyTravelogue();
    expect(md).toContain('320 m');
    expect(copied).toBe(md);
    ctrl.resetRecord();
    expect(ctrl.record.walkDistanceM).toBe(0);
    expect(storage.getItem(EXPEDITION_JOURNAL_STORAGE_KEY)).toContain('"walkDistanceM":0');
    ctrl.stop();
    ctrl.stop();
  });

  it('v2: auto-stamps generator, habitat class & even/odd Option B strips, pins/filters entries, exports Markdown & stays v1-storage compatible', async () => {
    // Backwards-compatible load of legacy v1 payload lacking `entries`.
    const storage = makeMemoryStorage();
    const openSpec = makeRingSpec({ ends: 'rim', generator: undefined });
    storage.setItem(
      EXPEDITION_JOURNAL_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        rings: {
          [ringJournalKey(openSpec)]: {
            ...createEmptyExpeditionRecord(),
            walkDistanceM: 88,
          },
        },
      }),
    );
    const legacy = loadJournalStore(storage);
    expect(legacy.rings[ringJournalKey(openSpec)]?.walkDistanceM).toBe(88);
    expect(legacy.entries).toEqual([]);

    // Generator, habitat class (Open Ring / Island Three / Deep Cylinder) & even/odd Option B strip math.
    expect(resolveJournalGeneratorId(openSpec)).toBe('ring-v1');
    expect(resolveJournalHabitatClass(openSpec)).toBe('Open Ring');
    expect(resolveJournalStripLabel(openSpec, { ts0: 0, s: 0, u: 0, h: 10 })).toBeNull();

    const islandEven = makeRingSpec({
      name: 'island-three-even',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
      gravityG: 1,
    });
    const islandOdd = makeRingSpec({
      name: 'island-three-odd',
      ends: 'caps',
      bands: 3,
      generator: 'oneill-banded-v1',
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
      gravityG: 1,
    });
    const ramaSpec = makeRingSpec({
      name: 'rama-sea',
      ends: 'caps',
      bands: 1,
      generator: 'rama-sea-v1',
      radiusM: 7823,
      circumferenceM: 49152,
      widthM: 50000,
      gravityG: 0.7,
    });

    expect(resolveJournalBandPairs(islandEven)).toBe(3);
    expect(resolveJournalBandPairs(islandOdd)).toBe(3);
    expect(resolveJournalBandPairs(ramaSpec)).toBe(0);
    expect(resolveJournalHabitatClass(islandEven)).toBe('Island Three');
    expect(resolveJournalHabitatClass(islandOdd)).toBe('Island Three');
    expect(resolveJournalHabitatClass(ramaSpec)).toBe('Deep Cylinder');
    expect(resolveJournalStripLabel(islandOdd, { ts0: 0, s: (20480 * 1) / 12, u: 0, h: 10 })).toBe(
      'Land Strip 1/3',
    );
    expect(resolveJournalStripLabel(islandEven, { ts0: 0, s: 20480 * 0.25, u: 0, h: 10 })).toBe(
      'Window Strip 1/3',
    );
    expect(resolveJournalStripLabel(ramaSpec, { ts0: 0, s: 100, u: 0, h: 10 })).toBe(
      'Continuous Land',
    );
    expect(formatAltitudeMetric(1600)).toBe('1.60 km');
    expect(formatAltitudeMetric(-14)).toBe('-14 m');

    // Pure createJournalEntry + filter + merge + Markdown export.
    const e1 = createJournalEntry({
      spec: islandOdd,
      pos: { ts0: 0, s: (20480 * 1) / 12, u: 240, h: 1600 },
      mode: 'fly',
      note: 'Ridge above mirror gallery',
      nowMs: 10_000,
      id: 'entry-1',
    });
    const e2 = createJournalEntry({
      spec: openSpec,
      pos: { ts0: 0, s: 500, u: -120, h: 18 },
      mode: 'walk',
      note: 'Coastal inlet',
      nowMs: 20_000,
      id: 'entry-2',
    });
    expect(e1.generator).toBe('oneill-banded-v1');
    expect(e1.habitatClass).toBe('Island Three');
    expect(e1.stripLabel).toBe('Land Strip 1/3');
    expect(e1.gravityG).toBeCloseTo(0.5, 3);
    expect(e2.generator).toBe('ring-v1');
    expect(e2.habitatClass).toBe('Open Ring');
    expect(e2.stripLabel).toBeNull();

    const merged = mergeJournalEntries([{ ...e1, pinned: true }], [e1, e2]);
    expect(merged.map((x) => x.id)).toEqual(['entry-2', 'entry-1']);
    expect(merged.find((x) => x.id === 'entry-1')?.pinned).toBe(true);
    expect(filterJournalEntries(merged, 'all', e1.ringKey).length).toBe(2);
    expect(filterJournalEntries(merged, 'this-world', e1.ringKey).map((x) => x.id)).toEqual([
      'entry-1',
    ]);
    expect(filterJournalEntries(merged, 'pinned', e1.ringKey).map((x) => x.id)).toEqual([
      'entry-1',
    ]);

    const md = formatJournalEntriesMarkdown({
      entries: filterJournalEntries(merged, 'pinned', e1.ringKey),
      filter: 'pinned',
      worldName: 'island-three-odd',
    });
    expect(md).toContain('# Arcward Expedition Log — Pinned (1)');
    expect(md).toContain('★ island-three-odd');
    expect(md).toContain('oneill-banded-v1');
    expect(md).toContain('Land Strip 1/3');
    expect(md).toContain('Ridge above mirror gallery');
    expect(md).toContain('1.60 km');

    // Controller integration: addEntry, togglePin, setFilter, copyMarkdownLog, removeEntry & persistence.
    let activeSpec: RingSpec = islandOdd;
    let activePos = { ts0: 0, s: (20480 * 1) / 12, u: 0, h: 1600 };
    const ringListeners = new Set<(u: { spec: RingSpec }) => void>();
    let copied = '';
    const app = {
      get spec() {
        return activeSpec;
      },
      address: { ring: 'island-three-odd', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({ tick: 1, pos: activePos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: activePos,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
      onRingChange(cb: (u: { spec: RingSpec }) => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      storage,
      sampleMs: 10000,
      now: () => 50_000,
      copyText: async (txt) => {
        copied = txt;
      },
    });
    const added1 = ctrl.addEntry('First O’Neill overlook', 50_000);
    expect(added1?.stripLabel).toBe('Land Strip 1/3');
    expect(added1?.generator).toBe('oneill-banded-v1');
    expect(ctrl.togglePin(added1?.id ?? '')).toBe(true);

    // Switch world and log second unpinned entry.
    activeSpec = openSpec;
    activePos = { ts0: 0, s: 1200, u: 50, h: 40 };
    for (const fn of ringListeners) fn({ spec: activeSpec });
    const added2 = ctrl.addEntry('Open ring meadow', 60_000);
    expect(added2?.habitatClass).toBe('Open Ring');
    expect(ctrl.entries.length).toBe(2);

    ctrl.setFilter('pinned');
    expect(ctrl.filter).toBe('pinned');
    const logMd = await ctrl.copyMarkdownLog();
    expect(logMd).toContain('First O’Neill overlook');
    expect(logMd).not.toContain('Open ring meadow');
    expect(copied).toBe(logMd);

    expect(ctrl.removeEntry(added2?.id ?? '')).toBe(true);
    expect(ctrl.entries.length).toBe(1);
    const reloaded = loadJournalStore(storage);
    expect(reloaded.entries?.length).toBe(1);
    expect(reloaded.entries?.[0]?.pinned).toBe(true);

    ctrl.stop();
  });

  it('v3: covers all 20 live generators (+ future fallback), Open Ring / O’Neill / Bookmarks filters, live search, Markdown export & #5106-clean CSS guards', async () => {
    // Live generator registry parity with `@arcward/worldgen` (future-proof for 20+ generators).
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(26);
    expect(Object.keys(JOURNAL_GENERATOR_LABELS).length).toBeGreaterThanOrEqual(26);
    for (const g of liveGens) {
      const label = formatJournalGeneratorName(g.id);
      expect(label.length).toBeGreaterThan(2);
      expect(label).not.toMatch(/-v\d+$/i);
    }
    expect(formatJournalGeneratorName('salt-flats-v1')).toBe('Mirror Salt Flats');
    expect(formatJournalGeneratorName('cloud-forest-v1')).toBe('Cloud Forest');
    expect(formatJournalGeneratorName('badlands-hoodoos-v1')).toBe('Painted Badlands & Hoodoos');
    expect(formatJournalGeneratorName('glacial-lagoons-v1')).toBe('Iceberg Glacial Lagoons');
    expect(formatJournalGeneratorName('sea-stacks-v1')).toBe('Sea Stacks');
    expect(normalizeJournalSearchQuery('  Mirror SALT  ')).toBe('mirror salt');
    expect(isJournalOneillHabitat('Open Ring')).toBe(false);
    expect(isJournalOneillHabitat('Island Three')).toBe(true);
    expect(isJournalOneillHabitat('Deep Cylinder')).toBe(true);
    expect(JOURNAL_FILTER_MODES).toEqual(['all', 'open-ring', 'oneill', 'pinned', 'this-world']);

    // Multi-habitat entries spanning Open Ring (salt-flats-v1), Island Three (odd 3 bands), and Rama.
    const saltSpec = makeRingSpec({
      name: 'salar-mirror',
      ends: 'rim',
      generator: 'salt-flats-v1',
    });
    const islandOdd = makeRingSpec({
      name: 'island-three-odd',
      ends: 'caps',
      bands: 3,
      generator: 'oneill-banded-v1',
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
      gravityG: 1,
    });
    const ramaSpec = makeRingSpec({
      name: 'rama-sea',
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
      radiusM: 7823,
      circumferenceM: 49152,
      widthM: 50000,
      gravityG: 0.7,
    });

    const eSalt = createJournalEntry({
      spec: saltSpec,
      pos: { ts0: 0, s: 800, u: 10, h: 4 },
      mode: 'walk',
      note: 'Hexagonal crust reflection',
      deepLinkUrl: 'https://arcward.app/r/salar-mirror?generator=salt-flats-v1',
      nowMs: 1000,
      id: 'v3-salt',
    });
    const eIsland = {
      ...createJournalEntry({
        spec: islandOdd,
        pos: { ts0: 0, s: (20480 * 3) / 12, u: 120, h: 640 },
        mode: 'fly',
        note: 'Sky window framing opposite ridge',
        deepLinkUrl: 'https://arcward.app/r/island-three-odd?ends=caps&bands=3',
        nowMs: 2000,
        id: 'v3-island',
      }),
      pinned: true,
    };
    const eRama = createJournalEntry({
      spec: ramaSpec,
      pos: { ts0: 0, s: 2500, u: -400, h: 200 },
      mode: 'walk',
      note: 'Cylindrical sea overlook',
      deepLinkUrl: 'https://arcward.app/r/rama-sea?ends=caps&bands=1',
      nowMs: 3000,
      id: 'v3-rama',
    });

    const all = [eRama, eIsland, eSalt];
    expect(filterJournalEntries(all, 'open-ring', eSalt.ringKey).map((x) => x.id)).toEqual([
      'v3-salt',
    ]);
    expect(filterJournalEntries(all, 'oneill', eSalt.ringKey).map((x) => x.id)).toEqual([
      'v3-rama',
      'v3-island',
    ]);
    expect(filterJournalEntries(all, 'pinned', eSalt.ringKey).map((x) => x.id)).toEqual([
      'v3-island',
    ]);
    // Search matches human-readable generator name, strip label, note, and world name.
    expect(filterJournalEntries(all, 'all', eSalt.ringKey, 'mirror salt').map((x) => x.id)).toEqual(
      ['v3-salt'],
    );
    expect(
      filterJournalEntries(all, 'oneill', eSalt.ringKey, 'window strip 1/3').map((x) => x.id),
    ).toEqual(['v3-island']);
    expect(filterJournalEntries(all, 'open-ring', eSalt.ringKey, 'window strip')).toEqual([]);

    const md = formatJournalEntriesMarkdown({
      entries: filterJournalEntries(all, 'oneill', eSalt.ringKey, 'window'),
      filter: 'oneill',
      worldName: 'island-three-odd',
      query: 'window',
    });
    expect(md).toContain("# Arcward Expedition Log — O'Neill (1)");
    expect(md).toContain('_Search: "window"_');
    expect(md).toContain("O'Neill Banded");
    expect(md).toContain('`oneill-banded-v1`');
    expect(md).toContain('Window Strip 1/3');
    expect(md).toContain('https://arcward.app/r/island-three-odd?ends=caps&bands=3');

    // Controller integration: searchQuery + open-ring/oneill filter + getMarkdownLogText + copyMarkdownLog.
    const storage = makeMemoryStorage();
    let activeSpec: RingSpec = saltSpec;
    const ringListeners = new Set<(u: { spec: RingSpec }) => void>();
    let copied = '';
    const app = {
      get spec() {
        return activeSpec;
      },
      address: { ring: 'salar-mirror', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 800, u: 10, h: 4 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 800, u: 10, h: 4 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange(cb: (u: { spec: RingSpec }) => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      storage,
      sampleMs: 10000,
      now: () => 80_000,
      copyText: async (text) => {
        copied = text;
      },
    });
    ctrl.addEntry('Mirror flats sunset', 80_000);
    activeSpec = islandOdd;
    for (const fn of ringListeners) fn({ spec: activeSpec });
    ctrl.addEntry('Island band bridge', 90_000);

    ctrl.setFilter('open-ring');
    ctrl.setSearchQuery('mirror salt');
    expect(ctrl.filter).toBe('open-ring');
    expect(ctrl.searchQuery).toBe('mirror salt');
    const previewMd = ctrl.getMarkdownLogText();
    expect(previewMd).toContain('# Arcward Expedition Log — Open Ring (1)');
    expect(previewMd).toContain('Mirror Salt Flats');
    expect(previewMd).not.toContain('Island band bridge');
    const copiedMd = await ctrl.copyMarkdownLog();
    expect(copiedMd).toBe(previewMd);
    expect(copied).toBe(previewMd);
    ctrl.stop();

    // `#5106`-clean CSS & HUD-yield guards: zero `!important`, `:where(body:has(...))`, `:not(:empty)`.
    expect(EXPEDITION_JOURNAL_CSS).not.toContain('!important');
    expect(EXPEDITION_JOURNAL_CSS).toContain('.aw-p-audio-captions:not([hidden]):not(:empty)');
    expect(EXPEDITION_JOURNAL_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])))',
    );
    expect(EXPEDITION_JOURNAL_CSS).toContain('#075985');
    expect(EXPEDITION_JOURNAL_CSS).toContain('#f8fafc');
  });

  it('v4: handles all 8 live M3/M4/M5/M6 passive hooks with #3410 flight regimes, cooldown/dedup, >=24 generators, multi-tile Option B strips & Clean View/Escape/forced-colors hygiene', () => {
    // >= 24 live built-in generators + synthetic unknown fallback.
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(24);
    expect(formatJournalGeneratorName('sea-stacks-v1')).toBe('Sea Stacks');
    expect(formatJournalGeneratorName('limestone-cenotes-v1')).toBe('Limestone Cenotes');
    expect(formatJournalGeneratorName('mangrove-deltas-v1')).toBe('Mangrove Deltas');
    expect(formatJournalGeneratorName('obsidian-steppes-v1')).toBe('Obsidian Steppes');
    expect(formatJournalGeneratorName('unregistered-future-biome-v9')).toBe(
      'Unregistered Future Biome',
    );

    // Multi-tile `absS(pos)` (`ts0 > 0`) O'Neill Option B even 6 & odd 3 strip classification.
    // TILE_BASE_M = 64 -> ts0 = 100 -> 6,400 m. For C = 24,000 m, band width = 4,000 m:
    // 6,400 m lies inside [4,000, 8,000) -> Window Strip 1/3; ts0 = 150 -> 9,600 m -> Land Strip 2/3.
    for (const bands of [6, 3]) {
      const optB = makeRingSpec({
        ends: 'caps',
        bands,
        circumferenceM: 24_000,
        radiusM: 3200,
        widthM: 32_000,
      });
      expect(resolveJournalBandPairs(optB)).toBe(3);
      expect(resolveJournalStripLabel(optB, { ts0: 100, s: 0, u: 0, h: 40 })).toBe(
        'Window Strip 1/3',
      );
      expect(resolveJournalStripLabel(optB, { ts0: 150, s: 0, u: 0, h: 40 })).toBe(
        'Land Strip 2/3',
      );
    }

    // Pure live event parsers across all 8 M3/M4/M5/M6 hooks + all 5 #3410 flight regimes.
    expect(
      parseJournalLiveEvent(JOURNAL_FAUNA_CALL_EVENT, {
        speciesId: 'sky-heron',
        callKind: 'chorus',
      }),
    ).toMatchObject({
      action: 'log',
      milestone: {
        category: 'M3',
        key: 'fauna:sky-heron',
        note: 'M3 Fauna: Heard Sky Heron (chorus)',
      },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_ECOLOGY_EVENT, {
        seasonKind: 'monsoon',
        migrationActive: true,
      }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M3', note: 'M3 Ecology: Monsoon · Seasonal Migration' },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_TRANSIT_RELAY_EVENT, {
        stationId: 'rim-north',
        stage: 'damaged',
      }),
    ).toBeNull();
    expect(
      parseJournalLiveEvent(JOURNAL_TRANSIT_RELAY_EVENT, {
        stationId: 'rim-north',
        stage: 'online',
      }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M4', key: 'transit:rim-north', oncePerRing: true },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_SHELTER_EVENT, { enclosureFactor: 0.9, hearthActive: true }),
    ).toMatchObject({
      action: 'log',
      milestone: {
        category: 'M5',
        key: 'shelter:hearth',
        note: 'M5 Shelter: Hearth shelter enclosed (90%)',
      },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_BEACON_EVENT, { beaconId: 'camp-1', label: 'Ridge Beacon' }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M5', key: 'beacon:camp-1', oncePerRing: true },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_DIG_SALVAGE_EVENT, {
        stratum: 'basalt',
        excavatedVolumeM3: 4.2,
        soil: 0,
        basalt: 3,
        calcite: 0,
        builderAlloy: 2,
      }),
    ).toMatchObject({
      action: 'log',
      milestone: {
        category: 'M5',
        key: 'salvage:basalt',
        note: 'M5 Salvage: Excavated Basalt (+2 Builder Alloy)',
      },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_DIG_SALVAGE_EVENT, { resource: 'builder-alloy', amount: 4 }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M5', note: 'M5 Salvage: Recovered 4 Builder Alloy' },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'surface-aero' }),
    ).toEqual({ action: 'clear-flight' });
    expect(
      parseJournalLiveEvent(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'stratosphere-blend' }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M6', key: 'flight:stratosphere-blend' },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'exosphere-rcs' }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M6', key: 'flight:exosphere-rcs' },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_FLIGHT_ENVELOPE_EVENT, {
        regime: 'orbital-handoff',
        orbitalHandoffReady: true,
      }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M6', key: 'flight:orbital-handoff' },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'oneill-axial-lowg' }),
    ).toMatchObject({
      action: 'log',
      milestone: { category: 'M6', key: 'flight:oneill-axial-lowg' },
    });
    expect(
      parseJournalLiveEvent(JOURNAL_SYSTEM_SPACE_EVENT, {
        active: true,
        landmark: 'builders-gate',
      }),
    ).toMatchObject({
      action: 'log',
      milestone: {
        category: 'M6',
        key: 'space:builders-gate',
        note: 'M6 System Space: Builders Gate',
      },
    });

    // Malformed / non-noteworthy payloads return null cleanly.
    expect(parseJournalLiveEvent(JOURNAL_FAUNA_CALL_EVENT, null)).toBeNull();
    expect(
      parseJournalLiveEvent(JOURNAL_SHELTER_EVENT, { enclosed: false, enclosureFactor: 0 }),
    ).toBeNull();
    expect(parseJournalLiveEvent(JOURNAL_SYSTEM_SPACE_EVENT, { active: false })).toBeNull();

    // Tracker cooldown throttling, oncePerRing dedup, surface-aero flight reset & reset().
    const tracker = createJournalLiveEventTracker();
    expect(tracker.evaluate(JOURNAL_FAUNA_CALL_EVENT, { speciesId: 'heron' }, 1000)).not.toBeNull();
    expect(tracker.evaluate(JOURNAL_FAUNA_CALL_EVENT, { speciesId: 'heron' }, 5000)).toBeNull();
    expect(
      tracker.evaluate(
        JOURNAL_FAUNA_CALL_EVENT,
        { speciesId: 'heron' },
        1000 + JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
      ),
    ).not.toBeNull();
    expect(tracker.evaluate(JOURNAL_BEACON_EVENT, { beaconId: 'b1' }, 2000)).not.toBeNull();
    expect(tracker.evaluate(JOURNAL_BEACON_EVENT, { beaconId: 'b1' }, 999_000)).toBeNull();
    expect(
      tracker.evaluate(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'orbital-handoff' }, 3000),
    ).not.toBeNull();
    expect(tracker.activeFlightRegimeKey).toBe('flight:orbital-handoff');
    expect(
      tracker.evaluate(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'orbital-handoff' }, 900_000),
    ).toBeNull();
    expect(
      tracker.evaluate(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'surface-aero' }, 901_000),
    ).toBeNull();
    expect(tracker.activeFlightRegimeKey).toBeNull();
    expect(
      tracker.evaluate(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'orbital-handoff' }, 902_000),
    ).not.toBeNull();
    tracker.reset();
    expect(tracker.loggedCount).toBe(0);
    expect(tracker.evaluate(JOURNAL_BEACON_EVENT, { beaconId: 'b1' }, 1_000_000)).not.toBeNull();

    // Live controller integration: doc -> win WeakSet dedup, onRingChange reset & stop() detach.
    const docListeners = new Map<string, Set<(ev: unknown) => void>>();
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    let bodyClean = false;
    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' && bodyClean } },
      activeElement: null as unknown,
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent: () => true,
    };
    const stubWin = {
      location: { origin: 'https://arcward.app', pathname: '/r/amber-hollow', search: '' },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners.get(type)?.delete(fn);
      },
    };
    const dispatchBubbling = (type: string, detail: unknown) => {
      const ev = { type, detail };
      for (const fn of docListeners.get(type) ?? []) fn(ev);
      for (const fn of winListeners.get(type) ?? []) fn(ev);
    };

    const storage = makeMemoryStorage();
    let activeSpec = makeRingSpec({
      name: 'mangrove-run',
      ends: 'caps',
      bands: 3,
      generator: 'mangrove-deltas-v1',
    });
    const ringListeners = new Set<(u: { spec: RingSpec }) => void>();
    let nowMs = 10_000;
    const app = {
      get spec() {
        return activeSpec;
      },
      address: { ring: 'mangrove-run', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange(cb: (u: { spec: RingSpec }) => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      doc: stubDoc as unknown as Document,
      win: stubWin as unknown as Window,
      storage,
      sampleMs: 60_000,
      now: () => nowMs,
    });

    // Bubbling doc -> win events each record exactly ONCE via WeakSet<Event> dedup.
    dispatchBubbling(JOURNAL_FAUNA_CALL_EVENT, { speciesId: 'sky-heron', callKind: 'call' });
    dispatchBubbling(JOURNAL_TRANSIT_RELAY_EVENT, { stationId: 'relay-1', stage: 'online' });
    dispatchBubbling(JOURNAL_BEACON_EVENT, { beaconId: 'b-1', label: 'Base Beacon' });
    dispatchBubbling(JOURNAL_FLIGHT_ENVELOPE_EVENT, { regime: 'surface-aero' });
    dispatchBubbling(JOURNAL_FLIGHT_ENVELOPE_EVENT, {
      regime: 'orbital-handoff',
      orbitalHandoffReady: true,
    });
    expect(ctrl.entries).toHaveLength(4);
    expect(ctrl.entries.map((e) => e.note)).toEqual([
      'M6 Flight: Reached Orbital Handoff envelope',
      'M5 Beacon: Deployed Base Beacon',
      'M4 Transit: Repaired Relay 1 (online)',
      'M3 Fauna: Heard Sky Heron (call)',
    ]);

    // Ring switch resets tracker so the same beacon ID on a new world logs cleanly.
    activeSpec = makeRingSpec({
      name: 'obsidian-run',
      ends: 'rim',
      generator: 'obsidian-steppes-v1',
    });
    nowMs += 5000;
    for (const fn of ringListeners) fn({ spec: activeSpec });
    dispatchBubbling(JOURNAL_BEACON_EVENT, { beaconId: 'b-1', label: 'Outpost Beacon' });
    expect(ctrl.entries).toHaveLength(5);
    expect(ctrl.entries[0]?.note).toBe('M5 Beacon: Deployed Outpost Beacon');

    // Clean View `body.aw-clean` + Escape guard (IME, repeat, modifiers, editable, Clean View) + forced-colors CSS.
    bodyClean = true;
    expect(isExpeditionJournalCleanViewActive(stubDoc as unknown as Document)).toBe(true);
    expect(
      shouldHandleExpeditionJournalEscape(
        {
          code: 'Escape',
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 27,
        } as unknown as KeyboardEvent,
        stubDoc as unknown as Document,
      ),
    ).toBe(false);
    bodyClean = false;
    expect(
      shouldHandleExpeditionJournalEscape(
        {
          code: 'Escape',
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 229,
        } as unknown as KeyboardEvent,
        stubDoc as unknown as Document,
      ),
    ).toBe(false);
    // Escape inside ownDialog's search/note input closes the modal dialog, while external inputs stay blocked.
    const innerInput = { tagName: 'INPUT', type: 'search' };
    const ownDlgStub = {
      contains: (node: unknown) => node === innerInput,
    } as unknown as HTMLDialogElement;
    expect(
      shouldHandleExpeditionJournalEscape(
        {
          code: 'Escape',
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 27,
          target: innerInput,
        } as unknown as KeyboardEvent,
        stubDoc as unknown as Document,
        ownDlgStub,
      ),
    ).toBe(true);
    // Window-targeted Escape while activeElement is inside ownDialog also closes cleanly.
    stubDoc.activeElement = innerInput;
    expect(
      shouldHandleExpeditionJournalEscape(
        {
          code: 'Escape',
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 27,
          target: stubWin,
        } as unknown as KeyboardEvent,
        stubDoc as unknown as Document,
        ownDlgStub,
      ),
    ).toBe(true);
    stubDoc.activeElement = null;
    expect(
      shouldHandleExpeditionJournalEscape(
        {
          code: 'Escape',
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 27,
          target: { tagName: 'INPUT', type: 'text' },
        } as unknown as KeyboardEvent,
        stubDoc as unknown as Document,
        ownDlgStub,
      ),
    ).toBe(false);
    expect(
      shouldHandleExpeditionJournalEscape(
        {
          code: 'Escape',
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 27,
        } as unknown as KeyboardEvent,
        stubDoc as unknown as Document,
      ),
    ).toBe(true);

    expect(EXPEDITION_JOURNAL_CSS).toContain('body.aw-clean .aw-ej-host');
    expect(EXPEDITION_JOURNAL_CSS).toContain('.aw-ej-trigger:disabled');
    expect(EXPEDITION_JOURNAL_CSS).toContain('GrayText');
    expect(EXPEDITION_JOURNAL_CSS).toContain('opacity: 1;');
    expect(EXPEDITION_JOURNAL_CSS).toContain('[aria-pressed="true"]:focus-visible');
    expect(EXPEDITION_JOURNAL_CSS).toContain('color: inherit;');
    expect(EXPEDITION_JOURNAL_CSS).not.toContain('!important');

    // Full stop() detaches ALL 8 live listeners from BOTH doc and win cleanly.
    ctrl.stop();
    for (const evType of JOURNAL_LIVE_EVENTS) {
      expect(docListeners.get(evType)?.size ?? 0).toBe(0);
      expect(winListeners.get(evType)?.size ?? 0).toBe(0);
    }
  });

  it('#2972/#2762: syncs state, aria-expanded, and Clean View focus guard when native dialog closes externally via close event', () => {
    interface FakeNode {
      tag: string;
      id: string;
      className: string;
      dataset: Record<string, string>;
      style: Record<string, string>;
      attributes: Map<string, string>;
      listeners: Map<string, Set<(ev: unknown) => void>>;
      children: FakeNode[];
      hidden: boolean;
      open: boolean;
      disabled: boolean;
      value: string;
      type: string;
      placeholder: string;
      textContent: string;
      focusCalls: number;
      setAttribute: (k: string, v: string) => void;
      getAttribute: (k: string) => string | null;
      removeAttribute: (k: string) => void;
      addEventListener: (t: string, fn: (ev: unknown) => void) => void;
      removeEventListener: (t: string, fn: (ev: unknown) => void) => void;
      dispatch: (t: string) => void;
      appendChild: (c: FakeNode) => FakeNode;
      replaceChildren: (...c: FakeNode[]) => void;
      remove: () => void;
      showModal: () => void;
      close: () => void;
      focus: () => void;
      contains: () => boolean;
      closest: () => null;
      classList: { contains: (c: string) => boolean };
    }

    const createdByTag = new Map<string, FakeNode[]>();
    const makeNode = (tag: string): FakeNode => {
      const node: FakeNode = {
        tag,
        id: '',
        className: '',
        dataset: {},
        style: {},
        attributes: new Map(),
        listeners: new Map(),
        children: [],
        hidden: false,
        open: false,
        disabled: false,
        value: '',
        type: '',
        placeholder: '',
        textContent: '',
        focusCalls: 0,
        setAttribute(k: string, v: string) {
          this.attributes.set(k, v);
        },
        getAttribute(k: string) {
          return this.attributes.get(k) ?? null;
        },
        removeAttribute(k: string) {
          this.attributes.delete(k);
        },
        addEventListener(t: string, fn: (ev: unknown) => void) {
          let s = this.listeners.get(t);
          if (!s) {
            s = new Set();
            this.listeners.set(t, s);
          }
          s.add(fn);
        },
        removeEventListener(t: string, fn: (ev: unknown) => void) {
          this.listeners.get(t)?.delete(fn);
        },
        dispatch(t: string) {
          for (const fn of this.listeners.get(t) ?? []) {
            fn({ type: t, target: this, preventDefault: () => undefined });
          }
        },
        appendChild(c: FakeNode) {
          this.children.push(c);
          return c;
        },
        replaceChildren(...c: FakeNode[]) {
          this.children = c;
        },
        remove() {},
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
          this.dispatch('close');
        },
        focus() {
          this.focusCalls += 1;
        },
        contains: () => false,
        closest: () => null,
        classList: { contains: () => false },
      };
      const list = createdByTag.get(tag) ?? [];
      list.push(node);
      createdByTag.set(tag, list);
      return node;
    };

    let cleanView = false;
    const head = makeNode('head');
    const body = makeNode('body');
    body.classList = { contains: (c: string) => c === 'aw-clean' && cleanView };
    const docStub = {
      head,
      body,
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      createElement: (tag: string) => makeNode(tag),
      getElementById: () => null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    };
    const winStub = {
      location: { origin: 'https://arcward.app', pathname: '/r/amber-hollow', search: '' },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const spec = makeRingSpec();
    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => undefined,
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      doc: docStub as unknown as Document,
      win: winStub as unknown as Window,
      storage: makeMemoryStorage(),
      sampleMs: 60_000,
    });

    const dialog = createdByTag.get('dialog')?.[0];
    const trigger = createdByTag.get('button')?.find((b) => b.className === 'aw-ej-trigger');
    expect(dialog).toBeDefined();
    expect(trigger).toBeDefined();
    if (!dialog || !trigger) return;

    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    expect(dialog.open).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    // External/native dialog.close() syncs open state, aria-expanded, and restores focus.
    dialog.close();
    expect(ctrl.open).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.focusCalls).toBe(1);

    // Clean View active while native dialog.close() fires must not focus hidden trigger.
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    cleanView = true;
    dialog.close();
    expect(ctrl.open).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.focusCalls).toBe(1);

    ctrl.stop();
    expect(dialog.listeners.get('close')?.size ?? 0).toBe(0);
  });

  it('covers 26/26 live generators (Object.hasOwn-safe + 27+ fallback), honors explicit Option A bands:1 vs defaulted Option B 3L+3W, and includes dialog Clean View & mobile clamp CSS', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    for (const id of liveIds) {
      expect(hasCuratedJournalGenerator(id), `missing curated journal label for ${id}`).toBe(true);
      const label = formatJournalGeneratorName(id);
      expect(typeof label).toBe('string');
      expect(label.length).toBeGreaterThan(2);
    }
    expect(formatJournalGeneratorName('bioluminescent-fjords-v1')).toBe('Bioluminescent Fjords');
    expect(formatJournalGeneratorName('redwood-calderas-v1')).toBe('Redwood Calderas');
    expect(formatJournalGeneratorName('  Sea-Stacks-V1  ')).toBe('Sea Stacks');

    // Prototype safety & deterministic 27+ custom generator title-case fallback.
    expect(hasCuratedJournalGenerator('toString')).toBe(false);
    expect(hasCuratedJournalGenerator('constructor')).toBe(false);
    expect(hasCuratedJournalGenerator('__proto__')).toBe(false);
    expect(typeof formatJournalGeneratorName('toString')).toBe('string');
    expect(formatJournalGeneratorName('toString')).toBe('ToString');
    expect(formatJournalGeneratorName('future-crystal-spires-v1')).toBe('Future Crystal Spires');

    // Explicit Option A (`bands: 1`) must stay 0 even when generator is `oneill-banded-v1`;
    // omitted `bands` on `ends: 'caps'` + `oneill-banded-v1` defaults to 3 pairs (3L+3W).
    expect(resolveJournalBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' })).toBe(
      0,
    );
    expect(resolveJournalBandPairs({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(3);
    expect(resolveJournalBandPairs({ ends: 'caps', generator: '  ONeill-Banded-V1 ' })).toBe(3);
    expect(resolveJournalBandPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' })).toBe(
      0,
    );

    // Clean View hides dialog.aw-ej-dialog & mobile clamp protects 390x844 viewports.
    expect(EXPEDITION_JOURNAL_CSS).toContain('html.aw-clean dialog.aw-ej-dialog');
    expect(EXPEDITION_JOURNAL_CSS).toContain('body.aw-clean dialog.aw-ej-dialog');
    expect(EXPEDITION_JOURNAL_CSS).toContain('width: calc(100dvw - 24px)');
    expect(EXPEDITION_JOURNAL_CSS).toContain('84dvh');
    expect(EXPEDITION_JOURNAL_CSS).toContain('min-height: 36px');
    expect(EXPEDITION_JOURNAL_CSS).toContain('overflow-wrap: anywhere');
    expect(EXPEDITION_JOURNAL_CSS).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(EXPEDITION_JOURNAL_CSS).toContain('@starting-style');
    expect(EXPEDITION_JOURNAL_CSS).toContain('@supports (content-visibility: auto)');
    expect(EXPEDITION_JOURNAL_CSS).toContain('contain-intrinsic-size: auto 86px;');
    expect(EXPEDITION_JOURNAL_CSS).toContain('scale: none;');
    expect(EXPEDITION_JOURNAL_CSS).not.toContain('!important');
  });

  it('v5: hardens all 8 live-hook parsers with Object.hasOwn, bounds storage/rings/deep-links, wraps extreme ts0/s without overflow, filters storageArea & ignores stale async dialog close events', () => {
    // 1. Live-hook prototype-chain isolation across all 8 event types + control-char stripping.
    expect(sanitizeJournalLiveLabel('Sky\x00\x1bHeron\r\nChorus')).toBe('Sky Heron Chorus');
    expect(sanitizeJournalLiveLabel('x'.repeat(200))?.length).toBe(MAX_JOURNAL_LIVE_LABEL_CHARS);

    const protoFauna = Object.create({ speciesId: 'sky-heron', callKind: 'chorus' });
    expect(parseJournalLiveEvent(JOURNAL_FAUNA_CALL_EVENT, protoFauna)).toBeNull();
    const protoEcology = Object.create({ eventKind: 'bloom', label: 'Algae' });
    expect(parseJournalLiveEvent(JOURNAL_ECOLOGY_EVENT, protoEcology)).toBeNull();
    const protoTransit = Object.create({ stationId: 'rim-north', stage: 'online' });
    expect(parseJournalLiveEvent(JOURNAL_TRANSIT_RELAY_EVENT, protoTransit)).toBeNull();
    const protoShelter = Object.create({ enclosed: true, enclosureFactor: 1, hearthActive: true });
    expect(parseJournalLiveEvent(JOURNAL_SHELTER_EVENT, protoShelter)).toBeNull();
    const protoBeacon = Object.create({ beaconId: 'camp-1', label: 'Ridge Beacon' });
    expect(parseJournalLiveEvent(JOURNAL_BEACON_EVENT, protoBeacon)).toBeNull();
    expect(parseJournalLiveEvent(JOURNAL_BEACON_EVENT, {})).toBeNull();
    const protoSalvage = Object.create({ resource: 'builder-alloy', amount: 4 });
    expect(parseJournalLiveEvent(JOURNAL_DIG_SALVAGE_EVENT, protoSalvage)).toBeNull();
    const protoFlight = Object.create({ regime: 'orbital-handoff', orbitalHandoffReady: true });
    expect(parseJournalLiveEvent(JOURNAL_FLIGHT_ENVELOPE_EVENT, protoFlight)).toBeNull();
    const protoSpace = Object.create({ active: true, landmark: 'builders-gate' });
    expect(parseJournalLiveEvent(JOURNAL_SYSTEM_SPACE_EVENT, protoSpace)).toBeNull();
    expect(parseJournalLiveEvent(JOURNAL_FAUNA_CALL_EVENT, ['sky-heron'])).toBeNull();

    // 2. Storage pre-parse byte cap, prototype ring keys, 64-ring bound & deep-link scheme guard.
    const oversizedStorage = makeMemoryStorage();
    oversizedStorage.setItem(
      EXPEDITION_JOURNAL_STORAGE_KEY,
      'x'.repeat(MAX_EXPEDITION_JOURNAL_STORAGE_BYTES + 16),
    );
    expect(Object.keys(loadJournalStore(oversizedStorage).rings)).toHaveLength(0);

    const pollutedStorage = makeMemoryStorage();
    const manyRings: Record<string, unknown> = {};
    for (let i = 0; i < MAX_EXPEDITION_JOURNAL_RINGS + 12; i++) {
      manyRings[`ring-${i}`] = createEmptyExpeditionRecord();
    }
    const pollutedJson =
      `{"v":1,"rings":{"__proto__":{"walkDistanceM":999},"constructor":{"walkDistanceM":888},"safe-ring":{"walkDistanceM":10},` +
      `${Object.entries(manyRings)
        .map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`)
        .join(',')}},` +
      `"entries":[{"id":"e1","ringKey":"safe-ring","worldName":"Safe\\u0000World","createdAtMs":1000,"note":"Safe\\u0000Note","pinned":false,"generator":"ring-v1","habitatClass":"Ringworld","stripLabel":null,"posS":10,"posU":0,"altitudeM":2,"gravityG":null,"mode":"walk","deepLinkUrl":"javascript:alert(1)"}]}`;
    pollutedStorage.setItem(EXPEDITION_JOURNAL_STORAGE_KEY, pollutedJson);
    const loaded = loadJournalStore(pollutedStorage);
    expect(Object.getPrototypeOf(loaded.rings)).toBeNull();
    expect(Object.hasOwn(loaded.rings, '__proto__')).toBe(false);
    expect(Object.hasOwn(loaded.rings, 'constructor')).toBe(false);
    expect(Object.keys(loaded.rings).length).toBeLessThanOrEqual(MAX_EXPEDITION_JOURNAL_RINGS);
    expect(loaded.entries?.[0]?.deepLinkUrl).toBeUndefined();
    expect(loaded.entries?.[0]?.worldName).toBe('Safe World');
    expect(loaded.entries?.[0]?.habitatClass).toBe('Open Ring');

    expect(sanitizeExpeditionText('a'.repeat(200)).length).toBe(MAX_EXPEDITION_JOURNAL_LABEL_CHARS);
    expect(resolveExpeditionJournalOrigin('https://arcward.app')).toBe('https://arcward.app');
    expect(resolveExpeditionJournalOrigin('javascript:alert(1)')).toBe('https://arcward.app');
    expect(resolveExpeditionJournalOrigin('file:///etc/passwd')).toBe('https://arcward.app');
    expect(sanitizeExpeditionDeepLinkUrl('https://arcward.app/r/test?s=1')).toBe(
      'https://arcward.app/r/test?s=1',
    );
    expect(sanitizeExpeditionDeepLinkUrl('/r/test?s=1')).toBe('/r/test?s=1');
    expect(sanitizeExpeditionDeepLinkUrl('//evil.example/phish')).toBeUndefined();
    expect(sanitizeExpeditionDeepLinkUrl('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeExpeditionDeepLinkUrl('data:text/html,hi')).toBeUndefined();

    // 3. Overflow-safe ts0 = 1e305 / s = 1e308 wrapping & delta calculation.
    const cylSpec = makeRingSpec({
      ends: 'caps',
      bands: 6,
      radiusM: 3200,
      circumferenceM: 20_480,
      widthM: 32_000,
      gravityG: 1.0,
    });
    const absHuge = wrapExpeditionAbsS(
      { ts0: 1e305, s: 1e308, u: 0, h: 12 },
      cylSpec.circumferenceM,
    );
    expect(Number.isFinite(absHuge)).toBe(true);
    expect(absHuge).toBeGreaterThanOrEqual(0);
    expect(absHuge).toBeLessThan(cylSpec.circumferenceM);

    const deltaHuge = wrapExpeditionDeltaS(
      { ts0: 1e305, s: 100, u: 0, h: 12 },
      { ts0: 1e305, s: 125, u: 0, h: 12 },
      cylSpec.circumferenceM,
    );
    expect(deltaHuge).toBeCloseTo(25, 6);

    const entryHuge = createJournalEntry({
      spec: cylSpec,
      pos: { ts0: 1e305, s: 1e308, u: 0, h: 12 },
      mode: 'walk',
      note: 'Extreme orbit',
      deepLinkUrl: 'javascript:alert(1)',
      nowMs: 1000,
    });
    expect(Number.isFinite(entryHuge.posS)).toBe(true);
    expect(entryHuge.deepLinkUrl).toBeUndefined();

    const stepHuge = stepExpeditionRecord(createEmptyExpeditionRecord(), {
      spec: cylSpec,
      prevPos: { ts0: 1e305, s: 100, u: 0, h: 3 },
      pos: { ts0: 1e305, s: 130, u: 0, h: 3 },
      mode: 'walk',
      dtS: 3,
      timeS: 100,
      nowMs: 1000,
    });
    expect(stepHuge.next.walkDistanceM).toBeCloseTo(30, 6);

    // 4. Stale async <dialog> 'close' event arriving after synchronous reopen must NOT shut the dialog,
    //    unsafe origin/protocol-relative path produces canonical https://arcward.app/ deep link,
    //    and foreign storageArea events must be ignored.
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const storageA = makeMemoryStorage();
    const storageB = makeMemoryStorage();
    const makeMinNode = (tag: string) => {
      const listeners = new Map<string, Set<(ev: unknown) => void>>();
      const attrs = new Map<string, string>();
      const node = {
        tag,
        id: '',
        className: '',
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        children: [] as unknown[],
        hidden: false,
        open: false,
        disabled: false,
        value: '',
        type: '',
        placeholder: '',
        textContent: '',
        listeners,
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        addEventListener(t: string, fn: (ev: unknown) => void) {
          let set = listeners.get(t);
          if (!set) {
            set = new Set();
            listeners.set(t, set);
          }
          set.add(fn);
        },
        removeEventListener(t: string, fn: (ev: unknown) => void) {
          listeners.get(t)?.delete(fn);
        },
        dispatch(t: string) {
          for (const fn of listeners.get(t) ?? []) {
            fn({ type: t, target: node, preventDefault: () => undefined });
          }
        },
        appendChild(c: unknown) {
          this.children.push(c);
          return c;
        },
        replaceChildren(...c: unknown[]) {
          this.children = c;
        },
        remove() {},
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
        },
        focus() {},
        contains: () => false,
        closest: () => null,
        classList: { contains: () => false },
      };
      return node;
    };
    const createdDialogs: ReturnType<typeof makeMinNode>[] = [];
    const docStub = {
      head: makeMinNode('head'),
      body: makeMinNode('body'),
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      createElement(tag: string) {
        const n = makeMinNode(tag);
        if (tag === 'dialog') createdDialogs.push(n);
        return n;
      },
      getElementById: () => null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    };
    const winStub = {
      location: { origin: 'javascript:alert(1)', pathname: '//evil.example/x', search: '' },
      addEventListener(t: string, fn: (ev: unknown) => void) {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener(t: string, fn: (ev: unknown) => void) {
        winListeners.get(t)?.delete(fn);
      },
    };
    const app = {
      spec: cylSpec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => undefined,
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      doc: docStub as unknown as Document,
      win: winStub as unknown as Window,
      storage: storageA,
      sampleMs: 60_000,
    });
    const dlg = createdDialogs[0];
    expect(dlg).toBeDefined();

    // Unsafe window.location origin + protocol-relative pathname falls back to https://arcward.app/ (never javascript: or //evil.example).
    const added = ctrl.addEntry('Unsafe origin test');
    expect(added?.deepLinkUrl?.startsWith('https://arcward.app/')).toBe(true);
    expect(added?.deepLinkUrl).not.toContain('evil.example');
    expect(added?.deepLinkUrl).not.toContain('javascript:');

    // Simulate real Chromium queued async 'close' event firing AFTER synchronous reopen.
    ctrl.setOpen(true);
    ctrl.setOpen(false);
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    expect(dlg?.open).toBe(true);
    dlg?.dispatch('close'); // Stale queued 'close' while dlg.open === true!
    expect(ctrl.open).toBe(true);
    expect(dlg?.open).toBe(true);

    // Foreign storageArea must be ignored by cross-tab storage sync.
    storageA.setItem(EXPEDITION_JOURNAL_STORAGE_KEY, JSON.stringify({ v: 1, rings: {} }));
    for (const fn of winListeners.get('storage') ?? []) {
      fn({ key: EXPEDITION_JOURNAL_STORAGE_KEY, storageArea: storageB });
    }
    expect(ctrl.entries.length).toBe(1);

    ctrl.stop();
  });

  it('retains dirty state after failed quota saves, surfaces quiet warning + export fallback, preserves ring progress across onRingChange/onStorage, and recovers without duplicates (#5978)', async () => {
    expect(EXPEDITION_JOURNAL_CSS).toContain('.aw-ej-status[data-save-warning="true"]');

    const cylSpec = makeRingSpec({ name: 'amber-hollow', seed: 101n });
    const openSpec = makeRingSpec({ name: 'dawn-arch', ends: 'rim', seed: 202n });
    let failWrites = true;
    let writeAttempts = 0;
    const rawMap = new Map<string, string>();
    const quotaStorage: Storage = {
      get length() {
        return rawMap.size;
      },
      clear() {
        rawMap.clear();
      },
      getItem(k: string) {
        return rawMap.get(k) ?? null;
      },
      key(i: number) {
        return [...rawMap.keys()][i] ?? null;
      },
      removeItem(k: string) {
        rawMap.delete(k);
      },
      setItem(k: string, v: string) {
        writeAttempts += 1;
        if (failWrites) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        rawMap.set(k, v);
      },
    };

    const docListeners = new Map<string, Set<(ev: unknown) => void>>();
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const createdByTag = new Map<string, ReturnType<typeof makeNode>[]>();
    const downloadedLinks: Array<{ href: string; download: string }> = [];
    const makeNode = (tag: string) => {
      const listeners = new Map<string, Set<(ev: unknown) => void>>();
      const attrs = new Map<string, string>();
      const node = {
        tag,
        id: '',
        className: '',
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        children: [] as unknown[],
        hidden: false,
        open: false,
        disabled: false,
        value: '',
        type: '',
        href: '',
        download: '',
        rel: '',
        placeholder: '',
        textContent: '',
        get firstChild() {
          return this.children[0] ?? null;
        },
        removeChild(c: unknown) {
          this.children = this.children.filter((x) => x !== c);
          return c;
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        addEventListener(t: string, fn: (ev: unknown) => void) {
          let set = listeners.get(t);
          if (!set) {
            set = new Set();
            listeners.set(t, set);
          }
          set.add(fn);
        },
        removeEventListener(t: string, fn: (ev: unknown) => void) {
          listeners.get(t)?.delete(fn);
        },
        dispatch(t: string) {
          for (const fn of listeners.get(t) ?? []) {
            fn({ type: t, target: node, preventDefault: () => undefined });
          }
        },
        click() {
          if (tag === 'a' && this.download) {
            downloadedLinks.push({ href: this.href, download: this.download });
          }
          this.dispatch('click');
        },
        appendChild(c: unknown) {
          this.children.push(c);
          return c;
        },
        replaceChildren(...c: unknown[]) {
          this.children = c;
        },
        remove() {},
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
        },
        focus() {},
        contains: () => false,
        closest: () => null,
        classList: { contains: () => false },
      };
      return node;
    };

    const docStub = {
      visibilityState: 'visible',
      head: makeNode('head'),
      body: makeNode('body'),
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      createElement(tag: string) {
        const n = makeNode(tag);
        let list = createdByTag.get(tag);
        if (!list) {
          list = [];
          createdByTag.set(tag, list);
        }
        list.push(n);
        return n;
      },
      getElementById: () => null,
      addEventListener(t: string, fn: (ev: unknown) => void) {
        let set = docListeners.get(t);
        if (!set) {
          set = new Set();
          docListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener(t: string, fn: (ev: unknown) => void) {
        docListeners.get(t)?.delete(fn);
      },
      dispatchEvent: () => true,
    };

    let revokeCount = 0;
    const winStub = {
      location: { origin: 'https://arcward.app', pathname: '/amber-hollow', search: '' },
      URL: {
        createObjectURL: () => 'blob:arcward-journal-test',
        revokeObjectURL: () => {
          revokeCount += 1;
        },
      },
      addEventListener(t: string, fn: (ev: unknown) => void) {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener(t: string, fn: (ev: unknown) => void) {
        winListeners.get(t)?.delete(fn);
      },
    };

    let activeSpec = cylSpec;
    let curS = 10;
    let curTimeS = 0;
    const ringListeners: Array<(update: { spec: RingSpec }) => void> = [];
    const app = {
      get spec() {
        return activeSpec;
      },
      address: { ring: 'amber-hollow', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: curS, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: curS, u: 0, h: 12 },
        look: [0, 0] as const,
        timeS: curTimeS,
        mode: 'walk' as const,
      }),
      onRingChange: (fn: (update: { spec: RingSpec }) => void) => {
        ringListeners.push(fn);
        return () => {
          const idx = ringListeners.indexOf(fn);
          if (idx >= 0) ringListeners.splice(idx, 1);
        };
      },
    } as unknown as App;

    let copiedText = '';
    const ctrl = attachExpeditionJournal(app, {
      doc: docStub as unknown as Document,
      win: winStub as unknown as Window,
      storage: quotaStorage,
      sampleMs: 60_000,
      now: () => 10_000,
      copyText: async (txt) => {
        copiedText = txt;
      },
    });

    const buttons = createdByTag.get('button') ?? [];
    const exportBtn = buttons.find((b) => b.dataset.action === 'export-journal-fallback');
    const statusEl = (createdByTag.get('p') ?? []).find((p) => p.dataset.status === 'journal');
    expect(exportBtn).toBeDefined();
    expect(statusEl).toBeDefined();
    expect(exportBtn?.hidden).toBe(true);

    // Move along ring A and add an entry while writes fail with QuotaExceededError.
    expect(ringJournalKey(cylSpec)).not.toBe(ringJournalKey(openSpec));
    curS = 350;
    curTimeS = 12;
    ctrl.sampleNow(20_000);
    expect(ctrl.record.walkDistanceM).toBeGreaterThan(300);
    const entry1 = ctrl.addEntry('Unsaved summit cairn', 20_000);
    expect(entry1).not.toBeNull();
    if (!entry1) throw new Error('expected entry1');
    expect(writeAttempts).toBe(1);
    expect(rawMap.size).toBe(0);
    expect(statusEl?.dataset.saveWarning).toBe('true');
    expect(statusEl?.textContent).toBe(SAVE_WARNING_TEXT);
    expect(exportBtn?.hidden).toBe(false);

    // Subsequent in-memory mutations (togglePin) keep the warning visible until saved.
    expect(ctrl.togglePin(entry1.id)).toBe(true);
    expect(statusEl?.textContent).toBe(SAVE_WARNING_TEXT);
    expect(exportBtn?.hidden).toBe(false);

    // Export fallback button downloads Markdown cleanly when Blob URL is available.
    exportBtn?.dispatch('click');
    expect(downloadedLinks.length).toBe(1);
    expect(downloadedLinks[0]?.download).toBe('arcward-expedition-journal.md');
    expect(revokeCount).toBe(1);
    expect(statusEl?.textContent).toContain(SAVE_WARNING_TEXT);

    // Switching rings while still over quota must NOT drop unsaved ring A progress or entry1.
    activeSpec = openSpec;
    for (const fn of ringListeners) fn({ spec: openSpec });
    expect(ctrl.entries.map((e) => e.id)).toEqual([entry1.id]);
    expect(statusEl?.dataset.saveWarning).toBe('true');
    expect(exportBtn?.hidden).toBe(false);

    // Opening while still over quota retries save and retains warning.
    const attemptsBeforeOpen = writeAttempts;
    ctrl.setOpen(true);
    expect(writeAttempts).toBe(attemptsBeforeOpen + 1);
    expect(statusEl?.textContent).toBe(SAVE_WARNING_TEXT);
    expect(exportBtn?.hidden).toBe(false);

    // Cross-tab storage event with existing disk entry must merge without losing unsaved pinned state
    // and must trigger retry once quota clears.
    const remoteEntry = createJournalEntry({
      spec: openSpec,
      pos: { ts0: 0, s: 10, u: 0, h: 5 },
      mode: 'walk',
      note: 'Remote tab entry',
      worldName: openSpec.name,
      deepLinkUrl: 'https://arcward.app/dawn-arch',
      nowMs: 15_000,
      id: 'ej-remote-tab',
    });
    failWrites = false;
    rawMap.set(
      EXPEDITION_JOURNAL_STORAGE_KEY,
      JSON.stringify({ v: 1, rings: {}, entries: [remoteEntry] }),
    );
    for (const fn of winListeners.get('storage') ?? []) {
      fn({ key: EXPEDITION_JOURNAL_STORAGE_KEY, storageArea: quotaStorage });
    }

    // Recovered store has both entries (deduplicated) AND ring A's unsaved walk distance!
    const recoveredStore = loadJournalStore(quotaStorage);
    const ringAKey = ringJournalKey(cylSpec);
    expect(recoveredStore.rings[ringAKey]?.walkDistanceM).toBeGreaterThan(300);
    expect(recoveredStore.entries?.map((e) => e.id)).toEqual([entry1.id, 'ej-remote-tab']);
    expect(recoveredStore.entries?.find((e) => e.id === entry1.id)?.pinned).toBe(true);
    expect(statusEl?.dataset.saveWarning).toBeUndefined();
    expect(statusEl?.textContent).toBe(SAVE_RECOVERED_TEXT);
    expect(exportBtn?.hidden).toBe(true);

    // Redundant lifecycle events when clean must NOT issue extra writes.
    const attemptsClean = writeAttempts;
    docStub.visibilityState = 'hidden';
    for (const fn of docListeners.get('visibilitychange') ?? []) fn({ type: 'visibilitychange' });
    for (const fn of winListeners.get('focus') ?? []) fn({ type: 'focus' });
    for (const fn of winListeners.get('pagehide') ?? []) fn({ type: 'pagehide' });
    expect(writeAttempts).toBe(attemptsClean);

    // Once dirty again on quota failure, clipboard fallback works and focus/visibilitychange recovers.
    failWrites = true;
    const entry2 = ctrl.addEntry('Second failing save', 25_000);
    expect(entry2).not.toBeNull();
    if (!entry2) throw new Error('expected entry2');
    expect(statusEl?.dataset.saveWarning).toBe('true');
    expect(exportBtn?.hidden).toBe(false);

    winStub.URL = {} as unknown as typeof winStub.URL;
    exportBtn?.dispatch('click');
    await Promise.resolve();
    expect(copiedText).toContain('Second failing save');

    failWrites = false;
    docStub.visibilityState = 'visible';
    for (const fn of docListeners.get('visibilitychange') ?? []) fn({ type: 'visibilitychange' });
    expect(statusEl?.textContent).toBe(SAVE_RECOVERED_TEXT);
    expect(exportBtn?.hidden).toBe(true);
    const finalStore = loadJournalStore(quotaStorage);
    expect(finalStore.entries?.map((e) => e.id)).toEqual([entry2.id, entry1.id, 'ej-remote-tab']);

    ctrl.stop();
    expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(winListeners.get('focus')?.size ?? 0).toBe(0);
    expect(winListeners.get('pagehide')?.size ?? 0).toBe(0);
    expect(winListeners.get('storage')?.size ?? 0).toBe(0);
  });

  it('parses & deduplicates lore-clue recorded/discovered live-hook events cleanly (#5979)', () => {
    expect(JOURNAL_LIVE_EVENTS).toContain(JOURNAL_LORE_CLUE_EVENT);
    expect(JOURNAL_LIVE_EVENTS).toContain(JOURNAL_LORE_DISCOVERED_EVENT);

    const recorded = parseJournalLiveEvent(JOURNAL_LORE_CLUE_EVENT, {
      clueId: 'clue:r1:vault-2',
      targetLabel: 'Builder vault',
      clueText: 'Builder clue toward Vault (~420 m spinward)',
    });
    expect(recorded).toMatchObject({
      action: 'log',
      milestone: {
        category: 'M4',
        key: 'lore-clue:clue:r1:vault-2',
        note: 'Builder clue: Builder clue toward Vault (~420 m spinward)',
        oncePerRing: true,
      },
    });

    const discovered = parseJournalLiveEvent(JOURNAL_LORE_DISCOVERED_EVENT, {
      clueId: 'clue:r1:vault-2',
      targetLabel: 'Builder vault',
    });
    expect(discovered).toMatchObject({
      action: 'log',
      milestone: {
        category: 'M4',
        key: 'lore-discovered:clue:r1:vault-2',
        note: 'Builder site reached: Builder vault',
        oncePerRing: true,
      },
    });

    // Rejects prototype-polluted / missing clue payloads cleanly.
    const protoClue = Object.create({ clueId: 'c', targetLabel: 'vault' });
    expect(parseJournalLiveEvent(JOURNAL_LORE_CLUE_EVENT, protoClue)).toBeNull();
    expect(parseJournalLiveEvent(JOURNAL_LORE_DISCOVERED_EVENT, {})).toBeNull();

    // Deduplicates once per ring per clueId cleanly.
    const tracker = createJournalLiveEventTracker();
    expect(
      tracker.evaluate(
        JOURNAL_LORE_CLUE_EVENT,
        { clueId: 'c1', targetLabel: 'Vault', clueText: 'Toward Vault' },
        1_000,
      ),
    ).not.toBeNull();
    expect(
      tracker.evaluate(
        JOURNAL_LORE_CLUE_EVENT,
        { clueId: 'c1', targetLabel: 'Vault', clueText: 'Toward Vault' },
        99_000,
      ),
    ).toBeNull();
    expect(
      tracker.evaluate(
        JOURNAL_LORE_DISCOVERED_EVENT,
        { clueId: 'c1', targetLabel: 'Vault' },
        2_000,
      ),
    ).not.toBeNull();
    expect(
      tracker.evaluate(
        JOURNAL_LORE_DISCOVERED_EVENT,
        { clueId: 'c1', targetLabel: 'Vault' },
        99_000,
      ),
    ).toBeNull();
  });
});
