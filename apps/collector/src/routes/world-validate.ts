// Strict zero-free-text (MP2) payload and parameter validation for Phase-1 shared-world
// async persistence (`/_/w/:ringKey/region/:rs/:ru` and `/_/w/:ringKey/ops`).
// Mirrors closed vocabularies from `packages/sim/src/{cairns,echo-stones,markings}` and
// `apps/web/src/craft-ghost` while keeping `@arcward/collector` free of sim/web dependencies.
import type { Check } from '../lib/validate.ts';

/** Exact Level-5 terrain tile edge (`tileEdgeM(5) = 2,048 m`), dividing `CIRC_QUANTUM_M` cleanly. */
export const WORLD_REGION_EDGE_M = 2048;

/** Maximum byte size of a single `POST /_/w/:ringKey/ops` request body (64 KiB). */
export const WORLD_MAX_OP_BYTES = 65_536;

/** Maximum number of ghost trajectory samples accepted per shared `craft-ghost` op. */
export const WORLD_MAX_GHOST_SAMPLES = 300;

/** Inclusive magnitude limit for integer region coordinates (`rs`, `ru`). */
export const WORLD_MAX_REGION_COORD = 1_000_000_000;

export const WORLD_OP_KINDS = ['cairn', 'echo-stone', 'marking', 'craft-ghost'] as const;
export type WorldOpKind = (typeof WORLD_OP_KINDS)[number];

export const WORLD_AUTHOR_KINDS = ['human', 'agent'] as const;
export type WorldAuthorKind = (typeof WORLD_AUTHOR_KINDS)[number];

const KIND_SET = new Set<string>(WORLD_OP_KINDS);
const AUTHOR_KIND_SET = new Set<string>(WORLD_AUTHOR_KINDS);

const CAIRN_KINDS = new Set<string>(['trail', 'beacon']);
const CAIRN_DIRECTIONS = new Set<string>([
  'here',
  'spinward',
  'antispinward',
  'port',
  'starboard',
  'up',
  'down',
]);
const CAIRN_SUBJECTS = new Set<string>([
  'water',
  'shelter',
  'passage',
  'overlook',
  'hatch',
  'ruin',
  'hazard',
  'camp',
  'cascade',
]);
const CAIRN_DISTANCES = new Set<string>(['near', '40m', '200m', '1km', 'far']);
const CAIRN_GLYPHS = new Set<string>([
  'relay',
  'compass',
  'arch',
  'wave',
  'ridge',
  'star',
  'gate',
  'eye',
]);

const ECHO_TIMBRES = new Set<string>(['crystal', 'brass', 'basalt', 'reed']);
const ECHO_CADENCES = new Set<string>([
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
]);

const MARKING_STAMPS = new Set<string>([
  'handprint',
  'arrow',
  'water-tally',
  'camp-tally',
  'danger-tally',
  'arch-motif',
  'eclipse-motif',
  'flora-silhouette',
  'glyph-water',
  'glyph-station',
  'glyph-passage',
  'glyph-plates',
  'glyph-foundation',
  'glyph-shelter',
  'glyph-danger',
  'glyph-star',
]);
const MARKING_PIGMENTS = new Set<string>([
  'ochre',
  'chalk',
  'charcoal',
  'copper-oxide',
  'iron-red',
  'spore-ink',
]);

const CRAFT_GHOST_TIERS = new Set<string>(['flycycle', 'ship']);

const RING_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,95}$/;
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const AGENT_ID_RE =
  /^agent:(?:p_[0-9a-f]{32}|[a-z0-9][a-z0-9_-]{0,23}):[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const COURSE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

export interface ValidatedRingPos {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export interface ValidatedCairnPhrase {
  readonly direction: string;
  readonly subject: string;
  readonly distance: string;
  readonly glyph: string;
}

export interface ValidatedGhostSample {
  readonly tMs: number;
  readonly sM: number;
  readonly uM: number;
  readonly hM: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  readonly speed: number;
  readonly boostActive: boolean;
}

export interface ValidatedWorldOpInput {
  readonly rs: number;
  readonly ru: number;
  readonly kind: WorldOpKind;
  readonly action: string;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: WorldAuthorKind;
  readonly simTimeS: number;
  readonly payload: Record<string, unknown>;
  readonly isCreateAction: boolean;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Validates and normalizes a shared-world `ringKey` path segment. */
export function parseRingKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const key = decoded.trim().toLowerCase();
  if (!key || !RING_KEY_RE.test(key) || key.includes('..')) return null;
  return key;
}

/** Validates an integer region coordinate (`rs` or `ru`) within safe ring bounds. */
export function parseRegionCoord(raw: unknown): number | null {
  let n: number;
  if (typeof raw === 'number') {
    n = raw;
  } else if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    n = Number(raw.trim());
  } else {
    return null;
  }
  if (!Number.isSafeInteger(n) || Math.abs(n) > WORLD_MAX_REGION_COORD) return null;
  return n === 0 ? 0 : n;
}

export function isWorldOpKind(raw: unknown): raw is WorldOpKind {
  return typeof raw === 'string' && KIND_SET.has(raw);
}

export function parseAuthorId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return ID_RE.test(trimmed) ? trimmed : null;
}

function validatePos(raw: unknown): ValidatedRingPos | null {
  if (!isPlainObj(raw)) return null;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
  if (!isFiniteNum(ts0) || !Number.isSafeInteger(ts0) || ts0 < INT32_MIN || ts0 > INT32_MAX) {
    return null;
  }
  if (!isFiniteNum(s) || !isFiniteNum(u) || !isFiniteNum(h)) return null;
  if (Math.abs(s) > 1e6 || Math.abs(u) > 1e10 || Math.abs(h) > 1e7) return null;
  return { ts0: normZero(ts0), s: normZero(s), u: normZero(u), h: normZero(h) };
}

function validatePhrase(raw: unknown): ValidatedCairnPhrase | null {
  if (!isPlainObj(raw)) return null;
  const direction = own(raw, 'direction');
  const subject = own(raw, 'subject');
  const distance = own(raw, 'distance');
  const glyph = own(raw, 'glyph');
  if (typeof direction !== 'string' || !CAIRN_DIRECTIONS.has(direction)) return null;
  if (typeof subject !== 'string' || !CAIRN_SUBJECTS.has(subject)) return null;
  if (typeof distance !== 'string' || !CAIRN_DISTANCES.has(distance)) return null;
  if (typeof glyph !== 'string' || !CAIRN_GLYPHS.has(glyph)) return null;
  return { direction, subject, distance, glyph };
}

function validateVec3(raw: unknown): readonly [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const [x, y, z] = raw;
  if (!isFiniteNum(x) || !isFiniteNum(y) || !isFiniteNum(z)) return null;
  const magSq = x * x + y * y + z * z;
  if (!Number.isFinite(magSq) || magSq < 1e-6 || magSq > 4) return null;
  return [normZero(x), normZero(y), normZero(z)];
}

function validateGhostSample(raw: unknown): ValidatedGhostSample | null {
  if (!isPlainObj(raw)) return null;
  const tMs = own(raw, 'tMs');
  const sM = own(raw, 'sM');
  const uM = own(raw, 'uM');
  const hM = own(raw, 'hM');
  const yaw = own(raw, 'yaw');
  const pitch = own(raw, 'pitch');
  const roll = own(raw, 'roll');
  const speed = own(raw, 'speed');
  const boostActive = own(raw, 'boostActive');
  if (
    !isFiniteNum(tMs) ||
    tMs < 0 ||
    tMs > 600_000 ||
    !isFiniteNum(sM) ||
    !isFiniteNum(uM) ||
    !isFiniteNum(hM) ||
    Math.abs(sM) > 1e13 ||
    Math.abs(uM) > 1e10 ||
    Math.abs(hM) > 1e7 ||
    !isFiniteNum(yaw) ||
    !isFiniteNum(pitch) ||
    !isFiniteNum(roll) ||
    !isFiniteNum(speed) ||
    speed < 0 ||
    speed > 20_000 ||
    typeof boostActive !== 'boolean'
  ) {
    return null;
  }
  return {
    tMs: normZero(tMs),
    sM: normZero(sM),
    uM: normZero(uM),
    hM: normZero(hM),
    yaw: normZero(yaw),
    pitch: normZero(pitch),
    roll: normZero(roll),
    speed: normZero(speed),
    boostActive,
  };
}

function validatePayload(
  kind: WorldOpKind,
  action: string,
  rawPayload: unknown,
): Check<{ payload: Record<string, unknown>; isCreateAction: boolean }> {
  const payload = rawPayload === undefined ? {} : rawPayload;
  if (!isPlainObj(payload)) return { ok: false, error: 'payload must be an object' };

  switch (kind) {
    case 'cairn': {
      if (action === 'place') {
        const cairnKind = own(payload, 'cairnKind');
        if (typeof cairnKind !== 'string' || !CAIRN_KINDS.has(cairnKind)) {
          return { ok: false, error: 'payload.cairnKind invalid' };
        }
        const pos = validatePos(own(payload, 'pos'));
        if (!pos) return { ok: false, error: 'payload.pos invalid' };
        const phrase = validatePhrase(own(payload, 'phrase'));
        if (!phrase) return { ok: false, error: 'payload.phrase invalid' };
        return {
          ok: true,
          value: {
            payload: { cairnKind, pos, phrase },
            isCreateAction: true,
          },
        };
      }
      if (action === 'remove' || action === 'recharge') {
        return { ok: true, value: { payload: {}, isCreateAction: false } };
      }
      return { ok: false, error: 'invalid cairn action' };
    }

    case 'echo-stone': {
      if (action === 'place') {
        const pos = validatePos(own(payload, 'pos'));
        if (!pos) return { ok: false, error: 'payload.pos invalid' };
        const timbre = own(payload, 'timbre');
        if (typeof timbre !== 'string' || !ECHO_TIMBRES.has(timbre)) {
          return { ok: false, error: 'payload.timbre invalid' };
        }
        const cadence = own(payload, 'cadence');
        if (typeof cadence !== 'string' || !ECHO_CADENCES.has(cadence)) {
          return { ok: false, error: 'payload.cadence invalid' };
        }
        const phrase = validatePhrase(own(payload, 'phrase'));
        if (!phrase) return { ok: false, error: 'payload.phrase invalid' };
        return {
          ok: true,
          value: {
            payload: { pos, timbre, cadence, phrase },
            isCreateAction: true,
          },
        };
      }
      if (action === 'remove') {
        return { ok: true, value: { payload: {}, isCreateAction: false } };
      }
      return { ok: false, error: 'invalid echo-stone action' };
    }

    case 'marking': {
      if (action === 'stamp') {
        const pos = validatePos(own(payload, 'pos'));
        if (!pos) return { ok: false, error: 'payload.pos invalid' };
        const normal = validateVec3(own(payload, 'normal'));
        if (!normal) return { ok: false, error: 'payload.normal invalid' };
        const tangent = validateVec3(own(payload, 'tangent'));
        if (!tangent) return { ok: false, error: 'payload.tangent invalid' };
        const radiusM = own(payload, 'radiusM');
        if (!isFiniteNum(radiusM) || radiusM < 0.2 || radiusM > 1.5) {
          return { ok: false, error: 'payload.radiusM invalid' };
        }
        const stampId = own(payload, 'stampId');
        if (typeof stampId !== 'string' || !MARKING_STAMPS.has(stampId)) {
          return { ok: false, error: 'payload.stampId invalid' };
        }
        const pigment = own(payload, 'pigment');
        if (typeof pigment !== 'string' || !MARKING_PIGMENTS.has(pigment)) {
          return { ok: false, error: 'payload.pigment invalid' };
        }
        const sheltered = own(payload, 'sheltered');
        if (typeof sheltered !== 'boolean') {
          return { ok: false, error: 'payload.sheltered invalid' };
        }
        return {
          ok: true,
          value: {
            payload: {
              pos,
              normal,
              tangent,
              radiusM: normZero(radiusM),
              stampId,
              pigment,
              sheltered,
            },
            isCreateAction: true,
          },
        };
      }
      if (action === 'erase') {
        return { ok: true, value: { payload: {}, isCreateAction: false } };
      }
      return { ok: false, error: 'invalid marking action' };
    }

    case 'craft-ghost': {
      if (action === 'publish') {
        const craftTier = own(payload, 'craftTier');
        if (typeof craftTier !== 'string' || !CRAFT_GHOST_TIERS.has(craftTier)) {
          return { ok: false, error: 'payload.craftTier invalid' };
        }
        const durationMs = own(payload, 'durationMs');
        if (!isFiniteNum(durationMs) || durationMs <= 0 || durationMs > 600_000) {
          return { ok: false, error: 'payload.durationMs invalid' };
        }
        let courseId: string | undefined;
        const rawCourseId = own(payload, 'courseId');
        if (rawCourseId !== undefined) {
          if (typeof rawCourseId !== 'string' || !COURSE_ID_RE.test(rawCourseId)) {
            return { ok: false, error: 'payload.courseId invalid' };
          }
          courseId = rawCourseId;
        }
        const rawSamples = own(payload, 'samples');
        if (
          !Array.isArray(rawSamples) ||
          rawSamples.length < 2 ||
          rawSamples.length > WORLD_MAX_GHOST_SAMPLES
        ) {
          return { ok: false, error: 'payload.samples invalid' };
        }
        const samples: ValidatedGhostSample[] = [];
        for (let i = 0; i < rawSamples.length; i++) {
          const s = validateGhostSample(rawSamples[i]);
          if (!s) return { ok: false, error: `payload.samples[${i}] invalid` };
          if (i > 0 && s.tMs < (samples[i - 1]?.tMs ?? 0)) {
            return { ok: false, error: `payload.samples[${i}].tMs non-monotonic` };
          }
          samples.push(s);
        }
        return {
          ok: true,
          value: {
            payload: {
              craftTier,
              durationMs: normZero(durationMs),
              ...(courseId !== undefined ? { courseId } : {}),
              samples,
            },
            isCreateAction: true,
          },
        };
      }
      if (action === 'remove') {
        return { ok: true, value: { payload: {}, isCreateAction: false } };
      }
      return { ok: false, error: 'invalid craft-ghost action' };
    }
  }
}

/** Validates and canonicalizes a `POST /_/w/:ringKey/ops` submission (strict MP2, zero free text). */
export function checkWorldOpInput(data: unknown): Check<ValidatedWorldOpInput> {
  if (!isPlainObj(data)) return { ok: false, error: 'op body must be an object' };
  const rs = parseRegionCoord(own(data, 'rs'));
  const ru = parseRegionCoord(own(data, 'ru'));
  if (rs === null || ru === null) return { ok: false, error: 'rs or ru invalid' };
  const kind = own(data, 'kind');
  if (!isWorldOpKind(kind)) return { ok: false, error: 'kind invalid' };
  const action = own(data, 'action');
  if (typeof action !== 'string' || !ID_RE.test(action)) {
    return { ok: false, error: 'action invalid' };
  }
  const entityId = parseAuthorId(own(data, 'entityId'));
  if (!entityId) return { ok: false, error: 'entityId invalid' };
  const clientOpId = parseAuthorId(own(data, 'clientOpId'));
  if (!clientOpId) return { ok: false, error: 'clientOpId invalid' };
  const authorId = parseAuthorId(own(data, 'authorId'));
  if (!authorId) return { ok: false, error: 'authorId invalid' };
  const rawAuthorKind = own(data, 'authorKind');
  if (typeof rawAuthorKind !== 'string' || !AUTHOR_KIND_SET.has(rawAuthorKind)) {
    return { ok: false, error: 'authorKind invalid' };
  }
  const authorKind = rawAuthorKind as WorldAuthorKind;
  if (authorKind === 'agent' && !AGENT_ID_RE.test(authorId)) {
    return { ok: false, error: 'agent authorId must match "agent:<provider>:<slug>"' };
  }
  if (authorKind === 'human' && authorId.toLowerCase().startsWith('agent:')) {
    return { ok: false, error: 'human authorId cannot use "agent:" prefix' };
  }
  const simTimeS = own(data, 'simTimeS');
  if (!isFiniteNum(simTimeS) || simTimeS < 0 || simTimeS > 1e12) {
    return { ok: false, error: 'simTimeS invalid' };
  }
  const checkedPayload = validatePayload(kind, action, own(data, 'payload'));
  if (!checkedPayload.ok) return checkedPayload;

  return {
    ok: true,
    value: {
      rs,
      ru,
      kind,
      action,
      entityId,
      clientOpId,
      authorId,
      authorKind,
      simTimeS: normZero(simTimeS),
      payload: checkedPayload.value.payload,
      isCreateAction: checkedPayload.value.isCreateAction,
    },
  };
}
