// Player reports (task launch-player-reports, #5898): what a player can report, and sending it.
// Pure logic with no DOM, so it is unit tested in Node. The panel is in `panel.ts`.
//
// Reportable things (design 22 "Moderation of shared worlds"):
// - a build part another player placed on this shared world (shared-edits `build/place` ops),
// - the nearest echo stone another player left,
// - the ring's own name, which anyone could have typed into a /w/<name> link.
import { stripBase } from '../base-path.ts';

export const PLAYER_REPORT_ENDPOINT = '/_/report';

const REPORT_KINDS = ['build', 'echo-stone', 'name'] as const;
type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORT_REASONS = [
  { value: 'offensive', label: 'Offensive or hateful' },
  { value: 'spam', label: 'Spam or advertising' },
  { value: 'griefing', label: 'Griefing or wrecking a place' },
  { value: 'other', label: 'Something else' },
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number]['value'];

/** Longest note, matching the server (`PLAYER_REPORT_NOTE_MAX`). */
export const REPORT_NOTE_MAX = 280;
/** How many recent builds by others the panel offers. */
export const MAX_BUILD_CANDIDATES = 12;

export interface ReportTarget {
  readonly kind: ReportKind;
  readonly ringKey: string;
  readonly targetId: string;
  /** Plain words for the player, never markup. */
  readonly label: string;
}

const RING_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,95}$/;
const TARGET_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;

/** Lower-cases and checks a ring key the way the server does, or returns null. */
export function normalizeRingKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return RING_KEY_RE.test(key) && !key.includes('..') ? key : null;
}

/** The ring name in a `/w/<name>` path (including under Vite `BASE_URL`), or null on any other page. */
export function ringKeyFromPathname(pathname: unknown): string | null {
  if (typeof pathname !== 'string') return null;
  const clean = stripBase(pathname.trim());
  if (!clean.startsWith('/w/')) return null;
  const seg = clean.slice(3).split('/')[0] ?? '';
  try {
    return normalizeRingKey(decodeURIComponent(seg));
  } catch {
    return null;
  }
}

export function isValidTarget(t: unknown): t is ReportTarget {
  if (!t || typeof t !== 'object') return false;
  const r = t as Record<string, unknown>;
  if (!(REPORT_KINDS as readonly unknown[]).includes(r.kind)) return false;
  if (normalizeRingKey(r.ringKey) !== r.ringKey) return false;
  if (typeof r.targetId !== 'string') return false;
  const idOk =
    r.kind === 'name' ? normalizeRingKey(r.targetId) === r.targetId : TARGET_ID_RE.test(r.targetId);
  return idOk && typeof r.label === 'string';
}

function partLabel(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return 'build part';
  const p = payload as Record<string, unknown>;
  const kind = typeof p.partKind === 'string' ? p.partKind : 'part';
  const mat = typeof p.material === 'string' ? p.material : '';
  return `${mat ? `${mat} ` : ''}${kind}`;
}

interface DeltaOp {
  readonly kind?: unknown;
  readonly action?: unknown;
  readonly entityId?: unknown;
  readonly authorId?: unknown;
  readonly authorKind?: unknown;
  readonly payload?: unknown;
}

/**
 * Remembers the reportable things the page has shown: recent builds by other players (from the
 * shared-edits delta events) and the nearest echo stone (from the echo-stones panel event).
 */
export class ReportCandidates {
  readonly #builds = new Map<string, ReportTarget>();
  #nearestStone: ReportTarget | null = null;
  #selfAuthorId = '';

  setSelfAuthorId(id: string): void {
    this.#selfAuthorId = typeof id === 'string' ? id : '';
  }

  /** Feed one `arcward:shared-edits-delta` event detail. */
  onSharedEditDelta(detail: unknown): void {
    if (!detail || typeof detail !== 'object') return;
    const d = detail as { reason?: unknown; ringKey?: unknown; op?: DeltaOp | null };
    const op = d.op;
    if (op?.kind !== 'build' || typeof op.entityId !== 'string') return;
    const ringKey = normalizeRingKey(d.ringKey);
    if (!ringKey || !TARGET_ID_RE.test(op.entityId)) return;
    const key = `${ringKey}\u0000${op.entityId}`;
    if (d.reason === 'rollback' || op.action === 'remove') {
      this.#builds.delete(key);
      return;
    }
    if (d.reason !== 'remote' || op.action !== 'place') return;
    if (typeof op.authorId === 'string' && op.authorId === this.#selfAuthorId) return;
    const who = op.authorKind === 'agent' ? 'an AI agent' : 'another explorer';
    this.#builds.delete(key);
    this.#builds.set(key, {
      kind: 'build',
      ringKey,
      targetId: op.entityId,
      label: `A ${partLabel(op.payload)} placed by ${who}`,
    });
    while (this.#builds.size > MAX_BUILD_CANDIDATES) {
      const oldest = this.#builds.keys().next().value;
      if (oldest === undefined) break;
      this.#builds.delete(oldest);
    }
  }

  /** Feed one `arcward:echo-stones` panel event detail, with the echo stones' ring key. */
  onEchoStones(detail: unknown, ringKey: string | null): void {
    if (!detail || typeof detail !== 'object') return;
    const nearest = (detail as { nearest?: unknown }).nearest;
    const ring = normalizeRingKey(ringKey);
    if (!nearest || typeof nearest !== 'object' || !ring) {
      if (nearest === null) this.#nearestStone = null;
      return;
    }
    const n = nearest as { id?: unknown; label?: unknown };
    // Ancient stones are generated by the ring, not written by a player: nothing to report.
    if (typeof n.id !== 'string' || n.id.startsWith('ancient:') || !TARGET_ID_RE.test(n.id)) {
      this.#nearestStone = null;
      return;
    }
    const words =
      typeof n.label === 'string' && n.label.trim() ? ` ("${n.label.trim().slice(0, 60)}")` : '';
    this.#nearestStone = {
      kind: 'echo-stone',
      ringKey: ring,
      targetId: n.id,
      label: `The nearest echo stone${words}`,
    };
  }

  /** Newest first: the nearest stone, recent builds, then the ring's name. */
  list(ringName: string | null): ReportTarget[] {
    const out: ReportTarget[] = [];
    if (this.#nearestStone) out.push(this.#nearestStone);
    out.push(...[...this.#builds.values()].reverse());
    const ring = normalizeRingKey(ringName);
    if (ring)
      out.push({
        kind: 'name',
        ringKey: ring,
        targetId: ring,
        label: `This world's name, "${ring}"`,
      });
    return out;
  }
}

export type ReportOutcome =
  | { readonly ok: true; readonly duplicate: boolean; readonly message: string }
  | { readonly ok: false; readonly message: string };

/** What the player is told after sending (docs/ops/moderation.md "What the player is told"). */
export const REPORT_SENT_MESSAGE =
  'Thanks. Your report went to the moderators, who review every one. You will not hear back, but anything that breaks the rules is removed for everyone.';
export const REPORT_DUPLICATE_MESSAGE =
  'You already reported this. One report is enough; the moderators have it.';

/** Sends one report. Never throws; the identity comes from the page's own cookie. */
export async function sendReport(
  target: ReportTarget,
  reason: ReportReason,
  note: string,
  fetchFn: typeof fetch,
  origin = '',
): Promise<ReportOutcome> {
  const cleanNote = note.replace(/\s+/g, ' ').trim().slice(0, REPORT_NOTE_MAX);
  let res: Response;
  try {
    res = await fetchFn(`${origin}${PLAYER_REPORT_ENDPOINT}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: target.kind,
        ringKey: target.ringKey,
        targetId: target.targetId,
        reason,
        ...(cleanNote ? { note: cleanNote } : {}),
      }),
    });
  } catch {
    return {
      ok: false,
      message: 'Could not reach the server. Check your connection and try again.',
    };
  }
  let body: { duplicate?: unknown } = {};
  try {
    body = (await res.json()) as { duplicate?: unknown };
  } catch {
    // Keep the status code's meaning below.
  }
  if (res.ok) {
    const duplicate = body.duplicate === true;
    return {
      ok: true,
      duplicate,
      message: duplicate ? REPORT_DUPLICATE_MESSAGE : REPORT_SENT_MESSAGE,
    };
  }
  if (res.status === 429) {
    return {
      ok: false,
      message: 'You have sent a lot of reports this hour. Please try again later.',
    };
  }
  if (res.status === 404) {
    return { ok: false, message: 'That is already gone.' };
  }
  return { ok: false, message: `The report could not be sent (error ${res.status}).` };
}
