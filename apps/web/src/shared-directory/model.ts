// Pure data model, sanitization, URL safety, and privacy-first client for
// `?flags=shared-directory` — Shared-Worlds Active Directory (`GET /_/w/directory`).
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

export const SHARED_DIRECTORY_FLAG = 'shared-directory';
/** Collision-free shortcut (`Alt+Shift+7`) avoiding all occupied `Alt+Shift+A..Z`, `8`, and `9`. */
export const SHARED_DIRECTORY_HOTKEY_CODE = 'Digit7';
export const SHARED_DIRECTORY_ENDPOINT = '/_/w/directory';
export const DEFAULT_DIRECTORY_LIMIT = 20;
export const MAX_DIRECTORY_LIMIT = 50;
export const JOIN_WORLD_FLAGS = 'live-presence,explorer-avatars,shared-edits';

export interface SharedDirectoryEntry {
  readonly ringKey: string;
  readonly worldOpCount: number;
  readonly editOpCount: number;
  readonly regionCount: number;
  readonly lastActivityMs: number;
  readonly hasAgentActivity: boolean;
}

export type SharedDirectoryFetchResult =
  | { readonly ok: true; readonly entries: readonly SharedDirectoryEntry[] }
  | { readonly ok: false; readonly error: string; readonly status?: number };

export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  return pathname === '/w' || pathname.startsWith('/w/');
}

/** Sanitizes a ring slug into a URL-safe lowercase `[a-z0-9-]` token (1..64 chars), or `null`. */
export function sanitizeRingSlug(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/_+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleaned.length === 0 || cleaned.length > 64) return null;
  return cleaned;
}

/** Strict same-origin relative URL check rejecting protocol-relative `//`, schemes, and control chars. */
export function isSafeRelativeUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (!url.startsWith('/') || url.startsWith('//')) return false;
  if (url.includes('\\') || url.includes('\r') || url.includes('\n')) return false;
  const qIdx = url.indexOf('?');
  const pathPart = qIdx >= 0 ? url.slice(0, qIdx) : url;
  if (pathPart.includes(':')) return false;
  return true;
}

/** Builds a safe relative `/w/<ringKey>?flags=live-presence,explorer-avatars,shared-edits` URL. */
export function buildJoinSharedWorldUrl(rawRingKey: unknown): string | null {
  const slug = sanitizeRingSlug(rawRingKey);
  if (!slug) return null;
  const url = `/w/${slug}?flags=${JOIN_WORLD_FLAGS}`;
  return isSafeRelativeUrl(url) ? url : null;
}

function toNonNegInt(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 0;
  return Math.floor(v);
}

/** Parses `GET /_/w/directory` JSON payloads safely into deduplicated, activity-sorted entries. */
export function parseDirectoryResponse(payload: unknown): SharedDirectoryEntry[] {
  let rawList: unknown = null;
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    rawList = obj.worlds ?? obj.items ?? obj.rings ?? null;
  }
  if (!Array.isArray(rawList)) return [];

  const byKey = new Map<string, SharedDirectoryEntry>();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const slug = sanitizeRingSlug(rec.ringKey ?? rec.ring_key ?? rec.ring);
    if (!slug) continue;

    const rawMs = rec.lastActivityMs ?? rec.last_activity_ms ?? rec.lastActiveMs;
    let lastActivityMs = toNonNegInt(rawMs);
    if (lastActivityMs === 0 && typeof rec.lastActiveAt === 'string') {
      const parsed = Date.parse(rec.lastActiveAt);
      if (Number.isFinite(parsed) && parsed > 0) lastActivityMs = Math.floor(parsed);
    }

    const entry: SharedDirectoryEntry = {
      ringKey: slug,
      worldOpCount: toNonNegInt(rec.worldOpCount ?? rec.world_op_count),
      editOpCount: toNonNegInt(rec.editOpCount ?? rec.edit_op_count),
      regionCount: toNonNegInt(rec.regionCount ?? rec.region_count),
      lastActivityMs,
      hasAgentActivity: Boolean(rec.hasAgentActivity ?? rec.has_agent_activity),
    };

    const existing = byKey.get(slug);
    if (!existing || entry.lastActivityMs > existing.lastActivityMs) {
      byKey.set(slug, entry);
    }
  }

  return [...byKey.values()].sort(
    (a, b) =>
      b.lastActivityMs - a.lastActivityMs ||
      b.worldOpCount + b.editOpCount - (a.worldOpCount + a.editOpCount) ||
      a.ringKey.localeCompare(b.ringKey),
  );
}

export function formatRelativeActivity(lastActivityMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(lastActivityMs) || lastActivityMs <= 0) return 'recently';
  const deltaS = Math.max(0, Math.floor((nowMs - lastActivityMs) / 1000));
  if (deltaS < 60) return 'just now';
  if (deltaS < 3600) return `${Math.floor(deltaS / 60)}m ago`;
  if (deltaS < 86_400) return `${Math.floor(deltaS / 3600)}h ago`;
  return `${Math.floor(deltaS / 86_400)}d ago`;
}

export async function fetchSharedDirectory(
  opts: {
    readonly endpoint?: string;
    readonly limit?: number;
    readonly fetchFn?: typeof fetch;
    readonly signal?: AbortSignal;
  } = {},
): Promise<SharedDirectoryFetchResult> {
  const fetchFn = opts.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchFn) {
    return { ok: false, error: 'Network unavailable in this environment.' };
  }
  const base = opts.endpoint ?? SHARED_DIRECTORY_ENDPOINT;
  const limit = Math.max(
    1,
    Math.min(MAX_DIRECTORY_LIMIT, Math.floor(opts.limit ?? DEFAULT_DIRECTORY_LIMIT)),
  );
  const sep = base.includes('?') ? '&' : '?';
  const url = `${base}${sep}limit=${limit}`;

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: opts.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: `Directory unavailable (HTTP ${res.status}).`,
      };
    }
    const json: unknown = await res.json();
    return { ok: true, entries: parseDirectoryResponse(json) };
  } catch (err) {
    if (err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError') {
      return { ok: false, error: 'Request cancelled.' };
    }
    return { ok: false, error: 'Could not reach the shared-worlds directory.' };
  }
}

function isCleanViewActive(doc: Document | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-ui.aw-clean') != null;
  } catch {
    return false;
  }
}

export function shouldToggleSharedDirectoryKey(e: KeyboardEvent, doc?: Document): boolean {
  if (e.repeat || e.isComposing) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== SHARED_DIRECTORY_HOTKEY_CODE) return false;
  if (isEditableKeyTarget(e.target)) return false;
  if (doc && (hasOpenModalDialog(doc) || isCleanViewActive(doc))) return false;
  return true;
}
