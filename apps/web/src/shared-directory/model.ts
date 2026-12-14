// Pure data model, sanitization, URL safety, and privacy-first client for
// `?flags=shared-directory` — Shared-Worlds Active Directory (`GET /_/w/directory`).

export const SHARED_DIRECTORY_FLAG = 'shared-directory';
/** Collision-free shortcut (`Alt+Shift+7`) avoiding all occupied `Alt+Shift+A..Z`, `8`, and `9`. */
export const SHARED_DIRECTORY_HOTKEY_CODE = 'Digit7';
export const SHARED_DIRECTORY_ENDPOINT = '/_/w/directory';
export const DEFAULT_DIRECTORY_LIMIT = 20;
export const MAX_DIRECTORY_LIMIT = 50;
export const JOIN_WORLD_FLAGS = 'live-presence,explorer-avatars,shared-edits';

export type SharedDirectoryHabitatClass = 'Open Ring' | 'Island Three' | 'Deep Cylinder';
export type SharedDirectoryFilterId = 'all' | 'open-rings' | 'oneill-cylinders' | 'with-activity';

export const SHARED_DIRECTORY_FILTERS: readonly {
  readonly id: SharedDirectoryFilterId;
  readonly label: string;
}[] = [
  { id: 'all', label: 'All' },
  { id: 'open-rings', label: 'Open Rings' },
  { id: 'oneill-cylinders', label: "O'Neill Cylinders" },
  { id: 'with-activity', label: 'With Activity' },
];

export interface SharedDirectoryEntry {
  readonly ringKey: string;
  readonly canonicalRingKey?: string;
  readonly worldOpCount: number;
  readonly editOpCount: number;
  readonly regionCount: number;
  readonly lastActivityMs: number;
  readonly hasAgentActivity: boolean;
  readonly agentOpCount: number;
  readonly explorerCount: number;
  readonly habitatClass: SharedDirectoryHabitatClass;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly isCylinder: boolean;
}

const GENERATOR_LABELS: Readonly<Record<string, string>> = {
  'ring-v1': 'Standard Open Ring',
  'oneill-habitat-v1': "O'Neill Habitat",
  'topopolis-v1': 'Topopolis',
  'oneill-banded-v1': "O'Neill Island Three",
  'archipelago-v1': 'Archipelago',
  'canyon-rift-v1': 'Canyon Rift',
  'alpine-fjord-v1': 'Alpine Fjord',
  'terraced-garden-v1': 'Terraced Garden',
  'volcanic-caldera-v1': 'Volcanic Caldera',
  'coral-atoll-v1': 'Coral Atoll',
  'desert-dunes-v1': 'Desert Dunes',
  'glacial-icecap-v1': 'Glacial Icecap',
  'glacial-lagoons-v1': 'Glacial Lagoons',
  'karst-towers-v1': 'Karst Towers',
  'braided-delta-v1': 'Braided Delta',
  'fist-of-god-v1': 'Fist-of-God Spire',
  'mesa-buttes-v1': 'Mesa Buttes',
  'badlands-hoodoos-v1': 'Badlands Hoodoos',
  'basalt-columns-v1': 'Basalt Columns',
  'salt-flats-v1': 'Mirror Salt Flats',
  'cloud-forest-v1': 'Cloud Forest',
  'sea-stacks-v1': 'Sea Stacks',
  'limestone-cenotes-v1': 'Limestone Cenotes',
  'mangrove-deltas-v1': 'Mangrove Deltas',
  'obsidian-steppes-v1': 'Obsidian Steppes',
  'bioluminescent-fjords-v1': 'Bioluminescent Fjords',
  'redwood-calderas-v1': 'Redwood Calderas',
};

const GENERATOR_SLUGS: readonly { readonly token: string; readonly id: string }[] = [
  { token: 'oneill-banded', id: 'oneill-banded-v1' },
  { token: 'island-three-banded', id: 'oneill-banded-v1' },
  { token: 'oneill-habitat', id: 'oneill-habitat-v1' },
  { token: 'bioluminescent-fjord', id: 'bioluminescent-fjords-v1' },
  { token: 'bioluminescent', id: 'bioluminescent-fjords-v1' },
  { token: 'redwood-caldera', id: 'redwood-calderas-v1' },
  { token: 'redwood', id: 'redwood-calderas-v1' },
  { token: 'sea-stack', id: 'sea-stacks-v1' },
  { token: 'cenote', id: 'limestone-cenotes-v1' },
  { token: 'mangrove', id: 'mangrove-deltas-v1' },
  { token: 'obsidian', id: 'obsidian-steppes-v1' },
  { token: 'karst', id: 'karst-towers-v1' },
  { token: 'delta', id: 'braided-delta-v1' },
  { token: 'fjord', id: 'alpine-fjord-v1' },
  { token: 'canyon', id: 'canyon-rift-v1' },
  { token: 'atoll', id: 'coral-atoll-v1' },
  { token: 'caldera', id: 'volcanic-caldera-v1' },
  { token: 'dune', id: 'desert-dunes-v1' },
  { token: 'lagoon', id: 'glacial-lagoons-v1' },
  { token: 'glacial', id: 'glacial-icecap-v1' },
  { token: 'icecap', id: 'glacial-icecap-v1' },
  { token: 'terrace', id: 'terraced-garden-v1' },
  { token: 'archipelago', id: 'archipelago-v1' },
  { token: 'fist-of-god', id: 'fist-of-god-v1' },
  { token: 'fist', id: 'fist-of-god-v1' },
  { token: 'hoodoo', id: 'badlands-hoodoos-v1' },
  { token: 'badlands', id: 'badlands-hoodoos-v1' },
  { token: 'mesa', id: 'mesa-buttes-v1' },
  { token: 'basalt', id: 'basalt-columns-v1' },
  { token: 'salt', id: 'salt-flats-v1' },
  { token: 'tepui', id: 'cloud-forest-v1' },
  { token: 'cloud-forest', id: 'cloud-forest-v1' },
];

/** Prototype-safe check for whether `id` has a curated Shared Directory generator label. */
export function hasCuratedDirectoryGenerator(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const clean = id.trim().toLowerCase();
  if (!clean) return false;
  return Object.hasOwn(GENERATOR_LABELS, clean);
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` pairs for `3L+3W`), honoring explicit
 * Option A (`bands < 2` -> `0`) and defaulting omitted/non-finite `bands` on `ends === 'caps'` +
 * `oneill-banded-v1` to `3` pairs (`0` on open rings).
 */
export function resolveDirectoryOptionBBandPairs(
  spec:
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  const ends = typeof spec?.ends === 'string' ? spec.ends.trim().toLowerCase() : '';
  if (ends !== 'caps') return 0;
  const rawBands = spec?.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    const n = Math.floor(rawBands);
    if (n < 2) return 0;
    return n >= 4 && n % 2 === 0 ? n / 2 : n;
  }
  const gen = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

export function resolveDirectoryGeneratorLabel(rawId?: string | null): string {
  const clean = typeof rawId === 'string' && rawId.trim() ? rawId.trim().toLowerCase() : 'ring-v1';
  if (Object.hasOwn(GENERATOR_LABELS, clean)) {
    const known = GENERATOR_LABELS[clean];
    if (known) return known;
  }
  const readable = clean
    .replace(/-v\d+$/i, '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return readable || clean;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
  }
  return false;
}

function inferHabitatAndGenerator(
  slug: string,
  rec: Record<string, unknown>,
): {
  readonly habitatClass: SharedDirectoryHabitatClass;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly isCylinder: boolean;
} {
  const rawGen = own(rec, 'generator') ?? own(rec, 'generatorId') ?? own(rec, 'generator_id');
  const explicitGen =
    typeof rawGen === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/i.test(rawGen.trim())
      ? rawGen.trim().toLowerCase()
      : null;

  const rawEndsVal = own(rec, 'ends');
  const rawEnds = typeof rawEndsVal === 'string' ? rawEndsVal.trim().toLowerCase() : null;
  const rawBandsVal = own(rec, 'bands');
  const rawBands =
    typeof rawBandsVal === 'number' && Number.isFinite(rawBandsVal)
      ? Math.floor(rawBandsVal)
      : null;
  const rawRadiusM = own(rec, 'radiusM');
  const rawRadiusSnake = own(rec, 'radius_m');
  const rawRadius =
    typeof rawRadiusM === 'number' && Number.isFinite(rawRadiusM)
      ? rawRadiusM
      : typeof rawRadiusSnake === 'number' && Number.isFinite(rawRadiusSnake)
        ? rawRadiusSnake
        : null;
  const rawHab = own(rec, 'habitatClass') ?? own(rec, 'habitat_class');
  const explicitHab: SharedDirectoryHabitatClass | null =
    rawHab === 'Open Ring' || rawHab === 'Island Three' || rawHab === 'Deep Cylinder'
      ? rawHab
      : null;

  let isCylinder =
    rawEnds === 'caps' ||
    explicitHab === 'Island Three' ||
    explicitHab === 'Deep Cylinder' ||
    explicitGen === 'oneill-habitat-v1' ||
    explicitGen === 'oneill-banded-v1';

  let inferredGen = explicitGen;
  if (!inferredGen) {
    if (/(?:^|-)deep-cylinder(?:-|$)/.test(slug)) {
      isCylinder = true;
      inferredGen = 'oneill-habitat-v1';
    } else if (/(?:^|-)(?:island-three-banded|oneill-banded)(?:-|$)/.test(slug)) {
      isCylinder = true;
      inferredGen = 'oneill-banded-v1';
    } else if (/(?:^|-)(?:island-three|oneill|cylinder)(?:-|$)/.test(slug)) {
      isCylinder = true;
      inferredGen = slug.includes('banded') ? 'oneill-banded-v1' : 'oneill-habitat-v1';
    } else {
      const tokenHit = GENERATOR_SLUGS.find((t) => slug.includes(t.token));
      inferredGen = tokenHit ? tokenHit.id : 'ring-v1';
    }
  }

  let habitatClass: SharedDirectoryHabitatClass;
  if (explicitHab) {
    habitatClass = explicitHab;
  } else if (!isCylinder) {
    habitatClass = 'Open Ring';
  } else if (
    (rawBands !== null && rawBands > 1) ||
    inferredGen === 'oneill-banded-v1' ||
    slug.includes('island-three')
  ) {
    habitatClass = 'Island Three';
  } else if (
    (rawRadius !== null && rawRadius >= 6_000) ||
    /(?:^|-)deep-cylinder(?:-|$)/.test(slug)
  ) {
    habitatClass = 'Deep Cylinder';
  } else {
    habitatClass = 'Island Three';
  }

  return {
    habitatClass,
    generatorId: inferredGen,
    generatorLabel: resolveDirectoryGeneratorLabel(inferredGen),
    isCylinder: habitatClass !== 'Open Ring',
  };
}

/** Filters directory entries by category chip and case-insensitive search query. */
export function filterSharedDirectoryEntries(
  entries: readonly SharedDirectoryEntry[],
  opts: {
    readonly filter?: SharedDirectoryFilterId;
    readonly query?: string;
  } = {},
): SharedDirectoryEntry[] {
  if (!Array.isArray(entries)) return [];
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const filter = safeOpts.filter ?? 'all';
  const q = typeof safeOpts.query === 'string' ? safeOpts.query.trim().toLowerCase() : '';
  return entries.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    if (filter === 'open-rings' && entry.isCylinder) return false;
    if (filter === 'oneill-cylinders' && !entry.isCylinder) return false;
    if (filter === 'with-activity') {
      if (!entry.hasAgentActivity && entry.worldOpCount + entry.editOpCount <= 0) return false;
    }
    if (!q) return true;
    const haystack = [
      entry.ringKey,
      entry.habitatClass,
      entry.generatorId,
      entry.generatorLabel,
      entry.hasAgentActivity ? 'ai agent explorers' : '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/** Builds a safe 1-click `tools/mcp-explorer` CLI join command for a shared world. */
export function buildMcpJoinCliCommand(
  rawRingKey: unknown,
  rawOrigin?: string | null,
): string | null {
  const slug = sanitizeRingSlug(rawRingKey);
  if (!slug) return null;
  const trimmedOrigin = typeof rawOrigin === 'string' ? rawOrigin.trim().replace(/\/+$/, '') : '';
  const safeOrigin = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(trimmedOrigin)
    ? trimmedOrigin
    : 'https://arcward.app';
  return `node tools/mcp-explorer/src/cli.ts explore --url ${safeOrigin}/mcp --ring ${slug} --world-mode shared`;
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
  if (url.includes('\\') || hasControlChar(url)) return false;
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
    rawList = own(obj, 'worlds') ?? own(obj, 'items') ?? own(obj, 'rings') ?? null;
  }
  if (!Array.isArray(rawList)) return [];

  const maxItems = MAX_DIRECTORY_LIMIT * 4;
  const byKey = new Map<string, SharedDirectoryEntry>();
  for (let i = 0; i < rawList.length && byKey.size < maxItems; i++) {
    if (!Object.hasOwn(rawList, i)) continue;
    const item = rawList[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawKey = own(rec, 'ringKey') ?? own(rec, 'ring_key') ?? own(rec, 'ring');
    const canonicalRingKey =
      typeof rawKey === 'string' && /^[a-z0-9-]+:[0-9a-f]{16}:[0-9a-f]+$/i.test(rawKey.trim())
        ? rawKey.trim().toLowerCase()
        : undefined;
    const slug = sanitizeRingSlug(rawKey);
    if (!slug) continue;

    const rawMs =
      own(rec, 'lastActivityMs') ?? own(rec, 'last_activity_ms') ?? own(rec, 'lastActiveMs');
    let lastActivityMs = toNonNegInt(rawMs);
    const rawLastActiveAt = own(rec, 'lastActiveAt');
    if (lastActivityMs === 0 && typeof rawLastActiveAt === 'string') {
      const parsed = Date.parse(rawLastActiveAt);
      if (Number.isFinite(parsed) && parsed > 0) lastActivityMs = Math.floor(parsed);
    }

    const hab = inferHabitatAndGenerator(slug, rec);
    const agentOpCount = toNonNegInt(own(rec, 'agentOpCount') ?? own(rec, 'agent_op_count'));
    const explicitExplorers =
      own(rec, 'explorerCount') ??
      own(rec, 'explorer_count') ??
      own(rec, 'explorers') ??
      own(rec, 'activeExplorers') ??
      own(rec, 'active_explorers');
    const explorerCount =
      explicitExplorers !== undefined
        ? toNonNegInt(explicitExplorers)
        : toNonNegInt(own(rec, 'humanCount') ?? own(rec, 'human_count')) +
          toNonNegInt(own(rec, 'agentCount') ?? own(rec, 'agent_count'));
    const entry: SharedDirectoryEntry = {
      ringKey: slug,
      ...(canonicalRingKey ? { canonicalRingKey } : {}),
      worldOpCount: toNonNegInt(own(rec, 'worldOpCount') ?? own(rec, 'world_op_count')),
      editOpCount: toNonNegInt(own(rec, 'editOpCount') ?? own(rec, 'edit_op_count')),
      regionCount: toNonNegInt(own(rec, 'regionCount') ?? own(rec, 'region_count')),
      lastActivityMs,
      hasAgentActivity:
        Boolean(own(rec, 'hasAgentActivity') ?? own(rec, 'has_agent_activity')) || agentOpCount > 0,
      agentOpCount,
      explorerCount,
      habitatClass: hab.habitatClass,
      generatorId: hab.generatorId,
      generatorLabel: hab.generatorLabel,
      isCylinder: hab.isCylinder,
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
  if (!Number.isFinite(lastActivityMs) || lastActivityMs <= 0 || !Number.isFinite(nowMs)) {
    return 'recently';
  }
  const deltaS = Math.max(0, Math.floor((nowMs - lastActivityMs) / 1000));
  if (deltaS < 60) return 'just now';
  if (deltaS < 3600) return `${Math.floor(deltaS / 60)}m ago`;
  if (deltaS < 86_400) return `${Math.floor(deltaS / 3600)}h ago`;
  return `${Math.floor(deltaS / 86_400)}d ago`;
}

function normalizeDirectoryEndpoint(raw: unknown): string {
  if (typeof raw !== 'string') return SHARED_DIRECTORY_ENDPOINT;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return SHARED_DIRECTORY_ENDPOINT;
  if (isSafeRelativeUrl(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
  } catch {
    // Fall back to default same-origin endpoint.
  }
  return SHARED_DIRECTORY_ENDPOINT;
}

export async function fetchSharedDirectory(
  opts: {
    readonly endpoint?: string;
    readonly limit?: number;
    readonly fetchFn?: typeof fetch;
    readonly signal?: AbortSignal;
  } = {},
): Promise<SharedDirectoryFetchResult> {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const fetchFn =
    typeof safeOpts.fetchFn === 'function'
      ? safeOpts.fetchFn
      : typeof fetch === 'function'
        ? fetch
        : undefined;
  if (!fetchFn) {
    return { ok: false, error: 'Network unavailable in this environment.' };
  }
  const base = normalizeDirectoryEndpoint(safeOpts.endpoint);
  const rawLimit =
    typeof safeOpts.limit === 'number' && Number.isFinite(safeOpts.limit)
      ? safeOpts.limit
      : DEFAULT_DIRECTORY_LIMIT;
  const limit = Math.max(1, Math.min(MAX_DIRECTORY_LIMIT, Math.floor(rawLimit)));
  const sep = base.includes('?') ? '&' : '?';
  const url = `${base}${sep}limit=${limit}`;

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: safeOpts.signal,
    });
    if (!res.ok) {
      try {
        void res.body?.cancel?.().catch(() => {});
      } catch {
        // Ignore stream cancel errors.
      }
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

function isEditableNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    nodeType?: unknown;
    parentElement?: unknown;
    tagName?: unknown;
    isContentEditable?: unknown;
    contentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  if (el.nodeType === 3 && el.parentElement) {
    return isEditableNode(el.parentElement);
  }
  if (el.isContentEditable === true) return true;
  if (typeof el.contentEditable === 'string') {
    const mode = el.contentEditable.trim().toLowerCase();
    if (mode === '' || mode === 'true' || mode === 'plaintext-only') return true;
  }
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  }
  if (typeof el.getAttribute === 'function') {
    try {
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ce.trim().toLowerCase() !== 'false') return true;
      const role = el.getAttribute('role')?.trim().toLowerCase();
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    } catch {
      // Tolerate minimal or restricted stub nodes.
    }
  }
  return false;
}

export function isEditableSharedDirectoryTarget(e: KeyboardEvent, doc?: Document | null): boolean {
  if (isEditableNode(e?.target)) return true;
  if (typeof e?.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (isEditableNode(path[0])) return true;
      for (let i = 1; i < path.length; i++) {
        if (isEditableNode(path[i])) return true;
      }
    } catch {
      // Ignore composedPath failures.
    }
  }
  if (doc) {
    try {
      if (isEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore activeElement access errors.
    }
  }
  return false;
}

export function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors.
  }
  try {
    if (
      typeof doc.querySelector === 'function' &&
      (doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null)
    ) {
      return true;
    }
  } catch {
    // Ignore querySelector errors.
  }
  return false;
}

const MODAL_SELECTOR = 'dialog[open], [aria-modal="true"]:not([hidden])';

export function hasBlockingModalDialog(
  doc: Document | null | undefined,
  ownDialog?: Element | null,
): boolean {
  if (!doc) return false;
  if (ownDialog && typeof doc.querySelectorAll === 'function') {
    try {
      const matches = doc.querySelectorAll(MODAL_SELECTOR);
      for (let i = 0; i < matches.length; i++) {
        if (matches[i] !== ownDialog) return true;
      }
      return false;
    } catch {
      // Fall through to querySelector.
    }
  }
  if (typeof doc.querySelector === 'function') {
    try {
      const match = doc.querySelector(MODAL_SELECTOR);
      return match != null && match !== ownDialog;
    } catch {
      return false;
    }
  }
  return false;
}

export function shouldToggleSharedDirectoryKey(e: KeyboardEvent, doc?: Document | null): boolean {
  if (!e || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== SHARED_DIRECTORY_HOTKEY_CODE) return false;
  if (isEditableSharedDirectoryTarget(e, doc)) return false;
  if (doc && (hasBlockingModalDialog(doc) || isCleanViewActive(doc))) return false;
  return true;
}

export function shouldHandleSharedDirectoryEscape(
  e: KeyboardEvent,
  doc?: Document | null,
  ownDialog?: Element | null,
): boolean {
  if (!e || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== 'Escape' && e.key !== 'Escape') return false;
  if (isEditableSharedDirectoryTarget(e, doc)) return false;
  if (doc && (hasBlockingModalDialog(doc, ownDialog) || isCleanViewActive(doc))) return false;
  return true;
}
