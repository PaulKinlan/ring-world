// Pure M4 Shared Worlds `/w/` <-> Solo `/r/` URL switching, 1-click `/w/` invite builder,
// and live Human + AI Agent co-explorer roster formatter for `?flags=live-presence`.
// Zero DOM construction and zero heavy package imports.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { stripBase, withBase } from '../base-path.ts';
import type { RemoteExplorerActor } from './client.ts';
import type { PresenceActorKind, PresenceEmote, PresenceMoveMode } from './wire.ts';

export type WorldModeTarget = 'shared' | 'solo';
export type PresenceStripSurface =
  | 'open-ring'
  | 'option-a-cylinder'
  | 'land-strip'
  | 'window-strip';

export interface PresenceHabitatSpec {
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
  readonly circumferenceM?: number;
}

export interface PresenceStripClassification {
  readonly surface: PresenceStripSurface;
  readonly onWindow: boolean;
  readonly stripIndex: number;
  readonly pairCount: number;
  readonly badgeLabel: string | null;
}

/**
 * Resolves O'Neill Option B Land/Window pair count (`3` for `3L+3W`), normalizing even
 * (`bands: 6`), odd (`bands: 3`), and defaulted `generator: 'oneill-banded-v1'` (when
 * `bands` is omitted). Returns `0` for Open Rings and Option A continuous cylinders.
 */
export function resolvePresenceOptionBPairCount(
  spec: Pick<PresenceHabitatSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, n / 2) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Classifies whether a live explorer coordinate `pos` lies on an Open Ring, Option A
 * cylinder, Option B Land Strip, or Option B Glass Window Strip using multi-tile wrap-safe `absS`.
 */
export function classifyPresenceOneillStrip(
  pos: Readonly<RingPos> | null | undefined,
  spec: PresenceHabitatSpec | null | undefined,
): PresenceStripClassification {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') {
    return { surface: 'open-ring', onWindow: false, stripIndex: 0, pairCount: 0, badgeLabel: null };
  }
  const pairCount = resolvePresenceOptionBPairCount(spec);
  if (pairCount <= 0) {
    return {
      surface: 'option-a-cylinder',
      onWindow: false,
      stripIndex: 0,
      pairCount: 0,
      badgeLabel: 'Option A Cylinder',
    };
  }
  const circ = spec.circumferenceM ?? 0;
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circ) ||
    circ <= 0
  ) {
    return {
      surface: 'land-strip',
      onWindow: false,
      stripIndex: 1,
      pairCount,
      badgeLabel: `Land Strip 1/${pairCount} (${pairCount}L+${pairCount}W)`,
    };
  }
  const stripCount = pairCount * 2;
  const tilesPerRing = circ / TILE_BASE_M;
  const safeTs0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(safeTs0, tilesPerRing) : 0;
  const wrappedS = floorMod(wrappedTs0 * TILE_BASE_M + floorMod(safeS, circ), circ);
  const stripIdx = floorMod(
    Math.floor(((Number.isFinite(wrappedS) ? wrappedS : 0) / circ) * stripCount),
    stripCount,
  );
  const onWindow = stripIdx % 2 === 1;
  const stripIndex = Math.floor(stripIdx / 2) + 1;
  return {
    surface: onWindow ? 'window-strip' : 'land-strip',
    onWindow,
    stripIndex,
    pairCount,
    badgeLabel: onWindow
      ? `Window Strip ${stripIndex}/${pairCount} (${pairCount}L+${pairCount}W)`
      : `Land Strip ${stripIndex}/${pairCount} (${pairCount}L+${pairCount}W)`,
  };
}

export const SHARED_WORLD_COEXPLORE_FLAGS = [
  'live-presence',
  'explorer-avatars',
  'shared-edits',
  'shared-world-sync',
] as const;

const VALID_RING_SLUG_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const STRICT_CLI_RING_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const STRICT_GENERATOR_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/i;
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export interface WorldModeToggleInput {
  readonly pathname?: string | null;
  readonly search?: string | null;
  readonly hash?: string | null;
  readonly ringKey?: string | null;
  readonly targetMode: WorldModeTarget;
}

export interface SharedInviteUrlInput {
  readonly origin?: string | null;
  readonly pathname?: string | null;
  readonly search?: string | null;
  readonly hash?: string | null;
  readonly ringKey?: string | null;
}

export interface CoExplorerRosterEntry {
  readonly id: string;
  readonly entityId: number;
  readonly actorKind: PresenceActorKind;
  readonly displayName: string;
  readonly mode: PresenceMoveMode;
  readonly modeLabel: string;
  readonly emote: PresenceEmote;
  readonly distanceM: number;
  readonly distanceLabel: string;
  readonly bearingDeg: number;
  readonly cardinal: string;
  readonly regionLabel: string;
  readonly freshnessLabel: string;
  readonly stripSurface?: PresenceStripSurface;
  readonly onOptionBWindow?: boolean;
}

function sanitizeOrigin(rawOrigin: string | undefined | null): string {
  if (typeof rawOrigin === 'string') {
    const trimmed = rawOrigin.trim().replace(/\/+$/, '');
    if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(trimmed) && !trimmed.includes('..')) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return parsed.origin;
        }
      } catch {
        // Fall through to default origin.
      }
    }
  }
  return 'https://arcward.app';
}

/** Extracts a safe canonical ring slug from pathname (`/r/<slug>` or `/w/<slug>`) or fallback `ringKey`. */
export function resolveWorldRingSlug(
  pathname: string | undefined | null,
  fallbackRingKey?: string | null,
): string | null {
  if (typeof pathname === 'string') {
    const clean = stripBase(pathname.trim());
    const m = /^\/(?:r|w)\/([^/?#]+)/i.exec(clean);
    if (m?.[1]) {
      let decoded = m[1];
      try {
        decoded = decodeURIComponent(m[1]);
      } catch {
        return null;
      }
      const trimmed = decoded.trim();
      if (VALID_RING_SLUG_RE.test(trimmed)) return trimmed;
    }
  }
  if (typeof fallbackRingKey === 'string') {
    const trimmed = fallbackRingKey.trim();
    if (VALID_RING_SLUG_RE.test(trimmed)) return trimmed;
  }
  return null;
}

const SAFE_COORD_SEGMENT_RE = /^(?:-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?|[a-z0-9][a-z0-9._,-]{0,47})$/i;

function extractSafeCoordinateTail(pathname: string | undefined | null): string {
  if (typeof pathname !== 'string') return '';
  const cleanPath = stripBase(pathname.trim().split(/[?#]/, 1)[0] ?? '');
  const m = /^\/(?:r|w)\/[^/]+(\/.*)$/i.exec(cleanPath);
  if (!m?.[1]) return '';
  const rawSegments = m[1].split('/').filter((s) => s.length > 0);
  if (rawSegments.length === 0 || rawSegments.length > 2) return '';
  const normalized: string[] = [];
  for (const seg of rawSegments) {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return '';
    }
    const trimmed = decoded.trim();
    if (
      !trimmed ||
      trimmed.length > 48 ||
      trimmed === '.' ||
      trimmed === '..' ||
      trimmed.includes('..') ||
      trimmed.includes('--')
    ) {
      return '';
    }
    if (!SAFE_COORD_SEGMENT_RE.test(trimmed)) return '';
    // Keep commas unencoded in canonical `/w/<ring>/<sector>/<x>,<y>` links.
    normalized.push(encodeURIComponent(trimmed).replace(/%2C/gi, ','));
  }
  return normalized.length > 0 ? `/${normalized.join('/')}` : '';
}

export function isSafeRelativeWorldUrl(url: string): boolean {
  if (
    typeof url !== 'string' ||
    url.startsWith('//') ||
    url.includes('..') ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reject C0/DEL/C1 control characters and backslashes.
    /[\u0000-\u001f\u007f-\u009f\\]/.test(url)
  ) {
    return false;
  }
  const qIdx = url.search(/[?#]/);
  const rawPath = qIdx >= 0 ? url.slice(0, qIdx) : url;
  const tail = qIdx >= 0 ? url.slice(qIdx) : '';
  return (
    /^\/(?:r|w)\/[a-z0-9%._:-]+(?:\/[a-z0-9%._,-]+){0,2}$/i.test(stripBase(rawPath)) &&
    (tail === '' || /^[?#]/.test(tail))
  );
}

/**
 * Builds a safe same-origin relative URL toggling between Solo `/r/<slug>` and Shared `/w/<slug>`,
 * preserving optional `/<sector>/<x>,<y>` coordinate segments, world geometry/generator query
 * params (`ends`, `bands`, `gen`, `cylinder`, `t`, `look`), and camera `#hash`.
 * Switching to `'shared'` merges M4 co-exploration flags cleanly.
 */
export function buildWorldModeToggleUrl(input: Readonly<WorldModeToggleInput>): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const slug = resolveWorldRingSlug(input.pathname, input.ringKey);
  if (!slug) return null;
  const coordTail = extractSafeCoordinateTail(input.pathname);

  const params = new URLSearchParams(typeof input.search === 'string' ? input.search : '');
  const existingFlags = (params.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter((f) => f.length > 0);
  const flagSet = new Set(existingFlags);

  if (input.targetMode === 'shared') {
    for (const f of SHARED_WORLD_COEXPLORE_FLAGS) flagSet.add(f);
    // A shared world keeps real time for everyone, so its links carry none.
    params.delete('t');
  }

  if (flagSet.size > 0) {
    params.set('flags', [...flagSet].join(','));
  }

  const prefix = input.targetMode === 'shared' ? '/w/' : '/r/';
  const qs = params.toString();
  const hash =
    typeof input.hash === 'string' &&
    input.hash.startsWith('#') &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reject C0/DEL/C1 control characters in URL hash.
    !/[\u0000-\u001f\u007f-\u009f]/.test(input.hash)
      ? input.hash
      : '';
  const url = withBase(
    `${prefix}${encodeURIComponent(slug)}${coordTail}${qs ? `?${qs}` : ''}${hash}`,
  );
  return isSafeRelativeWorldUrl(url) ? url : null;
}

/** Builds a copy-ready full `https://<origin>/w/<slug>?...` invite link for humans & AI agents. */
export function buildSharedWorldInviteUrl(input: Readonly<SharedInviteUrlInput>): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const rel = buildWorldModeToggleUrl({
    pathname: input.pathname,
    search: input.search,
    hash: input.hash,
    ringKey: input.ringKey,
    targetMode: 'shared',
  });
  if (!rel) return null;
  // These are on in every shared world, so the link a friend sees can stay short.
  const url = new URL(rel, sanitizeOrigin(input.origin));
  const flags = (url.searchParams.get('flags') ?? '')
    .split(',')
    .filter((f) => f && !(SHARED_WORLD_COEXPLORE_FLAGS as readonly string[]).includes(f));
  if (flags.length > 0) url.searchParams.set('flags', flags.join(','));
  else url.searchParams.delete('flags');
  return url.href;
}

/**
 * Returns true strictly for safe single-segment ring slugs with no path traversal (`..`),
 * no colon (`:`), and no shell metacharacters.
 */
export function isStrictCliRingKey(raw: string | undefined | null): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes(':')) return false;
  return STRICT_CLI_RING_KEY_RE.test(trimmed);
}

/**
 * Resolves a strict-validated ring key for CLI/MCP `/w/<ringKey>` join commands.
 * Rejects any pathname segment containing `..` or `:` without silently falling back.
 */
export function resolveStrictCliRingKey(
  pathname: string | undefined | null,
  fallbackRingName?: string | null,
): string | null {
  if (typeof pathname === 'string') {
    const clean = stripBase(pathname.trim());
    const m = /^\/(?:r|w)\/([^/?#]+)/i.exec(clean);
    if (m?.[1]) {
      let decoded = m[1];
      try {
        decoded = decodeURIComponent(m[1]);
      } catch {
        return null;
      }
      const trimmed = decoded.trim();
      return isStrictCliRingKey(trimmed) ? trimmed.toLowerCase() : null;
    }
  }
  if (typeof fallbackRingName === 'string') {
    const trimmed = fallbackRingName.trim();
    return isStrictCliRingKey(trimmed) ? trimmed.toLowerCase() : null;
  }
  return null;
}

export interface AgentCliJoinInput {
  readonly origin?: string | null;
  readonly pathname?: string | null;
  readonly search?: string | null;
  readonly ringName?: string | null;
  readonly ends?: string | null;
  readonly bands?: number | null;
  readonly generator?: string | null;
}

/**
 * Builds a copy-ready, strict-ring-key-validated (`no .. or :`) `tools/mcp-explorer` CLI join
 * command targeting the active `/w/<ringKey>` world via `${origin}/mcp`.
 */
export function buildAgentCliJoinCommand(input: Readonly<AgentCliJoinInput>): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const slug = resolveStrictCliRingKey(input.pathname, input.ringName);
  if (!slug) return null;

  const origin = sanitizeOrigin(input.origin);
  const params = new URLSearchParams(typeof input.search === 'string' ? input.search : '');
  const rawGen = (input.generator ?? params.get('gen') ?? '').trim().toLowerCase();
  const safeGen =
    rawGen && rawGen !== 'ring-v1' && STRICT_GENERATOR_ID_RE.test(rawGen) ? rawGen : null;
  const rawEnds = (input.ends ?? params.get('ends') ?? '').trim().toLowerCase();
  const isCaps = rawEnds === 'caps';
  const paramBands = Number(params.get('bands'));
  const explicitBands =
    typeof input.bands === 'number' && Number.isFinite(input.bands)
      ? Math.max(1, Math.min(12, Math.floor(input.bands)))
      : Number.isFinite(paramBands) && paramBands >= 1
        ? Math.max(1, Math.min(12, Math.floor(paramBands)))
        : undefined;
  const optionBPairs = isCaps
    ? resolvePresenceOptionBPairCount({
        ends: 'caps',
        bands: explicitBands,
        generator: safeGen ?? undefined,
      })
    : 0;
  const rawBands = isCaps ? (optionBPairs > 0 ? optionBPairs * 2 : (explicitBands ?? 1)) : 1;

  const parts = [
    'node tools/mcp-explorer/src/cli.ts explore',
    `--url ${origin}/mcp`,
    `--ring ${slug}`,
    '--agent explorer',
    '--steps 6',
    '--leave-beacon',
  ];
  if (safeGen) parts.push(`--generator ${safeGen}`);
  if (isCaps) {
    parts.push('--ends caps', `--bands ${rawBands}`);
    if (rawBands >= 2) parts.push('--avoid-windows');
  }
  return parts.join(' ');
}

export function formatDistanceCompact(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '0 m';
  if (distanceM < 1_000) return `${Math.round(distanceM)} m`;
  return `${(distanceM / 1_000).toFixed(1)} km`;
}

export function formatMoveModeLabel(mode: PresenceMoveMode): string {
  switch (mode) {
    case 'walk':
      return 'Walking';
    case 'glide':
      return 'Gliding';
    case 'fly':
      return 'Flying';
    case 'flycycle':
      return 'Flycycle';
    case 'ship':
      return 'Starship';
  }
}

function cardinalFromDeg(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % CARDINALS.length;
  return CARDINALS[idx] ?? 'N';
}

function formatFreshness(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 1_500) return 'live';
  return `${Math.max(1, Math.round(ageMs / 1_000))}s ago`;
}

function safeCoExplorerDeltaS(
  from: Readonly<RingPos>,
  to: Readonly<RingPos>,
  circumferenceM: number,
): number {
  const rawDs = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(rawDs)) return rawDs === 0 ? 0 : rawDs;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrapAbs = (pos: Readonly<RingPos>): number => {
    const safeTs0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
    const safeS = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
    const wrappedTs0 =
      Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(safeTs0, tilesPerRing) : 0;
    const total = wrappedTs0 * TILE_BASE_M + floorMod(safeS, circumferenceM);
    return Number.isFinite(total) ? floorMod(total, circumferenceM) : 0;
  };
  let diff = wrapAbs(to) - wrapAbs(from);
  const half = circumferenceM * 0.5;
  if (diff > half) diff -= circumferenceM;
  if (diff < -half) diff += circumferenceM;
  return Number.isFinite(diff) ? (diff === 0 ? 0 : diff) : 0;
}

/**
 * Formats live remote Human & AI Agent actors into a deterministic, nearest-first co-explorer
 * roster with wrap-safe distance, compass bearing, movement mode, and region coordinates.
 */
export function formatCoExplorerRoster(
  actors: readonly RemoteExplorerActor[],
  localPos: Readonly<RingPos> | null,
  circumferenceM: number,
  nowMs: number,
  habitatSpec?: PresenceHabitatSpec | null,
): readonly CoExplorerRosterEntry[] {
  if (!Array.isArray(actors)) return [];
  const safeLocal =
    localPos && typeof localPos === 'object' && !Array.isArray(localPos) ? localPos : null;
  const safeHabitat =
    habitatSpec && typeof habitatSpec === 'object' && !Array.isArray(habitatSpec)
      ? habitatSpec
      : null;
  const entries: CoExplorerRosterEntry[] = [];
  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i];
    if (
      !actor ||
      typeof actor !== 'object' ||
      !actor.pos ||
      typeof actor.pos !== 'object' ||
      Array.isArray(actor.pos)
    ) {
      continue;
    }
    let ds = 0;
    let du = 0;
    let dh = 0;
    if (safeLocal) {
      if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
        ds = safeCoExplorerDeltaS(safeLocal, actor.pos, circumferenceM);
      } else {
        const rawDs =
          ((Number.isFinite(actor.pos.ts0) ? actor.pos.ts0 : 0) -
            (Number.isFinite(safeLocal.ts0) ? safeLocal.ts0 : 0)) *
            TILE_BASE_M +
          ((Number.isFinite(actor.pos.s) ? actor.pos.s : 0) -
            (Number.isFinite(safeLocal.s) ? safeLocal.s : 0));
        ds = Number.isFinite(rawDs) ? rawDs : 0;
      }
      const rawDu =
        (Number.isFinite(actor.pos.u) ? actor.pos.u : 0) -
        (Number.isFinite(safeLocal.u) ? safeLocal.u : 0);
      const rawDh =
        (Number.isFinite(actor.pos.h) ? actor.pos.h : 0) -
        (Number.isFinite(safeLocal.h) ? safeLocal.h : 0);
      du = Number.isFinite(rawDu) ? rawDu : 0;
      dh = Number.isFinite(rawDh) ? rawDh : 0;
    }
    const rawDist = safeLocal ? Math.hypot(ds, du, dh) : 0;
    const distanceM = Number.isFinite(rawDist) ? rawDist : 0;
    const roundedDist = Math.round(distanceM);
    const rawDeg = safeLocal ? (Math.atan2(du, ds) * 180) / Math.PI : 0;
    const rawBearing = Number.isFinite(rawDeg) ? Math.round(((rawDeg % 360) + 360) % 360) % 360 : 0;
    const bearingDeg = rawBearing === 0 ? 0 : rawBearing;
    const strip = safeHabitat
      ? classifyPresenceOneillStrip(actor.pos, {
          ...safeHabitat,
          circumferenceM: safeHabitat.circumferenceM ?? circumferenceM,
        })
      : null;

    entries.push({
      id: `${actor.actorKind}:${actor.entityId}`,
      entityId: actor.entityId,
      actorKind: actor.actorKind,
      displayName:
        actor.actorKind === 'agent' ? `AI Agent #${actor.entityId}` : `Explorer #${actor.entityId}`,
      mode: actor.mode,
      modeLabel: formatMoveModeLabel(actor.mode),
      emote: actor.emote,
      distanceM: roundedDist === 0 ? 0 : roundedDist,
      distanceLabel: formatDistanceCompact(distanceM),
      bearingDeg,
      cardinal: cardinalFromDeg(bearingDeg),
      regionLabel: `(${actor.rs}, ${actor.ru})`,
      freshnessLabel: formatFreshness(nowMs - actor.lastSeenMs),
      ...(strip ? { stripSurface: strip.surface, onOptionBWindow: strip.onWindow } : {}),
    });
  }

  entries.sort(
    (a, b) =>
      a.distanceM - b.distanceM ||
      (a.actorKind === b.actorKind ? 0 : a.actorKind === 'agent' ? -1 : 1) ||
      a.entityId - b.entityId,
  );
  return entries;
}
