// Lazy on-device Expedition Journal summarizer wrapper over Chrome `Summarizer` (#4801).
import {
  attachDownloadMonitor,
  getSummarizerAvailability,
  resolveSummarizerApi,
  sanitizeBuiltinAiText,
} from './capabilities.ts';
import type {
  BuiltinAiAvailability,
  BuiltinAiDownloadProgress,
  BuiltinAiEnvironment,
  SummarizerFormat,
  SummarizerLength,
  SummarizerSessionLike,
  SummarizerType,
} from './types.ts';

const MAX_DIGEST_CHARS = 4_000;

export interface ExpeditionDigestEntry {
  readonly title?: string;
  readonly detail?: string;
  readonly ring?: string;
  readonly biome?: string;
  readonly altitudeM?: number;
}

export interface SummarizeExpeditionOptions {
  readonly env?: BuiltinAiEnvironment | null;
  readonly type?: SummarizerType;
  readonly format?: SummarizerFormat;
  readonly length?: SummarizerLength;
  readonly sharedContext?: string;
  readonly context?: string;
  readonly signal?: AbortSignal;
  readonly onDownloadProgress?: (progress: BuiltinAiDownloadProgress) => void;
}

export type SummarizeExpeditionResult =
  | {
      readonly ok: true;
      readonly summary: string;
      readonly availability: BuiltinAiAvailability;
    }
  | {
      readonly ok: false;
      readonly reason: 'unavailable' | 'aborted' | 'empty' | 'error';
      readonly availability: BuiltinAiAvailability;
      readonly error?: string;
    };

/**
 * Formats Expedition Journal entries or prose into a compact, bounded digest suitable for
 * on-device summarization.
 */
export function formatExpeditionDigestInput(
  input: string | readonly ExpeditionDigestEntry[],
  maxChars = MAX_DIGEST_CHARS,
): string {
  const limit = Math.max(64, Math.min(MAX_DIGEST_CHARS * 2, Math.floor(maxChars)));
  if (typeof input === 'string') {
    return sanitizeBuiltinAiText(input).slice(0, limit);
  }
  if (!Array.isArray(input) || input.length === 0) return '';

  const lines: string[] = [];
  let totalLen = 0;
  for (const entry of input) {
    if (!entry || typeof entry !== 'object') continue;
    const parts: string[] = [];
    if (typeof entry.title === 'string' && entry.title.trim()) {
      parts.push(sanitizeBuiltinAiText(entry.title));
    }
    if (typeof entry.ring === 'string' && entry.ring.trim()) {
      parts.push(`Ring: ${sanitizeBuiltinAiText(entry.ring)}`);
    }
    if (typeof entry.biome === 'string' && entry.biome.trim()) {
      parts.push(`Biome: ${sanitizeBuiltinAiText(entry.biome)}`);
    }
    if (typeof entry.altitudeM === 'number' && Number.isFinite(entry.altitudeM)) {
      parts.push(`Alt: ${Math.round(entry.altitudeM)}m`);
    }
    if (typeof entry.detail === 'string' && entry.detail.trim()) {
      parts.push(sanitizeBuiltinAiText(entry.detail));
    }
    if (parts.length === 0) continue;
    const line = `- ${parts.join(' | ')}`;
    if (totalLen + line.length + 1 > limit) break;
    lines.push(line);
    totalLen += line.length + 1;
  }
  return lines.join('\n');
}

export async function summarizeExpedition(
  input: string | readonly ExpeditionDigestEntry[],
  opts: SummarizeExpeditionOptions = {},
): Promise<SummarizeExpeditionResult> {
  if (opts.signal?.aborted) {
    return { ok: false, reason: 'aborted', availability: 'unavailable' };
  }

  const formatted = formatExpeditionDigestInput(input);
  if (!formatted) {
    return { ok: false, reason: 'empty', availability: 'unavailable' };
  }

  const createOpts = {
    type: opts.type ?? 'tldr',
    format: opts.format ?? 'plain-text',
    length: opts.length ?? 'short',
    ...(opts.sharedContext ? { sharedContext: opts.sharedContext } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onDownloadProgress ? { monitor: attachDownloadMonitor(opts.onDownloadProgress) } : {}),
  };

  const api = resolveSummarizerApi(opts.env);
  if (!api) {
    return { ok: false, reason: 'unavailable', availability: 'unavailable' };
  }
  const availability = await getSummarizerAvailability(createOpts, opts.env);
  if (availability === 'unavailable') {
    return { ok: false, reason: 'unavailable', availability };
  }

  let session: SummarizerSessionLike | null = null;
  try {
    session = await api.create(createOpts);
    if (opts.signal?.aborted) {
      return { ok: false, reason: 'aborted', availability };
    }
    const rawSummary = await session.summarize(formatted, {
      ...(opts.context ? { context: opts.context } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    const summary = sanitizeBuiltinAiText(rawSummary);
    if (!summary) {
      return { ok: false, reason: 'empty', availability };
    }
    return { ok: true, summary, availability };
  } catch (err: unknown) {
    if (opts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return { ok: false, reason: 'aborted', availability };
    }
    return {
      ok: false,
      reason: 'error',
      availability,
      error: err instanceof Error ? err.message : 'Summarizer failed',
    };
  } finally {
    try {
      session?.destroy?.();
    } catch {
      // Ignore cleanup failures on torn-down AI sessions.
    }
  }
}
