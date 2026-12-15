// Per-world Expedition Field Journal runtime, ring-change isolation, odometer stepping, and
// imperative entry APIs (docs/tasks/field-journal.md, #1109). Strictly O(1) zero-allocation
// when `?flags=field-journal` is absent.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKeyForSpec } from '../atlas/ring-key.ts';
import { ringNowS } from '../clock/clock.ts';
import type { World } from '../core/types.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import { FieldJournalLog } from './log.ts';
import { isJournalPosOnOptionBWindow } from './option-b.ts';
import {
  FIELD_JOURNAL_FLAG,
  type FieldJournalEntry,
  type FieldJournalQuery,
  type FieldJournalQueryResult,
  type FieldJournalSnapshot,
  type FieldJournalSummary,
  JOURNAL_TELEPORT_SKIP_M,
  type JournalFieldTag,
  type RecordJournalEntryOutcome,
  type RecordJournalEntryRequest,
} from './types.ts';

interface FieldJournalRuntime {
  log: FieldJournalLog | null;
  lastRing: RingSpec | null;
  hasLastPos: boolean;
  lastPos: RingPos;
}

const runtimes = new WeakMap<World, FieldJournalRuntime>();

/** True when `?flags=field-journal` is enabled for `world`. */
export function fieldJournalEnabled(
  world: { flags?: ReadonlySet<string> } | null | undefined,
): boolean {
  return Boolean(world?.flags?.has(FIELD_JOURNAL_FLAG));
}

function getOrCreateRuntime(world: World): FieldJournalRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      log: null,
      lastRing: null,
      hasLastPos: false,
      lastPos: { ts0: 0, s: 0, u: 0, h: 0 },
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function syncRing(rt: FieldJournalRuntime, ring: RingSpec): FieldJournalLog {
  if (rt.lastRing !== ring || rt.log === null) {
    rt.lastRing = ring;
    rt.log = new FieldJournalLog(ringKeyForSpec(ring), ring.circumferenceM);
    rt.hasLastPos = false;
  }
  return rt.log;
}

function copyPosInto(dst: RingPos, src: RingPos): void {
  dst.ts0 = src.ts0;
  dst.s = src.s;
  dst.u = src.u;
  dst.h = src.h;
}

function posClose(a: RingPos, b: RingPos, C: number): boolean {
  const ds = deltaPosS(a, b, C);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return (
    Number.isFinite(ds) &&
    Number.isFinite(du) &&
    Number.isFinite(dh) &&
    Math.abs(ds) <= 1e-4 &&
    Math.abs(du) <= 1e-4 &&
    Math.abs(dh) <= 1e-4
  );
}

/** Per-tick system hook (`order: 224`): O(1) zero-alloc no-op when flag is off. */
export function stepFieldJournal(world: World): void {
  if (!world?.flags?.has(FIELD_JOURNAL_FLAG)) {
    const existing = world ? runtimes.get(world) : undefined;
    if (existing) existing.hasLastPos = false;
    return;
  }
  const ring = world.ring;
  if (!ring) {
    const existing = runtimes.get(world);
    if (existing) {
      existing.hasLastPos = false;
      existing.lastRing = null;
      existing.log = null;
    }
    return;
  }
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || !(C > 0)) {
    const existing = runtimes.get(world);
    if (existing) existing.hasLastPos = false;
    return;
  }

  const rt = getOrCreateRuntime(world);
  const log = syncRing(rt, ring);
  const pos = world.view.pos;
  if (!isFiniteRingPos(pos)) {
    rt.hasLastPos = false;
    return;
  }

  if (!rt.hasLastPos) {
    copyPosInto(rt.lastPos, pos);
    rt.hasLastPos = true;
    return;
  }

  const prev = world.view.prev;
  // Detect explicit `teleport()` (which sets `view.prev === view.pos` away from `rt.lastPos`)
  // so short-range teleports <= JOURNAL_TELEPORT_SKIP_M never inflate the travel odometer.
  const teleported =
    isFiniteRingPos(prev) && posClose(pos, prev, C) && !posClose(rt.lastPos, prev, C);

  const ds = deltaPosS(rt.lastPos, pos, C);
  const du = pos.u - rt.lastPos.u;
  const dh = pos.h - rt.lastPos.h;
  const stepM = Math.hypot(ds, du, dh);
  copyPosInto(rt.lastPos, pos);

  if (!teleported && Number.isFinite(stepM) && stepM > 1e-4 && stepM <= JOURNAL_TELEPORT_SKIP_M) {
    log.addTravelDistanceM(stepM);
  }
}

/** Returns the active ring's `FieldJournalLog`, or `null` when the flag is off, no ring is loaded, or circumferenceM is invalid. */
export function getWorldFieldJournal(world: World): FieldJournalLog | null {
  if (
    !fieldJournalEnabled(world) ||
    !world.ring ||
    !Number.isFinite(world.ring.circumferenceM) ||
    world.ring.circumferenceM <= 0
  ) {
    return null;
  }
  return syncRing(getOrCreateRuntime(world), world.ring);
}

/** Records a structured journal entry on the active ring. */
export function recordWorldJournalEntry(
  world: World,
  req: Omit<RecordJournalEntryRequest, 'simTimeS'> & { readonly simTimeS?: number },
): RecordJournalEntryOutcome {
  const log = getWorldFieldJournal(world);
  if (!log) return { ok: false, reason: 'disabled' };
  if (!req || typeof req !== 'object') return { ok: false, reason: 'invalid-kind' };
  const outcome = log.recordEntry({
    ...req,
    simTimeS: req.simTimeS ?? ringNowS(world.clock),
  });
  if (outcome.ok) {
    obs.event('journal.entry.add', {
      kind: outcome.entry.kind,
      evicted: outcome.evictedId !== null,
    });
  }
  return outcome;
}

/** Records a deduplicated province discovery entry for `provinceId` on the active ring. */
export function recordWorldProvinceVisit(
  world: World,
  provinceId: number,
  pos: RingPos = world?.view?.pos,
  extra?: Omit<RecordJournalEntryRequest, 'kind' | 'provinceId' | 'pos' | 'simTimeS'>,
): RecordJournalEntryOutcome | null {
  const log = getWorldFieldJournal(world);
  if (!log || !world.ring) return null;
  // Option B transparent glass bays have no terrestrial provinces.
  if (isJournalPosOnOptionBWindow(world.ring, pos)) return null;
  const outcome = log.recordProvinceVisit(provinceId, pos, ringNowS(world.clock), extra);
  if (outcome?.ok) {
    obs.event('journal.entry.add', {
      kind: 'province',
      provinceId,
      evicted: outcome.evictedId !== null,
    });
  }
  return outcome;
}

export function toggleWorldJournalPin(world: World, id: string): FieldJournalEntry | null {
  const log = getWorldFieldJournal(world);
  return log ? log.togglePinned(id) : null;
}

export function setWorldJournalTags(
  world: World,
  id: string,
  tags: readonly JournalFieldTag[],
): FieldJournalEntry | null {
  const log = getWorldFieldJournal(world);
  return log ? log.setEntryTags(id, tags) : null;
}

export function removeWorldJournalEntry(world: World, id: string): boolean {
  const log = getWorldFieldJournal(world);
  if (!log) return false;
  const removed = log.removeEntry(id);
  if (removed) obs.event('journal.entry.remove', { id });
  return removed;
}

export function listWorldJournalEntries(
  world: World,
  filter?: FieldJournalQuery,
): readonly FieldJournalQueryResult[] {
  const log = getWorldFieldJournal(world);
  if (!log || !world.ring) return [];
  return log.queryEntries(filter, world.ring, world.view.pos);
}

export function getWorldJournalSummary(world: World): FieldJournalSummary | null {
  const log = getWorldFieldJournal(world);
  return log ? log.summary() : null;
}

export function exportWorldJournalSnapshot(world: World): FieldJournalSnapshot | null {
  const log = getWorldFieldJournal(world);
  return log ? log.exportSnapshot() : null;
}

export function importWorldJournalSnapshot(world: World, raw: unknown): boolean {
  const log = getWorldFieldJournal(world);
  if (!log) return false;
  const ok = log.importSnapshot(raw);
  if (ok) log.reanchorTimestamps(world.clock);
  else obs.event('journal.snapshot.rejected', { ringKey: log.ringKey });
  return ok;
}
