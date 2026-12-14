// Versioned local persistence, compatibility checks, and byte-budget management for
// Photo Mode "Then and Now" viewpoints (`?flags=photo-mode`, #5984).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { PhotoModeGuide } from './state.ts';

export const PHOTO_VIEWPOINTS_STORAGE_PREFIX = 'arcward.photo-viewpoints.v1:';
export const PHOTO_VIEWPOINTS_SCHEMA_VERSION = 1;
export const MAX_VIEWPOINTS_PER_RING = 12;
export const MAX_VIEWPOINTS_STORAGE_BYTES = 2_000_000;
export const MAX_VIEWPOINT_LABEL_CHARS = 72;
export const MAX_VIEWPOINT_IMAGE_BYTES = 1_400_000;

export interface SavedViewpointPose {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export interface SavedViewpointRecord {
  readonly v: 1;
  readonly id: string;
  readonly label: string;
  readonly ringKey: string;
  readonly ringName: string;
  readonly generator: string;
  readonly genVersion: string;
  readonly pos: SavedViewpointPose;
  readonly look: readonly [number, number];
  readonly mode: 'walk' | 'fly';
  readonly fovDeg: number;
  readonly aspect: number;
  readonly width: number;
  readonly height: number;
  readonly captureTimeS: number;
  readonly dayFraction: number;
  readonly capturedAtMs: number;
  readonly guide: PhotoModeGuide;
  readonly shareUrl: string;
  readonly imageDataUrl: string;
  readonly imageBytes: number;
  readonly imageMissing?: boolean;
  readonly metadataStatus?: 'current' | 'migrated-legacy';
}

export interface ViewpointStoreLoadResult {
  readonly viewpoints: SavedViewpointRecord[];
  readonly storedBytes: number;
  readonly legacyMigratedCount: number;
  readonly skippedInvalidCount: number;
}

export interface ViewpointSaveResult {
  readonly ok: boolean;
  readonly reason?: 'storage-full' | 'unavailable' | 'too-large' | 'limit-reached';
  readonly message: string;
  readonly record?: SavedViewpointRecord;
  readonly storedBytes: number;
  readonly count: number;
}

export interface ViewpointCompatibility {
  readonly compatible: boolean;
  readonly reason?: 'different-ring' | 'incompatible-generator' | 'missing-image';
  readonly message?: string;
}

export function sanitizeViewpointText(raw: unknown, maxLen = MAX_VIEWPOINT_LABEL_CHARS): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i] ?? '';
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  return normalized.length > maxLen ? normalized.slice(0, maxLen).trimEnd() : normalized;
}

export function isSafeViewpointImageDataUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 32 || trimmed.length > MAX_VIEWPOINT_IMAGE_BYTES * 2) return false;
  return /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(trimmed);
}

export function isSafeShareUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeGenVersionLineage(gen: unknown): string {
  const raw = typeof gen === 'string' ? gen.trim().toLowerCase() : '';
  if (!raw || raw === '1' || raw === '1-dev') return '1';
  const match = /^([0-9]+)(?:-dev)?$/.exec(raw);
  return match?.[1] ?? raw;
}

export function resolveSpecGeneratorId(
  spec: (Pick<RingSpec, 'ends'> & { readonly generator?: string }) | null | undefined,
): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 'ring-v1';
  const raw = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return raw || 'ring-v1';
}

export function canonicalViewpointRingKey(
  spec: Pick<RingSpec, 'name' | 'seed' | 'ends' | 'circumferenceM' | 'widthM'> | null | undefined,
  fallbackName?: string,
): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    const fallback = sanitizeViewpointText(fallbackName ?? '', 48).toLowerCase() || 'ring';
    return `${fallback}:0:rim:0:0`;
  }
  const nameRaw =
    typeof spec.name === 'string' && spec.name.trim()
      ? spec.name.trim().toLowerCase()
      : sanitizeViewpointText(fallbackName ?? '', 48).toLowerCase() || 'ring';
  const name = nameRaw.replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'ring';
  const seed =
    typeof spec.seed === 'bigint'
      ? spec.seed.toString(16)
      : typeof spec.seed === 'number' && Number.isFinite(spec.seed)
        ? String(Math.trunc(spec.seed))
        : '0';
  const ends = spec.ends === 'caps' ? 'caps' : 'rim';
  const circ = Number.isFinite(spec.circumferenceM) ? Math.round(spec.circumferenceM) : 0;
  const width = Number.isFinite(spec.widthM) ? Math.round(spec.widthM) : 0;
  return `${name}:${seed}:${ends}:${circ}:${width}`;
}

export function viewpointsStorageKey(ringKey: string): string {
  return `${PHOTO_VIEWPOINTS_STORAGE_PREFIX}${ringKey}`;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 2;
}

export function estimateDataUrlBinaryBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const b64 = dataUrl.slice(comma + 1).trim();
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function parsePose(raw: unknown): SavedViewpointPose | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const ts0 = Object.hasOwn(r, 'ts0') && isFiniteNum(r.ts0) ? r.ts0 : null;
  const s = Object.hasOwn(r, 's') && isFiniteNum(r.s) ? r.s : null;
  const u = Object.hasOwn(r, 'u') && isFiniteNum(r.u) ? r.u : null;
  const h = Object.hasOwn(r, 'h') && isFiniteNum(r.h) ? r.h : null;
  if (ts0 === null || s === null || u === null || h === null) return null;
  return { ts0, s, u, h };
}

function parseLook(raw: unknown): readonly [number, number] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  if (!isFiniteNum(raw[0]) || !isFiniteNum(raw[1])) return null;
  return [raw[0], raw[1]];
}

function parseGuide(raw: unknown): PhotoModeGuide {
  if (raw === 'none' || raw === 'thirds' || raw === 'golden' || raw === 'cinema-239') return raw;
  return 'thirds';
}

function migrateLegacyRecord(
  raw: Record<string, unknown>,
  ringKey: string,
): SavedViewpointRecord | null {
  const id = sanitizeViewpointText(Object.hasOwn(raw, 'id') ? raw.id : '', 64);
  if (!id) return null;
  const pos: SavedViewpointPose | null = Object.hasOwn(raw, 'pos')
    ? parsePose(raw.pos)
    : isFiniteNum(raw.s) && isFiniteNum(raw.u) && isFiniteNum(raw.h)
      ? { ts0: isFiniteNum(raw.ts0) ? raw.ts0 : 0, s: raw.s, u: raw.u, h: raw.h }
      : null;
  if (!pos) return null;
  const look: readonly [number, number] = Object.hasOwn(raw, 'look')
    ? (parseLook(raw.look) ?? [0, 0])
    : [isFiniteNum(raw.yaw) ? raw.yaw : 0, isFiniteNum(raw.pitch) ? raw.pitch : 0];
  const rawImg = Object.hasOwn(raw, 'imageDataUrl')
    ? raw.imageDataUrl
    : Object.hasOwn(raw, 'image')
      ? raw.image
      : '';
  const hasValidImg = isSafeViewpointImageDataUrl(rawImg);
  const width =
    Object.hasOwn(raw, 'width') && isFiniteNum(raw.width) && raw.width > 0
      ? Math.round(raw.width)
      : 1280;
  const height =
    Object.hasOwn(raw, 'height') && isFiniteNum(raw.height) && raw.height > 0
      ? Math.round(raw.height)
      : 720;
  const rawAspect =
    Object.hasOwn(raw, 'aspect') && isFiniteNum(raw.aspect) && raw.aspect > 0
      ? raw.aspect
      : width / height;
  const rawShare = Object.hasOwn(raw, 'shareUrl') ? raw.shareUrl : '';
  return {
    v: 1,
    id,
    label:
      sanitizeViewpointText(Object.hasOwn(raw, 'label') ? raw.label : 'Saved Viewpoint') ||
      'Saved Viewpoint',
    ringKey:
      sanitizeViewpointText(Object.hasOwn(raw, 'ringKey') ? raw.ringKey : ringKey, 128) || ringKey,
    ringName:
      sanitizeViewpointText(Object.hasOwn(raw, 'ringName') ? raw.ringName : 'Arcward Ring', 64) ||
      'Arcward Ring',
    generator:
      sanitizeViewpointText(
        Object.hasOwn(raw, 'generator') ? raw.generator : 'ring-v1',
        64,
      ).toLowerCase() || 'ring-v1',
    genVersion:
      sanitizeViewpointText(Object.hasOwn(raw, 'genVersion') ? raw.genVersion : '1', 24) || '1',
    pos,
    look,
    mode: Object.hasOwn(raw, 'mode') && raw.mode === 'fly' ? 'fly' : 'walk',
    fovDeg:
      Object.hasOwn(raw, 'fovDeg') && isFiniteNum(raw.fovDeg)
        ? Math.min(110, Math.max(30, raw.fovDeg))
        : 80,
    aspect: rawAspect,
    width,
    height,
    captureTimeS:
      Object.hasOwn(raw, 'captureTimeS') && isFiniteNum(raw.captureTimeS) ? raw.captureTimeS : 0,
    dayFraction:
      Object.hasOwn(raw, 'dayFraction') && isFiniteNum(raw.dayFraction)
        ? floorMod(raw.dayFraction, 1)
        : 0.38,
    capturedAtMs:
      Object.hasOwn(raw, 'capturedAtMs') && isFiniteNum(raw.capturedAtMs) ? raw.capturedAtMs : 0,
    guide: parseGuide(Object.hasOwn(raw, 'guide') ? raw.guide : undefined),
    shareUrl: isSafeShareUrl(rawShare) ? rawShare : '/',
    imageDataUrl: hasValidImg ? rawImg.trim() : '',
    imageBytes: hasValidImg ? estimateDataUrlBinaryBytes(rawImg.trim()) : 0,
    imageMissing: !hasValidImg,
    metadataStatus: 'migrated-legacy',
  };
}

function parseV1Record(raw: unknown): SavedViewpointRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Object.hasOwn(r, 'v') || r.v !== 1) return null;
  const id = sanitizeViewpointText(Object.hasOwn(r, 'id') ? r.id : '', 64);
  const ringKey = sanitizeViewpointText(Object.hasOwn(r, 'ringKey') ? r.ringKey : '', 128);
  const pos = Object.hasOwn(r, 'pos') ? parsePose(r.pos) : null;
  const look = Object.hasOwn(r, 'look') ? parseLook(r.look) : null;
  if (!id || !ringKey || !pos || !look) return null;
  const width =
    Object.hasOwn(r, 'width') && isFiniteNum(r.width) && r.width > 0 ? Math.round(r.width) : 0;
  const height =
    Object.hasOwn(r, 'height') && isFiniteNum(r.height) && r.height > 0 ? Math.round(r.height) : 0;
  const aspect = Object.hasOwn(r, 'aspect') && isFiniteNum(r.aspect) && r.aspect > 0 ? r.aspect : 0;
  if (width <= 0 || height <= 0 || aspect <= 0) return null;
  const rawImg = Object.hasOwn(r, 'imageDataUrl') ? r.imageDataUrl : '';
  const hasValidImg = isSafeViewpointImageDataUrl(rawImg);
  const rawShare = Object.hasOwn(r, 'shareUrl') ? r.shareUrl : '';
  return {
    v: 1,
    id,
    label:
      sanitizeViewpointText(Object.hasOwn(r, 'label') ? r.label : 'Saved Viewpoint') ||
      'Saved Viewpoint',
    ringKey,
    ringName:
      sanitizeViewpointText(Object.hasOwn(r, 'ringName') ? r.ringName : 'Arcward Ring', 64) ||
      'Arcward Ring',
    generator:
      sanitizeViewpointText(
        Object.hasOwn(r, 'generator') ? r.generator : 'ring-v1',
        64,
      ).toLowerCase() || 'ring-v1',
    genVersion:
      sanitizeViewpointText(Object.hasOwn(r, 'genVersion') ? r.genVersion : '1', 24) || '1',
    pos,
    look,
    mode: Object.hasOwn(r, 'mode') && r.mode === 'fly' ? 'fly' : 'walk',
    fovDeg:
      Object.hasOwn(r, 'fovDeg') && isFiniteNum(r.fovDeg)
        ? Math.min(110, Math.max(30, r.fovDeg))
        : 80,
    aspect,
    width,
    height,
    captureTimeS:
      Object.hasOwn(r, 'captureTimeS') && isFiniteNum(r.captureTimeS) ? r.captureTimeS : 0,
    dayFraction:
      Object.hasOwn(r, 'dayFraction') && isFiniteNum(r.dayFraction)
        ? floorMod(r.dayFraction, 1)
        : 0.38,
    capturedAtMs:
      Object.hasOwn(r, 'capturedAtMs') && isFiniteNum(r.capturedAtMs) ? r.capturedAtMs : 0,
    guide: parseGuide(Object.hasOwn(r, 'guide') ? r.guide : undefined),
    shareUrl: isSafeShareUrl(rawShare) ? rawShare : '/',
    imageDataUrl: hasValidImg ? rawImg.trim() : '',
    imageBytes: hasValidImg ? estimateDataUrlBinaryBytes(rawImg.trim()) : 0,
    ...(hasValidImg ? {} : { imageMissing: true }),
    metadataStatus: 'current',
  };
}

export function loadViewpointsForRing(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  ringKey: string,
): ViewpointStoreLoadResult {
  if (!storage || typeof storage.getItem !== 'function') {
    return { viewpoints: [], storedBytes: 0, legacyMigratedCount: 0, skippedInvalidCount: 0 };
  }
  let raw: string | null = null;
  try {
    raw = storage.getItem(viewpointsStorageKey(ringKey));
  } catch {
    return { viewpoints: [], storedBytes: 0, legacyMigratedCount: 0, skippedInvalidCount: 0 };
  }
  if (!raw || raw.length > MAX_VIEWPOINTS_STORAGE_BYTES * 2) {
    return {
      viewpoints: [],
      storedBytes: raw ? utf8ByteLength(raw) : 0,
      legacyMigratedCount: 0,
      skippedInvalidCount: raw ? 1 : 0,
    };
  }
  const storedBytes = utf8ByteLength(raw);
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { viewpoints: [], storedBytes, legacyMigratedCount: 0, skippedInvalidCount: 1 };
    }
    const obj = parsed as Record<string, unknown>;
    const rawList = Object.hasOwn(obj, 'viewpoints')
      ? obj.viewpoints
      : Object.hasOwn(obj, 'items')
        ? obj.items
        : null;
    if (!Array.isArray(rawList)) {
      return { viewpoints: [], storedBytes, legacyMigratedCount: 0, skippedInvalidCount: 1 };
    }
    const storeVersion = Object.hasOwn(obj, 'v') ? obj.v : 0;
    const out: SavedViewpointRecord[] = [];
    const seen = new Set<string>();
    let legacyMigratedCount = 0;
    let skippedInvalidCount = 0;

    for (const item of rawList) {
      if (out.length >= MAX_VIEWPOINTS_PER_RING) break;
      if (storeVersion === 1) {
        const clean = parseV1Record(item);
        if (clean && !seen.has(clean.id)) {
          seen.add(clean.id);
          out.push(clean);
          continue;
        }
      }
      if (
        (storeVersion === 0 || storeVersion === undefined) &&
        item &&
        typeof item === 'object' &&
        !Array.isArray(item)
      ) {
        const migrated = migrateLegacyRecord(item as Record<string, unknown>, ringKey);
        if (migrated && !seen.has(migrated.id)) {
          seen.add(migrated.id);
          out.push(migrated);
          legacyMigratedCount += 1;
          continue;
        }
      }
      skippedInvalidCount += 1;
    }

    out.sort((a, b) => b.capturedAtMs - a.capturedAtMs);
    return { viewpoints: out, storedBytes, legacyMigratedCount, skippedInvalidCount };
  } catch {
    return { viewpoints: [], storedBytes, legacyMigratedCount: 0, skippedInvalidCount: 1 };
  }
}

export function serializeViewpointsPayload(viewpoints: readonly SavedViewpointRecord[]): string {
  const clean = viewpoints.slice(0, MAX_VIEWPOINTS_PER_RING).map((vp) => ({
    v: 1 as const,
    id: vp.id,
    label: vp.label,
    ringKey: vp.ringKey,
    ringName: vp.ringName,
    generator: vp.generator,
    genVersion: vp.genVersion,
    pos: vp.pos,
    look: vp.look,
    mode: vp.mode,
    fovDeg: vp.fovDeg,
    aspect: vp.aspect,
    width: vp.width,
    height: vp.height,
    captureTimeS: vp.captureTimeS,
    dayFraction: vp.dayFraction,
    capturedAtMs: vp.capturedAtMs,
    guide: vp.guide,
    shareUrl: vp.shareUrl,
    imageDataUrl: vp.imageDataUrl,
    imageBytes: vp.imageBytes,
  }));
  return JSON.stringify({ v: 1, viewpoints: clean });
}

export function saveViewpointRecord(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  ringKey: string,
  record: SavedViewpointRecord,
): ViewpointSaveResult {
  const existing = loadViewpointsForRing(storage, ringKey);
  if (!storage || typeof storage.setItem !== 'function') {
    return {
      ok: false,
      reason: 'unavailable',
      message: 'Browser storage is unavailable; viewpoint kept only in memory for this session.',
      storedBytes: existing.storedBytes,
      count: existing.viewpoints.length,
    };
  }
  const deduped = existing.viewpoints.filter((vp) => vp.id !== record.id);
  if (deduped.length >= MAX_VIEWPOINTS_PER_RING) {
    return {
      ok: false,
      reason: 'limit-reached',
      message: `Saved viewpoint limit reached (${MAX_VIEWPOINTS_PER_RING} per ring). Delete an older viewpoint to save a new one.`,
      storedBytes: existing.storedBytes,
      count: existing.viewpoints.length,
    };
  }
  const next = [record, ...deduped];
  const serialized = serializeViewpointsPayload(next);
  const bytes = utf8ByteLength(serialized);
  if (bytes > MAX_VIEWPOINTS_STORAGE_BYTES) {
    return {
      ok: false,
      reason: 'too-large',
      message: `Saved viewpoints budget (${Math.round(MAX_VIEWPOINTS_STORAGE_BYTES / 1024)} KiB) exceeded; delete older viewpoints first.`,
      storedBytes: existing.storedBytes,
      count: existing.viewpoints.length,
    };
  }
  try {
    storage.setItem(viewpointsStorageKey(ringKey), serialized);
    return {
      ok: true,
      message: `Saved viewpoint "${record.label}" (${Math.round(record.imageBytes / 1024)} KiB).`,
      record,
      storedBytes: bytes,
      count: next.length,
    };
  } catch {
    return {
      ok: false,
      reason: 'storage-full',
      message:
        'Browser storage is full — could not save viewpoint. Existing viewpoints remain untouched.',
      storedBytes: existing.storedBytes,
      count: existing.viewpoints.length,
    };
  }
}

export function deleteViewpointRecord(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined,
  ringKey: string,
  id: string,
): { deleted: boolean; remaining: SavedViewpointRecord[]; storedBytes: number } {
  const existing = loadViewpointsForRing(storage, ringKey);
  const remaining = existing.viewpoints.filter((vp) => vp.id !== id);
  const deleted = remaining.length !== existing.viewpoints.length;
  if (!deleted || !storage) {
    return { deleted: false, remaining: existing.viewpoints, storedBytes: existing.storedBytes };
  }
  const key = viewpointsStorageKey(ringKey);
  try {
    if (remaining.length === 0 && typeof storage.removeItem === 'function') {
      storage.removeItem(key);
      return { deleted: true, remaining: [], storedBytes: 0 };
    }
    const serialized = serializeViewpointsPayload(remaining);
    storage.setItem(key, serialized);
    return { deleted: true, remaining, storedBytes: utf8ByteLength(serialized) };
  } catch {
    return { deleted: false, remaining: existing.viewpoints, storedBytes: existing.storedBytes };
  }
}

export function checkViewpointCompatibility(
  saved: SavedViewpointRecord,
  currentSpec: (RingSpec & { readonly generator?: string }) | null | undefined,
  currentGenVersion = '1',
): ViewpointCompatibility {
  if (saved.imageMissing || !isSafeViewpointImageDataUrl(saved.imageDataUrl)) {
    return {
      compatible: false,
      reason: 'missing-image',
      message: 'Original saved photograph is missing or unreadable; comparison is unavailable.',
    };
  }
  if (!currentSpec) {
    return {
      compatible: false,
      reason: 'different-ring',
      message: 'No active ring loaded to compare against.',
    };
  }
  const activeKey = canonicalViewpointRingKey(currentSpec, currentSpec.name);
  if (saved.ringKey !== activeKey) {
    return {
      compatible: false,
      reason: 'different-ring',
      message: `Saved on "${saved.ringName}" — switch back to that ring before comparing.`,
    };
  }
  const activeGen = resolveSpecGeneratorId(currentSpec);
  if (saved.generator !== activeGen) {
    return {
      compatible: false,
      reason: 'incompatible-generator',
      message: `World generator changed (${saved.generator} -> ${activeGen}); showing saved photo without live overlay.`,
    };
  }
  if (
    normalizeGenVersionLineage(saved.genVersion) !== normalizeGenVersionLineage(currentGenVersion)
  ) {
    return {
      compatible: false,
      reason: 'incompatible-generator',
      message: `World version changed (gen ${saved.genVersion} -> ${currentGenVersion}); showing saved photo without live overlay.`,
    };
  }
  return { compatible: true };
}

/** Exact wrapped arc separation along the ring (metres). */
export function wrapViewpointDeltaS(
  a: Pick<RingPos, 'ts0' | 's'>,
  b: Pick<RingPos, 'ts0' | 's'>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const absA =
    (Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(a.ts0, tilesPerRing) * TILE_BASE_M
      : 0) + floorMod(a.s, circumferenceM);
  const absB =
    (Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(b.ts0, tilesPerRing) * TILE_BASE_M
      : 0) + floorMod(b.s, circumferenceM);
  let ds = floorMod(absB - absA, circumferenceM);
  if (ds > circumferenceM * 0.5) ds -= circumferenceM;
  return ds;
}
