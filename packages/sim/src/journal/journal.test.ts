import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { createWorld, teleport } from '../core/world.ts';
import {
  glyphDecodeProgress,
  isValidJournalBuilderGlyph,
  isValidJournalEntryKind,
  isValidJournalFieldTag,
  JOURNAL_ENTRY_KIND_META,
  sanitizeJournalSectorCode,
  sanitizeJournalTags,
} from './catalog.ts';
import { FieldJournalLog } from './log.ts';
import {
  isJournalPosOnOptionBWindow,
  JOURNAL_OPTION_B_WINDOW_MARGIN,
  normaliseJournalPosSafe,
  resolveJournalOptionBBandPairs,
  snapJournalPosToLandStripInto,
  wrapJournalAbsS,
} from './option-b.ts';
import {
  exportWorldJournalSnapshot,
  fieldJournalEnabled,
  getWorldFieldJournal,
  getWorldJournalSummary,
  importWorldJournalSnapshot,
  listWorldJournalEntries,
  recordWorldJournalEntry,
  recordWorldProvinceVisit,
  removeWorldJournalEntry,
  setWorldJournalTags,
  stepFieldJournal,
  toggleWorldJournalPin,
} from './state.ts';
import {
  FIELD_JOURNAL_FLAG,
  FIELD_JOURNAL_SNAPSHOT_VERSION,
  JOURNAL_BUILDER_GLYPHS,
  JOURNAL_ENTRY_KINDS,
  JOURNAL_FIELD_TAGS,
  JOURNAL_GLYPH_DECODE_THRESHOLD,
  MAX_JOURNAL_ENTRIES_PER_RING,
  MAX_JOURNAL_TAGS_PER_ENTRY,
} from './types.ts';

const TEST_RING_KEY = 'ring-test-journal-01' as RingKey;
const CIRC_M = 262_144; // 4096 tiles * 64 m

function makeRing(seed = 1): RingSpec {
  return {
    name: `journal-ring-${seed}`,
    seed,
    ringClass: 'bishop',
    radiusM: CIRC_M / (2 * Math.PI),
    circumferenceM: CIRC_M,
    widthM: 20_000,
    rimWallHeightM: 40_000,
    gravityG: 1,
    spinMps: 3_131,
    starClass: 'G',
    dayNight: { kind: 'squares', count: 20, periodS: 86_400 },
    atmosphere: { density: 1, scaleHeightM: 8_500 },
    condition: 'weathered',
  } as unknown as RingSpec;
}

function makeWorld(ring: RingSpec, flags: readonly string[] = []) {
  const world = createWorld(flags);
  world.ring = ring;
  return world;
}

function pos(ts0: number, s: number, u = 0, h = 10): RingPos {
  return { ts0, s, u, h };
}

describe('packages/sim/src/journal (#1109)', () => {
  it('enforces closed catalogs and rejects prototype pollution and arbitrary free text', () => {
    for (const k of JOURNAL_ENTRY_KINDS) expect(isValidJournalEntryKind(k)).toBe(true);
    expect(JOURNAL_ENTRY_KIND_META.map((m) => m.id)).toEqual([...JOURNAL_ENTRY_KINDS]);
    expect(JOURNAL_ENTRY_KIND_META.find((m) => m.id === 'lap')?.label).toBe('Lap');
    expect(JOURNAL_ENTRY_KIND_META.find((m) => m.id === 'journey')?.label).toBe('Journey');
    for (const t of JOURNAL_FIELD_TAGS) expect(isValidJournalFieldTag(t)).toBe(true);
    for (const g of JOURNAL_BUILDER_GLYPHS) expect(isValidJournalBuilderGlyph(g)).toBe(true);

    for (const bad of ['__proto__', 'constructor', 'toString', 'free-text note', '', null, 42]) {
      expect(isValidJournalEntryKind(bad)).toBe(false);
      expect(isValidJournalFieldTag(bad)).toBe(false);
      expect(isValidJournalBuilderGlyph(bad)).toBe(false);
    }

    expect(sanitizeJournalSectorCode('tavu-mirel')).toBe('tavu-mirel');
    expect(sanitizeJournalSectorCode('TAVU-MIREL')).toBe('tavu-mirel');
    expect(sanitizeJournalSectorCode('tavu/evil')).toBe('');
    expect(sanitizeJournalSectorCode('tavu--mirel')).toBe('');
    expect(sanitizeJournalSectorCode('a'.repeat(41))).toBe('');

    const tags = sanitizeJournalTags([
      'vista',
      'vista',
      '__proto__',
      'water-source',
      'shelter',
      'cavern',
      'hazard',
    ]);
    expect(tags).toEqual(['vista', 'water-source', 'shelter', 'cavern']);
    expect(tags.length).toBe(MAX_JOURNAL_TAGS_PER_ENTRY);

    expect(glyphDecodeProgress(0)).toBe(0);
    expect(glyphDecodeProgress(Number.NaN)).toBe(0);
    expect(glyphDecodeProgress(1)).toBeCloseTo(1 / JOURNAL_GLYPH_DECODE_THRESHOLD, 6);
    expect(glyphDecodeProgress(JOURNAL_GLYPH_DECODE_THRESHOLD + 5)).toBe(1);
  });

  it('records entries, deduplicates province visits, tracks builder glyph decoding, and queries across s=0 seam', () => {
    const log = new FieldJournalLog(TEST_RING_KEY, CIRC_M);

    const p1 = log.recordProvinceVisit(7, pos(0, 12, 100, 25), 10, {
      sectorCode: 'tavu-mirel',
      tags: ['vista'],
    });
    expect(p1?.ok).toBe(true);
    expect(log.recordProvinceVisit(7, pos(0, 15, 100, 25), 12)).toBeNull();

    // Place a marking just before the s = 0 seam (tile 4095, s = 54 -> 10 m before s = 0)
    // and a landmark far away at tile 500.
    const nearSeam = log.recordEntry({
      kind: 'marking',
      pos: pos(CIRC_M / TILE_BASE_M - 1, 54, 0, 10),
      glyph: 'station',
      tags: ['glyph-sighting', 'builder-ruin'],
      simTimeS: 20,
    });
    expect(nearSeam.ok).toBe(true);

    const farLandmark = log.recordEntry({
      kind: 'landmark',
      pos: pos(500, 0, 0, 10),
      glyph: 'station',
      tags: ['builder-ruin'],
      simTimeS: 25,
    });
    expect(farLandmark.ok).toBe(true);

    const thirdStation = log.recordEntry({
      kind: 'survey',
      pos: pos(0, 18, 0, 10),
      glyph: 'station',
      distanceM: 420,
      simTimeS: 30,
    });
    expect(thirdStation.ok).toBe(true);

    const summary = log.summary();
    expect(summary.totalEntries).toBe(4);
    expect(summary.visitedProvinceCount).toBe(1);
    expect(summary.visitedProvinces).toEqual([7]);
    expect(summary.glyphSightings.station).toBe(3);
    expect(summary.decodedGlyphCount).toBe(1);

    // Query nearest from (ts0 = 0, s = 2, u = 0, h = 10): seam-wrapped entry is only 12 m away!
    const nearest = log.queryEntries(
      { sort: 'nearest', maxDistM: 50 },
      { circumferenceM: CIRC_M },
      pos(0, 2, 0, 10),
    );
    expect(nearest.length).toBe(2);
    expect(nearest[0]?.entry.kind).toBe('marking');
    expect(nearest[0]?.distanceM).toBeCloseTo(12, 6);
    expect(nearest[1]?.entry.kind).toBe('survey');
    expect(nearest[1]?.distanceM).toBeCloseTo(16, 6);

    // Pin toggle, tag update, and removal.
    if (thirdStation.ok) {
      const pinned = log.togglePinned(thirdStation.entry.id);
      expect(pinned?.pinned).toBe(true);
      const retagged = log.setEntryTags(thirdStation.entry.id, ['rim-view', 'high-ridge']);
      expect(retagged?.tags).toEqual(['rim-view', 'high-ridge']);
      expect(log.queryEntries({ pinnedOnly: true }).length).toBe(1);
      expect(log.removeEntry(thirdStation.entry.id)).toBe(true);
      expect(log.removeEntry(thirdStation.entry.id)).toBe(false);
    }
  });

  it('preserves pinned entries on capacity eviction and rejects snapshots atomically on corruption', () => {
    const log = new FieldJournalLog(TEST_RING_KEY, CIRC_M);

    const pinnedFirst = log.recordEntry({
      kind: 'postcard',
      pos: pos(1, 5, 0, 12),
      pinned: true,
      simTimeS: 1,
    });
    expect(pinnedFirst.ok).toBe(true);

    const unpinnedSecond = log.recordEntry({
      kind: 'survey',
      pos: pos(2, 5, 0, 12),
      pinned: false,
      simTimeS: 2,
    });
    expect(unpinnedSecond.ok).toBe(true);

    for (let i = 2; i < MAX_JOURNAL_ENTRIES_PER_RING; i++) {
      const r = log.recordEntry({ kind: 'survey', pos: pos(i, 1, 0, 10), simTimeS: i + 1 });
      expect(r.ok).toBe(true);
    }
    expect(log.size).toBe(MAX_JOURNAL_ENTRIES_PER_RING);

    // Next insert must evict the oldest UNPINNED entry (`unpinnedSecond`), keeping `pinnedFirst`.
    const overflow = log.recordEntry({
      kind: 'cairn',
      pos: pos(10, 0, 0, 10),
      simTimeS: 999,
    });
    expect(overflow.ok).toBe(true);
    if (overflow.ok && unpinnedSecond.ok && pinnedFirst.ok) {
      expect(overflow.evictedId).toBe(unpinnedSecond.entry.id);
      expect(log.get(pinnedFirst.entry.id)).toBeDefined();
      expect(log.get(unpinnedSecond.entry.id)).toBeUndefined();
    }

    // Valid snapshot round-trip.
    const snap = log.exportSnapshot();
    const copy = new FieldJournalLog(TEST_RING_KEY, CIRC_M);
    expect(copy.importSnapshot(structuredClone(snap))).toBe(true);
    expect(copy.size).toBe(log.size);
    expect(copy.nextSeq).toBe(log.nextSeq);

    // Corrupt snapshots fail atomically without mutating live log.
    const beforeCount = copy.size;
    expect(copy.importSnapshot(null)).toBe(false);
    expect(copy.importSnapshot({ ...snap, version: 99 })).toBe(false);
    expect(copy.importSnapshot({ ...snap, ringKey: 'wrong-ring' })).toBe(false);
    expect(copy.importSnapshot({ ...snap, distanceTraveledM: Number.NaN })).toBe(false);
    expect(
      copy.importSnapshot({
        ...snap,
        entries: [{ ...snap.entries[0], kind: 'free-text' }],
      }),
    ).toBe(false);
    expect(
      copy.importSnapshot({
        ...snap,
        entries: [{ ...snap.entries[0], pos: { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 0 } }],
      }),
    ).toBe(false);
    expect(copy.size).toBe(beforeCount);
    expect(snap.version).toBe(FIELD_JOURNAL_SNAPSHOT_VERSION);
  });

  it('stays strictly inert when ?flags=field-journal is off and isolates per-ring state + odometer teleports', () => {
    const ringA = makeRing(1);
    const ringB = makeRing(2);

    const worldOff = makeWorld(ringA);
    expect(fieldJournalEnabled(worldOff)).toBe(false);
    expect(getWorldFieldJournal(worldOff)).toBeNull();
    expect(recordWorldJournalEntry(worldOff, { kind: 'survey', pos: pos(0, 0) })).toEqual({
      ok: false,
      reason: 'disabled',
    });
    stepFieldJournal(worldOff);
    expect(getWorldJournalSummary(worldOff)).toBeNull();

    const worldOn = makeWorld(ringA, [FIELD_JOURNAL_FLAG]);
    expect(fieldJournalEnabled(worldOn)).toBe(true);

    // Walk 12 m along +s -> counted; teleport 2000 m -> ignored by odometer!
    worldOn.view.pos = pos(0, 0, 0, 10);
    stepFieldJournal(worldOn);
    worldOn.view.pos = pos(0, 12, 0, 10);
    stepFieldJournal(worldOn);
    worldOn.view.pos = pos(40, 0, 0, 10);
    stepFieldJournal(worldOn);

    const sumA = getWorldJournalSummary(worldOn);
    expect(sumA?.distanceTraveledM).toBeCloseTo(12, 6);

    const visit = recordWorldProvinceVisit(worldOn, 3, pos(0, 12, 0, 10), { tags: ['vista'] });
    expect(visit?.ok).toBe(true);
    const rec = recordWorldJournalEntry(worldOn, {
      kind: 'postcard',
      pos: pos(0, 12, 0, 10),
      glyph: 'water',
    });
    expect(rec.ok).toBe(true);
    if (rec.ok) {
      expect(toggleWorldJournalPin(worldOn, rec.entry.id)?.pinned).toBe(true);
      expect(setWorldJournalTags(worldOn, rec.entry.id, ['rim-view'])?.tags).toEqual(['rim-view']);
      expect(listWorldJournalEntries(worldOn, { kind: 'postcard' }).length).toBe(1);
    }

    const snapA = exportWorldJournalSnapshot(worldOn);
    expect(snapA).not.toBeNull();

    // Hot-swap ring resets active journal cleanly and rejects ringA snapshot on ringB.
    worldOn.ring = ringB;
    expect(getWorldJournalSummary(worldOn)?.totalEntries).toBe(0);
    expect(importWorldJournalSnapshot(worldOn, snapA)).toBe(false);

    // Swap back to ringA and re-import cleanly.
    worldOn.ring = ringA;
    expect(importWorldJournalSnapshot(worldOn, snapA)).toBe(true);
    expect(getWorldJournalSummary(worldOn)?.totalEntries).toBe(2);
    if (rec.ok) {
      expect(removeWorldJournalEntry(worldOn, rec.entry.id)).toBe(true);
    }
  });

  it('meets < 0.005 ms idle and < 0.05 ms active (512 entries) CPU budgets via measureBudget', async () => {
    const ring = makeRing(9);
    const worldOff = makeWorld(ring);
    const worldOn = makeWorld(ring, [FIELD_JOURNAL_FLAG]);
    for (let i = 0; i < MAX_JOURNAL_ENTRIES_PER_RING; i++) {
      recordWorldJournalEntry(worldOn, { kind: 'survey', pos: pos(i, 4, 0, 10), simTimeS: i });
    }

    const N = 2_000;
    const idle = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepFieldJournal(worldOff);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const active = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          worldOn.view.pos.s = (i % 60) + 0.5;
          stepFieldJournal(worldOn);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    const idlePerTickMs = idle.normalisedMs / N;
    const activePerTickMs = active.normalisedMs / N;
    console.log(
      `[field-journal] idle=${(idlePerTickMs * 1000).toFixed(3)} us/tick, active(512)=${(activePerTickMs * 1000).toFixed(3)} us/tick (factor=${idle.runnerFactor.toFixed(2)})`,
    );

    // Real budgets: idle < 0.005 ms, active < 0.05 ms (10x CI guard per AGENTS.md rule 9).
    expect(idlePerTickMs).toBeLessThan(0.05);
    expect(activePerTickMs).toBeLessThan(0.5);
  });

  it('excludes short-range teleports from odometer, recovers from non-finite pos, resets across flag-disable/ring-clear & hardens importSnapshot (#1641)', () => {
    const ring = makeRing(11);
    const w = makeWorld(ring, [FIELD_JOURNAL_FLAG]);
    teleport(w, pos(0, 0, 0, 10), [0, 0]);
    stepFieldJournal(w);

    // 1. Short-range explicit teleport (200 m <= 500 m) must NOT inflate odometer.
    teleport(w, pos(3, 8, 0, 10), [0, 0]); // 200 m away
    stepFieldJournal(w);
    expect(getWorldJournalSummary(w)?.distanceTraveledM).toBe(0);

    // Normal walking after teleport still counts cleanly.
    w.view.prev = { ...w.view.pos };
    w.view.pos = pos(3, 18, 0, 10); // +10 m walk
    stepFieldJournal(w);
    expect(getWorldJournalSummary(w)?.distanceTraveledM).toBeCloseTo(10, 6);

    // 2. Transient non-finite view.pos must not poison rt.lastPos or corrupt odometer.
    w.view.pos = pos(0, Number.NaN, 0, 10);
    stepFieldJournal(w);
    w.view.prev = pos(3, 18, 0, 10);
    w.view.pos = pos(3, 28, 0, 10); // re-anchors cleanly without dropping subsequent steps
    stepFieldJournal(w);
    w.view.prev = { ...w.view.pos };
    w.view.pos = pos(3, 38, 0, 10); // +10 m walk
    stepFieldJournal(w);
    expect(getWorldJournalSummary(w)?.distanceTraveledM).toBeCloseTo(20, 6);

    // 3. Disabling flag -> moving 150 m -> re-enabling flag must NOT add a phantom jump.
    (w.flags as Set<string>).delete(FIELD_JOURNAL_FLAG);
    stepFieldJournal(w);
    w.view.prev = { ...w.view.pos };
    w.view.pos = pos(5, 60, 0, 10);
    (w.flags as Set<string>).add(FIELD_JOURNAL_FLAG);
    stepFieldJournal(w);
    expect(getWorldJournalSummary(w)?.distanceTraveledM).toBeCloseTo(20, 6);

    // Clearing world.ring = null and re-attaching the same RingSpec resets stale log cleanly.
    recordWorldJournalEntry(w, { kind: 'survey', pos: pos(0, 5, 0, 10) });
    expect(getWorldJournalSummary(w)?.totalEntries).toBe(1);
    w.ring = null;
    stepFieldJournal(w);
    w.ring = ring;
    expect(getWorldJournalSummary(w)?.totalEntries).toBe(0);
    expect(getWorldJournalSummary(w)?.distanceTraveledM).toBe(0);

    // 4. importSnapshot rejects MAX_SAFE_INTEGER seq/nextSeq overflow and non-boolean pinned.
    const log = new FieldJournalLog(TEST_RING_KEY, CIRC_M);
    log.recordEntry({ kind: 'survey', pos: pos(0, 1, 0, 10), simTimeS: 5 });
    const baseSnap = log.exportSnapshot();
    const copy = new FieldJournalLog(TEST_RING_KEY, CIRC_M);
    expect(copy.importSnapshot({ ...baseSnap, nextSeq: Number.MAX_SAFE_INTEGER })).toBe(false);
    expect(
      copy.importSnapshot({
        ...baseSnap,
        entries: [{ ...baseSnap.entries[0], seq: Number.MAX_SAFE_INTEGER }],
      }),
    ).toBe(false);
    expect(
      copy.importSnapshot({
        ...baseSnap,
        entries: [{ ...baseSnap.entries[0], pinned: 'false' as unknown as boolean }],
      }),
    ).toBe(false);
    expect(copy.size).toBe(0);

    // 5. Outputs from list()/get()/queryEntries()/recordEntry() are isolated clones; prototype IDs, arrays, huge tag lists, and degenerate rings are rejected cleanly.
    const added = log.recordEntry({
      kind: 'survey',
      pos: pos(0, 2, 0, 10),
      simTimeS: 6,
      tags: ['water-source'],
    });
    expect(added.ok).toBe(true);
    if (added.ok) {
      added.entry.pos.s = 9999;
      (added.entry.tags as string[]).push('hazard');
    }
    const listed = log.list();
    expect(listed).toHaveLength(2);
    expect(listed[1]?.pos.s).toBeCloseTo(2, 6);
    expect(listed[1]?.tags).toEqual(['water-source']);
    (listed as unknown[]).push({ bad: true });
    expect(log.list()).toHaveLength(2);
    const queried = log.queryEntries({}, { circumferenceM: 0 }, pos(0, 2, 0, 10));
    expect(queried).toHaveLength(2);

    expect(copy.importSnapshot([])).toBe(false);
    expect(
      copy.importSnapshot({
        ...baseSnap,
        entries: [{ ...baseSnap.entries[0], id: '__proto__' }],
      }),
    ).toBe(false);
    expect(
      copy.importSnapshot({
        ...baseSnap,
        entries: [{ ...baseSnap.entries[0], seq: Number.MAX_SAFE_INTEGER - 1 }],
      }),
    ).toBe(false);
    expect(
      copy.importSnapshot({
        ...baseSnap,
        entries: [{ ...baseSnap.entries[0], tags: new Array(65).fill('water-source') }],
      }),
    ).toBe(false);

    const wDegen = makeWorld({ ...ring, circumferenceM: 0 }, [FIELD_JOURNAL_FLAG]);
    expect(getWorldJournalSummary(wDegen)).toBeNull();
  });

  it('excludes Option B glass bays from province visits, snaps land strips, blocks prototype authors/control-char IDs & inherited snapshot props', () => {
    const base = makeRing(77);
    const optionB: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const optionBOdd: RingSpec = { ...optionB, bands: 3 };
    const optionBDefaulted: RingSpec = { ...optionB, bands: undefined };
    const optionBNaN: RingSpec = { ...optionB, bands: Number.NaN };
    const optionA: RingSpec = { ...optionB, bands: 1, generator: 'oneill-banded-v1' };

    expect(resolveJournalOptionBBandPairs(optionB)).toBe(3);
    expect(resolveJournalOptionBBandPairs(optionBOdd)).toBe(3);
    expect(resolveJournalOptionBBandPairs(optionBDefaulted)).toBe(3);
    expect(resolveJournalOptionBBandPairs(optionBNaN)).toBe(3);
    expect(resolveJournalOptionBBandPairs(optionA)).toBe(0);
    expect(resolveJournalOptionBBandPairs(base)).toBe(0);
    expect(resolveJournalOptionBBandPairs(null)).toBe(0);

    const C = optionB.circumferenceM;
    const periodM = C / 3;
    const landAbsS = periodM * 0.25;
    const glassAbsS = periodM * 0.75;
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / TILE_BASE_M),
      s: landAbsS % TILE_BASE_M,
      u: 0,
      h: 12,
    };
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / TILE_BASE_M),
      s: glassAbsS % TILE_BASE_M,
      u: 0,
      h: 12,
    };

    expect(isJournalPosOnOptionBWindow(optionB, landPos, JOURNAL_OPTION_B_WINDOW_MARGIN)).toBe(
      false,
    );
    expect(isJournalPosOnOptionBWindow(optionB, glassPos)).toBe(true);
    expect(isJournalPosOnOptionBWindow(optionA, glassPos)).toBe(false);

    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(snapJournalPosToLandStripInto(optionB, glassPos, snapped)).toBe(true);
    expect(isJournalPosOnOptionBWindow(optionB, snapped, JOURNAL_OPTION_B_WINDOW_MARGIN)).toBe(
      false,
    );
    expect(snapJournalPosToLandStripInto(optionB, landPos, snapped)).toBe(false);

    // 1. recordWorldProvinceVisit skips Option B glass bays and logs solid land strips normally.
    const world = makeWorld(optionB, [FIELD_JOURNAL_FLAG]);
    expect(recordWorldProvinceVisit(world, 7, glassPos)).toBeNull();
    expect(getWorldFieldJournal(world)?.hasVisitedProvince(7)).toBe(false);
    const landOutcome = recordWorldProvinceVisit(world, 7, landPos);
    expect(landOutcome?.ok).toBe(true);
    expect(getWorldFieldJournal(world)?.hasVisitedProvince(7)).toBe(true);

    // 2. Prototype-key authors sanitize to 'local', nullish req/filter/world never throw.
    const protoOutcome = recordWorldJournalEntry(world, {
      kind: 'survey',
      pos: landPos,
      author: '__proto__',
    });
    expect(protoOutcome.ok).toBe(true);
    if (protoOutcome.ok) expect(protoOutcome.entry.author).toBe('local');
    const ctorOutcome = recordWorldJournalEntry(world, {
      kind: 'survey',
      pos: landPos,
      author: 'Constructor',
    });
    expect(ctorOutcome.ok).toBe(true);
    if (ctorOutcome.ok) expect(ctorOutcome.entry.author).toBe('local');
    expect(
      recordWorldJournalEntry(
        world,
        null as unknown as Parameters<typeof recordWorldJournalEntry>[1],
      ).ok,
    ).toBe(false);
    expect(getWorldFieldJournal(world)?.queryEntries(null)).toHaveLength(3);
    expect(fieldJournalEnabled(null)).toBe(false);
    expect(() => stepFieldJournal(null as unknown as ReturnType<typeof createWorld>)).not.toThrow();

    // 3. Snapshot import rejects control-char entry IDs and inherited prototype envelope/entry props.
    const log = getWorldFieldJournal(world);
    if (!log) throw new Error('expected active journal log');
    const snap = log.exportSnapshot();
    const copy = new FieldJournalLog(log.ringKey, C);
    const lapEntry = copy.recordEntry({
      kind: 'lap',
      pos: landPos,
      distanceM: C,
      simTimeS: 600,
      pinned: true,
    });
    expect(lapEntry.ok).toBe(true);
    expect(copy.summary().countsByKind.lap).toBe(1);
    const journeyEntry = copy.recordEntry({
      kind: 'journey',
      pos: landPos,
      elevationM: 12,
      simTimeS: 650,
      pinned: true,
    });
    expect(journeyEntry.ok).toBe(true);
    expect(copy.summary().countsByKind.journey).toBe(1);
    expect(
      copy.importSnapshot({
        ...snap,
        entries: [{ ...snap.entries[0], id: 'j-bad\u0007id' }],
      }),
    ).toBe(false);

    // A snapshot carrying a valid `lap` and `journey` entry round-trips intact (#4964, #5115).
    const lapSnap = copy.exportSnapshot();
    const lapCopy = new FieldJournalLog(log.ringKey, C);
    expect(lapCopy.importSnapshot(structuredClone(lapSnap))).toBe(true);
    expect(lapCopy.summary().countsByKind.lap).toBe(1);
    expect(lapCopy.summary().countsByKind.journey).toBe(1);
    const inheritedSnap = Object.create(snap) as unknown;
    expect(copy.importSnapshot(inheritedSnap)).toBe(false);
    const inheritedEntry = Object.create(snap.entries[0] ?? null) as unknown;
    expect(copy.importSnapshot({ ...snap, entries: [inheritedEntry] })).toBe(false);

    // 4. Overflow-safe wrap preserves exact sub-metre Option B wrap on huge safe-integer ts0.
    const tilesPerRing = Math.round(C / TILE_BASE_M);
    const hugeLand: RingPos = {
      ts0: landPos.ts0 + tilesPerRing * 1_000_000,
      s: landPos.s,
      u: 0,
      h: 12,
    };
    expect(Math.abs(wrapJournalAbsS(hugeLand, C) - landAbsS)).toBeLessThan(1e-6);
    const norm = normaliseJournalPosSafe(hugeLand, C);
    expect(isJournalPosOnOptionBWindow(optionB, norm)).toBe(false);
  });
});
