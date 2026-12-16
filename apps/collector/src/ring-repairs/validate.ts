// Strict closed-schema input validation and hourly work-cap constants for shared repairs (#4937).
import {
  deltaPosS,
  isRingFaultId,
  type RingFault,
  type RingFaultId,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import { classifyFaultScale } from '@arcward/worldgen';
import type { ResolvedRingFaultCatalog } from './ring.ts';

interface StepTarget {
  catalog: ResolvedRingFaultCatalog;
  fault: RingFault;
}

// Mirrors web/ring-repairs/water-house.ts. Other light segments have no walls.
const waterHouseKeys = new Set([
  '1-dev:d1257431e23b586d:31e89f3b6ec5d7af',
  '1-dev:d1257431e23b586d:4905dbdbb0bf4874',
]);

// Check the claimed RingPos against generated geometry, never client distances or flags.
function validPosition(value: unknown, circumferenceM: number): value is RingPos {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4
  )
    return false;
  const pos = value as RingPos;
  if (
    !Number.isSafeInteger(pos.ts0) ||
    pos.ts0 < 0 ||
    pos.ts0 >= circumferenceM / TILE_BASE_M ||
    !Number.isFinite(pos.s) ||
    pos.s < 0 ||
    pos.s >= TILE_BASE_M ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  )
    return false;
  return true;
}

function atSite(pos: RingPos, { catalog, fault }: StepTarget): boolean {
  const { circumferenceM } = catalog.spec;
  const site = fault.site.pos;
  const ds = deltaPosS(site, pos, circumferenceM);
  const du = pos.u - site.u;
  const dh = Math.abs(pos.h - site.h);
  const radius = fault.site.radiusM ?? 40;
  if (Math.hypot(ds, du) > radius || dh > radius + 8) return false;
  if (fault.id !== 'ls-8' || !waterHouseKeys.has(catalog.ringKey)) return true;
  const inside = Math.abs(ds) < 3.1 && Math.abs(du) < 3.5 && dh <= 6;
  return !inside && Math.hypot(ds - 4.6, du) <= 18;
}

/** Maximum raw JSON payload bytes accepted on `POST /r/:ring/repairs/:fault/work`. */
export const RING_REPAIR_WORK_MAX_BODY_BYTES = 512;

/** Maximum work units a single `POST .../work` call may submit. */
export const MAX_WORK_PER_REQUEST = 24;

/** Maximum total work units one server-issued identity may contribute per rolling 60-minute window. */
export const MAX_WORK_PER_IDENTITY_PER_HOUR = 60;

/** Rolling cap window in milliseconds (1 hour). */
export const WORK_CAP_WINDOW_MS = 3_600_000;

export type WorkBodyParseResult =
  | {
      readonly ok: true;
      readonly amount: number;
      readonly clientOpId: string | null;
      readonly expectedWork: number | null;
    }
  | {
      readonly ok: false;
      readonly code:
        | 'invalid_json'
        | 'unexpected_field'
        | 'invalid_amount'
        | 'invalid_op'
        | 'invalid_step'
        | 'outside_site';
      readonly error: string;
    };

/** Legacy named v1 accepts amount + optional op id. Shared steps require all four fields. */
export function parseWorkBody(rawText: string, target: StepTarget | null): WorkBodyParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, code: 'invalid_json', error: 'body must be valid JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'invalid_json', error: 'body must be a JSON object' };
  }
  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (
      key !== 'amount' &&
      key !== 'clientOpId' &&
      !(target && (key === 'playerPos' || key === 'stepIndex'))
    ) {
      return {
        ok: false,
        code: 'unexpected_field',
        error: `unexpected field "${key}"`,
      };
    }
  }
  const amount = obj.amount;
  if (
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    amount > MAX_WORK_PER_REQUEST
  ) {
    return {
      ok: false,
      code: 'invalid_amount',
      error: `amount must be an integer in [1, ${MAX_WORK_PER_REQUEST}]`,
    };
  }
  const id = obj.clientOpId;
  if (!target && id === undefined)
    return { ok: true, amount, clientOpId: null, expectedWork: null };
  if (typeof id !== 'string' || !/^[A-Za-z0-9_:-]{1,64}$/.test(id))
    return { ok: false, code: 'invalid_op', error: 'invalid clientOpId' };
  if (!target) return { ok: true, amount, clientOpId: id, expectedWork: null };
  // The ordinal selects the sim action (for ls-8: isolate, replace, rebalance, restore).
  const needed = target.fault.workNeeded;
  const scale = classifyFaultScale(needed);
  const units = scale === 'solo' ? 4 : scale === 'party' ? 8 : 12;
  const index = obj.stepIndex;
  if (
    typeof index !== 'number' ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index * units >= needed ||
    (amount !== units && amount !== Math.min(units, needed - index * units))
  )
    return { ok: false, code: 'invalid_step', error: 'invalid step index or work amount' };
  if (!validPosition(obj.playerPos, target.catalog.spec.circumferenceM))
    return { ok: false, code: 'invalid_step', error: 'invalid playerPos' };
  if (!atSite(obj.playerPos, target))
    return { ok: false, code: 'outside_site', error: 'position outside repair threshold' };
  // A full final action charges only the remaining work (3, not 4, for ls-8).
  return {
    ok: true,
    amount: Math.min(amount, needed - index * units),
    clientOpId: id,
    expectedWork: index * units,
  };
}

/** Validates a URL fault segment against `@arcward/core`'s `RingFaultId` format. */
export function parseFaultIdSegment(raw: string): RingFaultId | null {
  return isRingFaultId(raw) ? raw : null;
}

/** Parses an optional non-negative integer cursor (`?sinceSeq=` or `Last-Event-ID`). */
export function parseSinceSeq(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return 0;
  if (!/^(0|[1-9]\d{0,12})$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
