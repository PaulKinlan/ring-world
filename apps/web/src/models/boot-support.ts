// Pure helpers for `models/boot.ts`: option sanitising, guarded telemetry and manifest fetch.
import { MODEL_MANIFEST_VERSION, type ModelManifest } from '@arcward/core';
import { obs } from '@arcward/obs';

export const DEFAULT_MODELS_BASE_URL = `${import.meta.env.BASE_URL}assets/models/`;

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

export function isValidManifest(value: unknown): value is ModelManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return (
    ownProp(value, 'version') === MODEL_MANIFEST_VERSION && Array.isArray(ownProp(value, 'models'))
  );
}

export function sanitizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_MODELS_BASE_URL;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return DEFAULT_MODELS_BASE_URL;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) return DEFAULT_MODELS_BASE_URL;
  }
  return trimmed;
}

export function sanitizePositiveFinite(
  value: number | undefined,
  fallback: number,
  min: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, value);
}

export function safeObsError(err: unknown, fields: Record<string, unknown>): void {
  try {
    obs.error(err, fields);
  } catch {
    // Isolate telemetry failures.
  }
}

export function safeObsCount(name: string, n = 1): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry failures.
  }
}

function isNavigatorOffline(): boolean {
  try {
    return typeof globalThis.navigator !== 'undefined' && globalThis.navigator.onLine === false;
  } catch {
    return false;
  }
}

export function isOfflineManifestError(err: unknown): boolean {
  return isNavigatorOffline() || err instanceof TypeError;
}

export function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Ignore teardown errors so every cleanup step runs.
  }
}

export async function defaultFetchManifest(baseUrl: string): Promise<ModelManifest | null> {
  if (typeof fetch !== 'function') {
    if (isNavigatorOffline()) safeObsCount('asset.manifest.offline', 1);
    return null;
  }
  const url = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}manifest.json`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      if (isNavigatorOffline()) safeObsCount('asset.manifest.offline', 1);
      return null;
    }
    const ct = res.headers?.get?.('content-type') ?? '';
    if (ct && !ct.includes('json')) {
      void res.body?.cancel?.().catch(() => {});
      return null;
    }
    const json: unknown = await res.json();
    return isValidManifest(json) ? json : null;
  } catch (err) {
    if (isOfflineManifestError(err)) {
      safeObsCount('asset.manifest.offline', 1);
    } else {
      safeObsError(err, { kind: 'models.manifest.fetch', url });
    }
    return null;
  }
}
