// Strict closed-schema input validation and hourly work-cap constants for shared repairs (#4937).
import { isRingFaultId, type RingFaultId } from '@arcward/core';

/** Maximum raw JSON payload bytes accepted on `POST /r/:ring/repairs/:fault/work`. */
export const RING_REPAIR_WORK_MAX_BODY_BYTES = 512;

/** Maximum work units a single `POST .../work` call may submit. */
export const MAX_WORK_PER_REQUEST = 24;

/** Maximum total work units one server-issued identity may contribute per rolling 60-minute window. */
export const MAX_WORK_PER_IDENTITY_PER_HOUR = 60;

/** Rolling cap window in milliseconds (1 hour). */
export const WORK_CAP_WINDOW_MS = 3_600_000;

export type WorkBodyParseResult =
  | { readonly ok: true; readonly amount: number }
  | {
      readonly ok: false;
      readonly code: 'invalid_json' | 'unexpected_field' | 'invalid_amount';
      readonly error: string;
    };

/**
 * Parses `POST /r/:ring/repairs/:fault/work` JSON payload.
 * Strictly closed schema: ONLY `{ amount: <integer 1..MAX_WORK_PER_REQUEST> }` is accepted;
 * any extra or free-text keys are refused with `unexpected_field`.
 */
export function parseWorkBody(rawText: string): WorkBodyParseResult {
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
    if (keys[i] !== 'amount') {
      return {
        ok: false,
        code: 'unexpected_field',
        error: `unexpected field "${keys[i]}" (only "amount" is accepted)`,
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
  return { ok: true, amount };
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
