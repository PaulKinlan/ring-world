// Lazy on-device Field Guide translator wrapper over Chrome `Translator` & `LanguageDetector` (#4801).
import {
  attachDownloadMonitor,
  getLanguageDetectorAvailability,
  getTranslatorAvailability,
  resolveLanguageDetectorApi,
  resolveTranslatorApi,
  sanitizeBuiltinAiText,
} from './capabilities.ts';
import type {
  BuiltinAiAvailability,
  BuiltinAiDownloadProgress,
  BuiltinAiEnvironment,
  LanguageDetectorSessionLike,
  TranslatorSessionLike,
} from './types.ts';

const BCP47_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const MAX_TRANSLATE_CHARS = 4_000;

export interface DetectLanguageOptions {
  readonly env?: BuiltinAiEnvironment | null;
  readonly signal?: AbortSignal;
  readonly minConfidence?: number;
}

export interface TranslateFieldTextOptions {
  readonly sourceLanguage?: string;
  readonly targetLanguage: string;
  readonly env?: BuiltinAiEnvironment | null;
  readonly signal?: AbortSignal;
  readonly onDownloadProgress?: (progress: BuiltinAiDownloadProgress) => void;
}

export type TranslateFieldTextResult =
  | {
      readonly ok: true;
      readonly translatedText: string;
      readonly sourceLanguage: string;
      readonly targetLanguage: string;
      readonly availability: BuiltinAiAvailability;
    }
  | {
      readonly ok: false;
      readonly reason: 'unavailable' | 'invalid-language' | 'empty' | 'aborted' | 'error';
      readonly availability: BuiltinAiAvailability;
      readonly error?: string;
    };

export function isValidBcp47Tag(tag: unknown): tag is string {
  return typeof tag === 'string' && BCP47_RE.test(tag.trim());
}

function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase();
}

function baseSubtag(tag: string): string {
  return tag.split('-')[0] ?? tag;
}

/**
 * Optionally identifies the source language via Chrome `LanguageDetector` before calling
 * `Translator` when `sourceLanguage` was not explicitly supplied.
 */
export async function detectTextLanguage(
  input: string,
  opts: DetectLanguageOptions = {},
): Promise<{ readonly detectedLanguage: string; readonly confidence: number } | null> {
  if (opts.signal?.aborted) return null;
  const cleaned = typeof input === 'string' ? sanitizeBuiltinAiText(input) : '';
  if (!cleaned) return null;

  const api = resolveLanguageDetectorApi(opts.env);
  if (!api) return null;
  const avail = await getLanguageDetectorAvailability(opts.env);
  if (avail === 'unavailable') return null;

  let session: LanguageDetectorSessionLike | null = null;
  try {
    session = await api.create({ ...(opts.signal ? { signal: opts.signal } : {}) });
    const candidates = await session.detect(cleaned.slice(0, MAX_TRANSLATE_CHARS), {
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    const minConfidence =
      typeof opts.minConfidence === 'number' && Number.isFinite(opts.minConfidence)
        ? Math.max(0, Math.min(1, opts.minConfidence))
        : 0.4;
    for (const item of candidates) {
      if (
        item &&
        isValidBcp47Tag(item.detectedLanguage) &&
        typeof item.confidence === 'number' &&
        Number.isFinite(item.confidence) &&
        item.confidence >= minConfidence
      ) {
        return {
          detectedLanguage: normalizeTag(item.detectedLanguage),
          confidence: item.confidence,
        };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    try {
      session?.destroy?.();
    } catch {
      // Ignore cleanup failures on torn-down AI sessions.
    }
  }
}

export async function translateFieldText(
  text: string,
  opts: TranslateFieldTextOptions,
): Promise<TranslateFieldTextResult> {
  if (opts.signal?.aborted) {
    return { ok: false, reason: 'aborted', availability: 'unavailable' };
  }
  const cleaned = typeof text === 'string' ? sanitizeBuiltinAiText(text) : '';
  if (!cleaned) {
    return { ok: false, reason: 'empty', availability: 'unavailable' };
  }
  if (!isValidBcp47Tag(opts.targetLanguage)) {
    return { ok: false, reason: 'invalid-language', availability: 'unavailable' };
  }
  const targetLanguage = normalizeTag(opts.targetLanguage);

  let sourceLanguage: string | null = null;
  if (opts.sourceLanguage !== undefined) {
    if (!isValidBcp47Tag(opts.sourceLanguage)) {
      return { ok: false, reason: 'invalid-language', availability: 'unavailable' };
    }
    sourceLanguage = normalizeTag(opts.sourceLanguage);
  } else {
    const detected = await detectTextLanguage(cleaned, {
      env: opts.env,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    sourceLanguage = detected?.detectedLanguage ?? 'en';
  }

  if (baseSubtag(sourceLanguage) === baseSubtag(targetLanguage)) {
    return {
      ok: true,
      translatedText: cleaned.slice(0, MAX_TRANSLATE_CHARS),
      sourceLanguage,
      targetLanguage,
      availability: 'available',
    };
  }

  const api = resolveTranslatorApi(opts.env);
  if (!api) {
    return { ok: false, reason: 'unavailable', availability: 'unavailable' };
  }
  const availability = await getTranslatorAvailability(
    { sourceLanguage, targetLanguage },
    opts.env,
  );
  if (availability === 'unavailable') {
    return { ok: false, reason: 'unavailable', availability };
  }

  let session: TranslatorSessionLike | null = null;
  try {
    session = await api.create({
      sourceLanguage,
      targetLanguage,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.onDownloadProgress
        ? { monitor: attachDownloadMonitor(opts.onDownloadProgress) }
        : {}),
    });
    if (opts.signal?.aborted) {
      return { ok: false, reason: 'aborted', availability };
    }
    const translated = sanitizeBuiltinAiText(
      await session.translate(cleaned.slice(0, MAX_TRANSLATE_CHARS), {
        ...(opts.signal ? { signal: opts.signal } : {}),
      }),
    );
    if (!translated) {
      return { ok: false, reason: 'empty', availability };
    }
    return {
      ok: true,
      translatedText: translated,
      sourceLanguage,
      targetLanguage,
      availability,
    };
  } catch (err: unknown) {
    if (opts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return { ok: false, reason: 'aborted', availability };
    }
    return {
      ok: false,
      reason: 'error',
      availability,
      error: err instanceof Error ? err.message : 'Translator failed',
    };
  } finally {
    try {
      session?.destroy?.();
    } catch {
      // Ignore cleanup failures on torn-down AI sessions.
    }
  }
}
