// Lazy `.glb` fauna model manifest + override loader (`#5230`).
// Strictly on-demand with `+0 B` cold boot: fetching `/assets/models/fauna/manifest.json`
// only runs when explicitly triggered and falls back silently on 404, empty manifests,
// malformed responses, or aborted requests.
export const FAUNA_MODELS_MANIFEST_VERSION = 1 as const;
export const DEFAULT_FAUNA_MODELS_BASE_URL = '/assets/models/fauna/';
export const MAX_FAUNA_MODEL_GLB_BYTES = 4 * 1024 * 1024;

export const FAUNA_BODY_PLANS = ['grazer', 'glider', 'shoaler', 'burrower', 'construct'] as const;
export type FaunaBodyPlan = (typeof FAUNA_BODY_PLANS)[number];

export const FAUNA_PLAN_ID: Readonly<Record<FaunaBodyPlan, number>> = {
  grazer: 0,
  glider: 1,
  shoaler: 2,
  burrower: 3,
  construct: 4,
};

export interface FaunaModelOverrideEntry {
  readonly id: string;
  readonly plan: FaunaBodyPlan;
  readonly speciesId?: number;
  readonly file: string;
  readonly bytes?: number;
  readonly vertexCount?: number;
}

export interface FaunaModelsManifest {
  readonly version: typeof FAUNA_MODELS_MANIFEST_VERSION;
  readonly models: readonly FaunaModelOverrideEntry[];
}

export interface LoadedFaunaModelOverride {
  readonly plan: FaunaBodyPlan;
  readonly planId: number;
  readonly entry: FaunaModelOverrideEntry;
  readonly bytes: ArrayBuffer;
}

export type FaunaModelsFetch = (
  input: string,
  init?: { readonly signal?: AbortSignal },
) => Promise<Response>;

export interface LoadFaunaModelOverridesOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: FaunaModelsFetch;
  readonly signal?: AbortSignal;
  readonly plans?: readonly FaunaBodyPlan[];
  readonly onOverride?: (loaded: LoadedFaunaModelOverride) => void;
}

export interface AttachFaunaModelsBridgeOptions extends LoadFaunaModelOverridesOptions {}

export interface FaunaModelsBridge {
  ensureLoaded: () => Promise<readonly LoadedFaunaModelOverride[]>;
  stop: () => void;
  readonly started: boolean;
  readonly stopped: boolean;
}

const FAUNA_ID_RE = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)?$/;
const SAFE_REL_FILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*\.glb$/i;

function ownProp(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

async function safeCancelBody(res: Response | null | undefined): Promise<void> {
  try {
    await res?.body?.cancel?.();
  } catch {
    // Ignore stream cancellation errors on already-closed or mocked responses.
  }
}

/** Normalizes the fauna models base URL, rejecting dangerous schemes or traversal segments. */
export function sanitizeFaunaModelsBaseUrl(raw?: string): string {
  if (typeof raw !== 'string') return DEFAULT_FAUNA_MODELS_BASE_URL;
  const trimmed = raw.trim();
  if (!trimmed || /[\0\r\n\\]/.test(trimmed)) return DEFAULT_FAUNA_MODELS_BASE_URL;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('blob:')) {
    return DEFAULT_FAUNA_MODELS_BASE_URL;
  }
  const qSplit = trimmed.split(/[?#]/, 1)[0] ?? '';
  if (qSplit.split('/').some((seg) => seg === '..')) {
    return DEFAULT_FAUNA_MODELS_BASE_URL;
  }
  const withSlash = qSplit.endsWith('/') ? qSplit : `${qSplit}/`;
  if (withSlash.startsWith('/') || lower.startsWith('https://') || lower.startsWith('http://')) {
    return withSlash;
  }
  return DEFAULT_FAUNA_MODELS_BASE_URL;
}

/** Validates and resolves a relative `.glb` asset path under `baseUrl`. */
export function resolveSafeFaunaModelUrl(baseUrl: string, relFile: string): string | null {
  if (typeof relFile !== 'string') return null;
  const trimmed = relFile.trim();
  if (
    !trimmed ||
    trimmed.startsWith('/') ||
    trimmed.includes('://') ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    !SAFE_REL_FILE_RE.test(trimmed)
  ) {
    return null;
  }
  const segments = trimmed.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    return null;
  }
  return `${sanitizeFaunaModelsBaseUrl(baseUrl)}${trimmed}`;
}

function isFaunaBodyPlan(value: unknown): value is FaunaBodyPlan {
  return typeof value === 'string' && Object.hasOwn(FAUNA_PLAN_ID, value);
}

/** Parses and validates a `fauna/manifest.json` payload without throwing on malformed fields. */
export function parseFaunaModelsManifest(raw: unknown): FaunaModelsManifest | null {
  if (ownProp(raw, 'version') !== FAUNA_MODELS_MANIFEST_VERSION) return null;
  const rawModels = ownProp(raw, 'models');
  if (!Array.isArray(rawModels)) return null;

  const models: FaunaModelOverrideEntry[] = [];
  for (const item of rawModels) {
    const id = ownProp(item, 'id');
    const plan = ownProp(item, 'plan');
    const file = ownProp(item, 'file');
    const speciesId = ownProp(item, 'speciesId');
    const bytes = ownProp(item, 'bytes');
    const vertexCount = ownProp(item, 'vertexCount');

    if (typeof id !== 'string' || !FAUNA_ID_RE.test(id)) continue;
    if (!isFaunaBodyPlan(plan)) continue;
    if (
      typeof file !== 'string' ||
      !resolveSafeFaunaModelUrl(DEFAULT_FAUNA_MODELS_BASE_URL, file)
    ) {
      continue;
    }
    if (speciesId !== undefined && (!Number.isInteger(speciesId) || (speciesId as number) < 0)) {
      continue;
    }
    if (
      bytes !== undefined &&
      (!Number.isFinite(bytes) ||
        (bytes as number) <= 0 ||
        (bytes as number) > MAX_FAUNA_MODEL_GLB_BYTES)
    ) {
      continue;
    }
    if (
      vertexCount !== undefined &&
      (!Number.isInteger(vertexCount) || (vertexCount as number) <= 0)
    ) {
      continue;
    }

    models.push({
      id,
      plan,
      ...(typeof speciesId === 'number' ? { speciesId } : {}),
      file: file.trim(),
      ...(typeof bytes === 'number' ? { bytes } : {}),
      ...(typeof vertexCount === 'number' ? { vertexCount } : {}),
    });
  }

  return { version: FAUNA_MODELS_MANIFEST_VERSION, models };
}

/**
 * Fetches `<baseUrl>manifest.json` and any declared `.glb` override files on demand.
 * Fails silently (`[]`) when the manifest is missing (`404`), empty, invalid, or aborted.
 */
export async function loadFaunaModelOverrides(
  opts?: LoadFaunaModelOverridesOptions,
): Promise<readonly LoadedFaunaModelOverride[]> {
  const signal = opts?.signal;
  if (signal?.aborted) return [];

  const fetchImpl: FaunaModelsFetch | undefined =
    opts?.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchImpl) return [];

  const baseUrl = sanitizeFaunaModelsBaseUrl(opts?.baseUrl);
  const manifestUrl = `${baseUrl}manifest.json`;

  let manifestJson: unknown;
  try {
    const res = await fetchImpl(manifestUrl, { signal });
    if (!res.ok) {
      await safeCancelBody(res);
      return [];
    }
    manifestJson = await res.json();
  } catch {
    return [];
  }

  if (signal?.aborted) return [];
  const manifest = parseFaunaModelsManifest(manifestJson);
  if (!manifest || manifest.models.length === 0) return [];

  const allowedPlans = opts?.plans ? new Set<FaunaBodyPlan>(opts.plans) : null;
  const loadedByPlan = new Set<number>();
  const results: LoadedFaunaModelOverride[] = [];

  for (const entry of manifest.models) {
    if (signal?.aborted) break;
    if (allowedPlans && !allowedPlans.has(entry.plan)) continue;

    const planId = FAUNA_PLAN_ID[entry.plan];
    if (loadedByPlan.has(planId)) continue;

    const modelUrl = resolveSafeFaunaModelUrl(baseUrl, entry.file);
    if (!modelUrl) continue;

    try {
      const res = await fetchImpl(modelUrl, { signal });
      if (!res.ok) {
        await safeCancelBody(res);
        continue;
      }
      const lenHeader = res.headers?.get?.('content-length');
      const declaredLen = lenHeader ? Number(lenHeader) : 0;
      if (Number.isFinite(declaredLen) && declaredLen > MAX_FAUNA_MODEL_GLB_BYTES) {
        await safeCancelBody(res);
        continue;
      }
      const bytes = await res.arrayBuffer();
      if (signal?.aborted) break;
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_FAUNA_MODEL_GLB_BYTES) {
        continue;
      }
      loadedByPlan.add(planId);
      const loaded: LoadedFaunaModelOverride = {
        plan: entry.plan,
        planId,
        entry,
        bytes,
      };
      results.push(loaded);
      opts?.onOverride?.(loaded);
    } catch {
      // Ignore single-entry network or decode interruption; procedural fauna remains active.
    }
  }

  return results;
}

/**
 * Deduplicated, cancellation-safe controller for lazy loading fauna `.glb` overrides.
 * Performs zero network I/O until `ensureLoaded()` is called.
 */
export function attachFaunaModelsBridge(opts: AttachFaunaModelsBridgeOptions): FaunaModelsBridge {
  const controller = new AbortController();
  let stopped = false;
  let started = false;
  let inFlight: Promise<readonly LoadedFaunaModelOverride[]> | null = null;

  const forwardAbort = (): void => {
    controller.abort();
  };
  if (opts.signal) {
    if (opts.signal.aborted) {
      stopped = true;
      controller.abort();
    } else {
      opts.signal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  return {
    ensureLoaded() {
      if (stopped) return Promise.resolve([]);
      if (inFlight) return inFlight;
      started = true;
      inFlight = loadFaunaModelOverrides({
        ...opts,
        signal: controller.signal,
        onOverride(loaded) {
          if (stopped || controller.signal.aborted) return;
          opts.onOverride?.(loaded);
        },
      }).finally(() => {
        opts.signal?.removeEventListener('abort', forwardAbort);
      });
      return inFlight;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      opts.signal?.removeEventListener('abort', forwardAbort);
      controller.abort();
    },
    get started() {
      return started;
    },
    get stopped() {
      return stopped;
    },
  };
}
