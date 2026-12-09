// Deterministic Node tests for `?flags=expedition-journal` (#3540).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import expeditionJournalFlag, { EXPEDITION_JOURNAL_FLAG } from '../flags/expedition-journal.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachExpeditionJournal } from './boot.ts';
import {
  computeCylinderGravityG,
  createEmptyExpeditionRecord,
  EXPEDITION_JOURNAL_STORAGE_KEY,
  EXPEDITION_MILESTONES,
  formatDistanceMetric,
  formatDurationMetric,
  formatExpeditionTravelogue,
  isTwilightDayFraction,
  loadJournalStore,
  MAX_TELEPORT_STEP_M,
  mergeExpeditionRecords,
  ringJournalKey,
  saveJournalStore,
  shouldIgnoreExpeditionJournalHotkey,
  stepExpeditionRecord,
} from './model.ts';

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
});
