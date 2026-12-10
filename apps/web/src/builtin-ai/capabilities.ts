// Feature detection & capability probing for Chrome Built-in AI APIs (#4801).
// Returns `'unavailable'` cleanly and keeps callers hidden when APIs are absent.
import type {
  BuiltinAiAvailability,
  BuiltinAiCapabilities,
  BuiltinAiDownloadMonitor,
  BuiltinAiDownloadProgress,
  BuiltinAiEnvironment,
  LanguageDetectorApiLike,
  LanguageModelApiLike,
  LanguageModelCreateOptions,
  SummarizerApiLike,
  SummarizerCreateOptions,
  TranslatorApiLike,
  TranslatorCreateOptions,
} from './types.ts';

/** Strips ASCII C0/C1 control characters and normalizes runs of whitespace for safe prompt/output display. */
export function sanitizeBuiltinAiText(raw: string): string {
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const isControl =
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f);
    cleaned += isControl ? ' ' : raw[i];
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

export function attachDownloadMonitor(
  onProgress?: (progress: BuiltinAiDownloadProgress) => void,
): ((monitor: BuiltinAiDownloadMonitor) => void) | undefined {
  if (!onProgress) return undefined;
  return (monitor) => {
    monitor?.addEventListener?.('downloadprogress', (ev) => {
      const loaded =
        typeof ev.loaded === 'number' && Number.isFinite(ev.loaded) ? Math.max(0, ev.loaded) : 0;
      const total =
        typeof ev.total === 'number' && Number.isFinite(ev.total) ? Math.max(0, ev.total) : 0;
      onProgress({ loaded, total });
    });
  };
}

const DEFAULT_PROBE_TIMEOUT_MS = 1_500;

/**
 * Normalizes Chrome Origin Trial / Stable Built-in AI availability strings
 * (`readily`/`after-download`/`no` as well as `available`/`downloadable`/`downloading`/`unavailable`).
 */
export function normalizeBuiltinAiAvailability(raw: unknown): BuiltinAiAvailability {
  if (typeof raw !== 'string') return 'unavailable';
  switch (raw.trim().toLowerCase()) {
    case 'available':
    case 'readily':
      return 'available';
    case 'downloadable':
    case 'after-download':
      return 'downloadable';
    case 'downloading':
      return 'downloading';
    default:
      return 'unavailable';
  }
}

export function resolveBuiltinAiEnv(env?: BuiltinAiEnvironment | null): BuiltinAiEnvironment {
  if (env && typeof env === 'object') return env;
  if (typeof globalThis === 'object' && globalThis !== null) {
    return globalThis as unknown as BuiltinAiEnvironment;
  }
  return {};
}

export function resolveSummarizerApi(env?: BuiltinAiEnvironment | null): SummarizerApiLike | null {
  const host = resolveBuiltinAiEnv(env);
  const direct = host.Summarizer ?? host.ai?.summarizer;
  return direct && typeof direct === 'object' && typeof direct.create === 'function'
    ? direct
    : null;
}

export function resolveTranslatorApi(env?: BuiltinAiEnvironment | null): TranslatorApiLike | null {
  const host = resolveBuiltinAiEnv(env);
  const api = host.Translator;
  return api && typeof api === 'object' && typeof api.create === 'function' ? api : null;
}

export function resolveLanguageDetectorApi(
  env?: BuiltinAiEnvironment | null,
): LanguageDetectorApiLike | null {
  const host = resolveBuiltinAiEnv(env);
  const api = host.LanguageDetector;
  return api && typeof api === 'object' && typeof api.create === 'function' ? api : null;
}

export function resolveLanguageModelApi(
  env?: BuiltinAiEnvironment | null,
): LanguageModelApiLike | null {
  const host = resolveBuiltinAiEnv(env);
  const api = host.LanguageModel ?? host.ai?.languageModel;
  return api && typeof api === 'object' && typeof api.create === 'function' ? api : null;
}

/** Synchronous fast check: true only if at least one Built-in AI API constructor exists. */
export function hasBuiltinAiApis(env?: BuiltinAiEnvironment | null): boolean {
  return (
    resolveSummarizerApi(env) !== null ||
    resolveTranslatorApi(env) !== null ||
    resolveLanguageDetectorApi(env) !== null ||
    resolveLanguageModelApi(env) !== null
  );
}

async function probeAvailability(
  runProbe: () => Promise<unknown>,
  timeoutMs: number,
): Promise<BuiltinAiAvailability> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      runProbe(),
      new Promise<'unavailable'>((resolve) => {
        timer = setTimeout(() => resolve('unavailable'), timeoutMs);
        (timer as unknown as { unref?: () => void }).unref?.();
      }),
    ]);
    return normalizeBuiltinAiAvailability(raw);
  } catch {
    return 'unavailable';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function getSummarizerAvailability(
  options?: SummarizerCreateOptions,
  env?: BuiltinAiEnvironment | null,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<BuiltinAiAvailability> {
  const api = resolveSummarizerApi(env);
  if (!api) return 'unavailable';
  if (typeof api.availability === 'function') {
    return probeAvailability(
      () => api.availability?.(options) ?? Promise.resolve('unavailable'),
      timeoutMs,
    );
  }
  if (typeof api.capabilities === 'function') {
    return probeAvailability(
      async () => (await api.capabilities?.())?.available ?? 'unavailable',
      timeoutMs,
    );
  }
  return 'available';
}

export async function getTranslatorAvailability(
  pair: Pick<TranslatorCreateOptions, 'sourceLanguage' | 'targetLanguage'>,
  env?: BuiltinAiEnvironment | null,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<BuiltinAiAvailability> {
  const api = resolveTranslatorApi(env);
  if (!api) return 'unavailable';
  if (typeof api.availability === 'function') {
    return probeAvailability(
      () => api.availability?.(pair) ?? Promise.resolve('unavailable'),
      timeoutMs,
    );
  }
  return 'available';
}

export async function getLanguageDetectorAvailability(
  env?: BuiltinAiEnvironment | null,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<BuiltinAiAvailability> {
  const api = resolveLanguageDetectorApi(env);
  if (!api) return 'unavailable';
  if (typeof api.availability === 'function') {
    return probeAvailability(
      () => api.availability?.() ?? Promise.resolve('unavailable'),
      timeoutMs,
    );
  }
  return 'available';
}

export async function getLanguageModelAvailability(
  options?: LanguageModelCreateOptions,
  env?: BuiltinAiEnvironment | null,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<BuiltinAiAvailability> {
  const api = resolveLanguageModelApi(env);
  if (!api) return 'unavailable';
  if (typeof api.availability === 'function') {
    return probeAvailability(
      () => api.availability?.(options) ?? Promise.resolve('unavailable'),
      timeoutMs,
    );
  }
  if (typeof api.capabilities === 'function') {
    return probeAvailability(
      async () => (await api.capabilities?.())?.available ?? 'unavailable',
      timeoutMs,
    );
  }
  return 'available';
}

export interface DetectBuiltinAiOptions {
  readonly env?: BuiltinAiEnvironment | null;
  readonly summarizerOptions?: SummarizerCreateOptions;
  readonly translatorPair?: Pick<TranslatorCreateOptions, 'sourceLanguage' | 'targetLanguage'>;
  readonly languageModelOptions?: LanguageModelCreateOptions;
  readonly timeoutMs?: number;
}

/**
 * Lazily probes Chrome Built-in AI readiness (`Summarizer`, `Translator`, `LanguageDetector`,
 * and `LanguageModel`) without triggering downloads or throwing in unsupported browsers.
 */
export async function detectBuiltinAiCapabilities(
  opts: DetectBuiltinAiOptions = {},
): Promise<BuiltinAiCapabilities> {
  const env = opts.env;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_PROBE_TIMEOUT_MS;
  const supported = hasBuiltinAiApis(env);
  if (!supported) {
    return {
      supported: false,
      anyUsable: false,
      summarizer: 'unavailable',
      translator: 'unavailable',
      languageDetector: 'unavailable',
      languageModel: 'unavailable',
    };
  }

  const pair = opts.translatorPair ?? { sourceLanguage: 'en', targetLanguage: 'es' };
  const [summarizer, translator, languageDetector, languageModel] = await Promise.all([
    getSummarizerAvailability(opts.summarizerOptions, env, timeoutMs),
    getTranslatorAvailability(pair, env, timeoutMs),
    getLanguageDetectorAvailability(env, timeoutMs),
    getLanguageModelAvailability(opts.languageModelOptions, env, timeoutMs),
  ]);

  const anyUsable =
    summarizer !== 'unavailable' || translator !== 'unavailable' || languageModel !== 'unavailable';

  return {
    supported,
    anyUsable,
    summarizer,
    translator,
    languageDetector,
    languageModel,
  };
}
