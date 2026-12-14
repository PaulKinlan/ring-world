// Pure per-ring progress for the three-site Builder expedition (#5985): which sites of the
// current incident have been found, whether it is resolved, and which incidents were already
// rewarded. Order-free and idempotent, so any visit order, repeat visit or reload converges.
import type { RingPos } from '@arcward/core';
import { EXPEDITION_ROLES, type ExpeditionPlan, type ExpeditionRole } from '@arcward/worldgen';

/** Most resolved incident ids remembered per ring (oldest dropped first). */
const MAX_EXPEDITION_COMPLETED = 16;

export interface LoreExpeditionRecord {
  /** `ExpeditionPlan.incidentId`: stable for the ring and region. */
  readonly incidentId: string;
  /** A point inside the incident's region, so the plan can be rebuilt after a reload. */
  readonly anchor: RingPos;
  /** Roles found so far, in the order they were found. */
  readonly found: readonly ExpeditionRole[];
  readonly resolved: boolean;
  /** Incidents already resolved on this ring: each is rewarded once, ever. */
  readonly completed: readonly string[];
}

interface ExpeditionFindOutcome {
  readonly record: LoreExpeditionRecord;
  /** This visit found a site not found before. */
  readonly added: boolean;
  /** This visit completed the incident for the first time: grant the reward now, once. */
  readonly resolvedNow: boolean;
}

const ROLE_SET: ReadonlySet<string> = new Set(EXPEDITION_ROLES);

/**
 * Starts (or keeps) the record for `plan`. The same incident keeps its progress; a different one
 * starts fresh but remembers every incident already completed, and one completed before comes
 * back already resolved, so it can never pay out twice.
 */
export function beginExpedition(
  prev: LoreExpeditionRecord | null | undefined,
  plan: ExpeditionPlan,
  anchor: RingPos,
): LoreExpeditionRecord {
  if (prev && prev.incidentId === plan.incidentId) return prev;
  const completed = prev ? prev.completed.slice(-MAX_EXPEDITION_COMPLETED) : [];
  const done = completed.includes(plan.incidentId);
  return {
    incidentId: plan.incidentId,
    anchor: { ts0: anchor.ts0, s: anchor.s, u: anchor.u, h: anchor.h },
    found: done ? [...EXPEDITION_ROLES] : [],
    resolved: done,
    completed,
  };
}

/** Records reaching the site with `role`. Repeat visits change nothing. */
export function recordExpeditionFind(
  rec: LoreExpeditionRecord,
  role: ExpeditionRole,
): ExpeditionFindOutcome {
  if (!ROLE_SET.has(role) || rec.found.includes(role)) {
    return { record: rec, added: false, resolvedNow: false };
  }
  const found = [...rec.found, role];
  const complete = found.length === EXPEDITION_ROLES.length;
  const resolvedNow = complete && !rec.resolved && !rec.completed.includes(rec.incidentId);
  return {
    record: {
      ...rec,
      found,
      resolved: rec.resolved || complete,
      completed: resolvedNow
        ? [...rec.completed, rec.incidentId].slice(-MAX_EXPEDITION_COMPLETED)
        : rec.completed,
    },
    added: true,
    resolvedNow,
  };
}

function cleanId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < 128; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out.trim();
}

function cleanPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const read = (k: string): number => {
    const v = Object.hasOwn(rec, k) ? rec[k] : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN;
  };
  const pos = { ts0: read('ts0'), s: read('s'), u: read('u'), h: read('h') };
  return Number.isNaN(pos.ts0 + pos.s + pos.u + pos.h) ? null : pos;
}

/** Validates a stored record; anything malformed is dropped rather than trusted. */
export function sanitizeExpeditionRecord(raw: unknown): LoreExpeditionRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const incidentId = cleanId(Object.hasOwn(rec, 'incidentId') ? rec.incidentId : undefined);
  const anchor = cleanPos(Object.hasOwn(rec, 'anchor') ? rec.anchor : undefined);
  if (!incidentId.startsWith('exp:') || !anchor) return null;
  const found: ExpeditionRole[] = [];
  const rawFound = Object.hasOwn(rec, 'found') ? rec.found : undefined;
  if (Array.isArray(rawFound)) {
    for (let i = 0; i < rawFound.length && i < 8; i++) {
      const r = rawFound[i];
      if (typeof r === 'string' && ROLE_SET.has(r) && !found.includes(r as ExpeditionRole)) {
        found.push(r as ExpeditionRole);
      }
    }
  }
  const completed: string[] = [];
  const rawDone = Object.hasOwn(rec, 'completed') ? rec.completed : undefined;
  if (Array.isArray(rawDone)) {
    for (let i = 0; i < rawDone.length && i < MAX_EXPEDITION_COMPLETED * 2; i++) {
      const id = cleanId(rawDone[i]);
      if (id.startsWith('exp:') && !completed.includes(id)) completed.push(id);
    }
  }
  const complete = found.length === EXPEDITION_ROLES.length;
  const resolved = complete || completed.includes(incidentId);
  if (complete && !completed.includes(incidentId)) completed.push(incidentId);
  return {
    incidentId,
    anchor,
    found: resolved ? (complete ? found : [...EXPEDITION_ROLES]) : found,
    resolved,
    completed: completed.slice(-MAX_EXPEDITION_COMPLETED),
  };
}
