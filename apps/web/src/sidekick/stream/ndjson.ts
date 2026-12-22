// Streaming NDJSON line reader with bounded line buffer, UTF-8 boundary handling,
// CRLF/LF normalization, and immediate AbortSignal cancellation (Design 77 §2; #7195).

/** Default per-line character ceiling (256 KiB) preventing unbounded buffer growth on hostile streams. */
export const DEFAULT_MAX_LINE_CHARS = 256 * 1024;

export type NdjsonSource = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string>;

export interface NdjsonReadOptions {
  /** Abort reading immediately, cancelling the underlying stream reader or async iterator. */
  readonly signal?: AbortSignal;
  /** Maximum characters buffered for a single line before discarding until the next newline. */
  readonly maxLineChars?: number;
}

export type NdjsonLine =
  | { readonly ok: true; readonly line: string; readonly lineNumber: number }
  | {
      readonly ok: false;
      readonly reason: 'line_too_long';
      readonly lineNumber: number;
      readonly length: number;
    };

const ABORT_SENTINEL = Symbol('ndjson-abort');

function isReadableStream(source: NdjsonSource): source is ReadableStream<Uint8Array> {
  return typeof (source as ReadableStream<Uint8Array>).getReader === 'function';
}

function normalizeMaxLineChars(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_LINE_CHARS;
  return Math.max(1, Math.floor(value));
}

function stripTrailingCr(value: string): string {
  return value.endsWith('\r') ? value.slice(0, -1) : value;
}

async function* iterateChunks(
  source: NdjsonSource,
  signal: AbortSignal | undefined,
): AsyncGenerator<Uint8Array | string, void, void> {
  if (signal?.aborted) return;

  let abortResolve: (() => void) | null = null;
  const abortPromise = signal
    ? new Promise<typeof ABORT_SENTINEL>((resolve) => {
        abortResolve = () => resolve(ABORT_SENTINEL);
      })
    : null;

  if (isReadableStream(source)) {
    const reader = source.getReader();
    const onAbort = () => {
      abortResolve?.();
      void reader.cancel(signal?.reason).catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    let reachedEof = false;
    try {
      while (!signal?.aborted) {
        const next = abortPromise
          ? await Promise.race([reader.read(), abortPromise])
          : await reader.read();
        if (next === ABORT_SENTINEL || signal?.aborted) {
          return;
        }
        if (next.done) {
          reachedEof = true;
          return;
        }
        if (next.value !== undefined) yield next.value;
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (!reachedEof) {
        void reader.cancel(signal?.reason).catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore already-released locks.
      }
    }
    return;
  }

  const iterator = source[Symbol.asyncIterator]();
  const onAbort = () => {
    abortResolve?.();
    void iterator.return?.().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  let reachedEof = false;
  try {
    while (!signal?.aborted) {
      const next = abortPromise
        ? await Promise.race([iterator.next(), abortPromise])
        : await iterator.next();
      if (next === ABORT_SENTINEL || signal?.aborted) {
        return;
      }
      if (next.done) {
        reachedEof = true;
        return;
      }
      yield next.value;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!reachedEof) {
      void iterator.return?.().catch(() => {});
    }
  }
}

/**
 * Yields non-empty NDJSON lines from a byte stream or async chunk iterable as they arrive.
 * Splits across arbitrary chunk and UTF-8 multi-byte boundaries, drops empty lines, caps
 * memory per line to `maxLineChars`, and cancels cleanly on `AbortSignal`.
 */
export async function* readNdjsonLines(
  source: NdjsonSource,
  options: NdjsonReadOptions = {},
): AsyncGenerator<NdjsonLine, void, void> {
  const signal = options.signal;
  if (signal?.aborted) return;

  const maxLineChars = normalizeMaxLineChars(options.maxLineChars);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pendingBinary = false;
  let buffer = '';
  let discarding = false;
  let discardedLength = 0;
  let lineNumber = 1;

  function* pushText(text: string): Generator<NdjsonLine, void, void> {
    if (text.length === 0) return;
    let start = 0;
    while (start < text.length) {
      const nlIdx = text.indexOf('\n', start);
      if (nlIdx === -1) {
        const segment = text.slice(start);
        if (discarding) {
          discardedLength += segment.length;
        } else if (buffer.length + segment.length > maxLineChars) {
          // Allow one extra trailing '\r' to avoid false oversize triggers right before '\n'.
          const allowed =
            segment.endsWith('\r') && buffer.length + segment.length === maxLineChars + 1;
          if (allowed) {
            buffer += segment;
          } else {
            discarding = true;
            discardedLength = buffer.length + segment.length;
            buffer = '';
          }
        } else {
          buffer += segment;
        }
        return;
      }

      const segment = text.slice(start, nlIdx);
      start = nlIdx + 1;
      const currentLine = lineNumber;
      lineNumber += 1;

      if (discarding) {
        const cleanedLen = segment.endsWith('\r') ? segment.length - 1 : segment.length;
        const totalLength = discardedLength + Math.max(0, cleanedLen);
        discarding = false;
        discardedLength = 0;
        buffer = '';
        yield { ok: false, reason: 'line_too_long', lineNumber: currentLine, length: totalLength };
        continue;
      }

      const raw = stripTrailingCr(buffer + segment);
      buffer = '';
      if (raw.length > maxLineChars) {
        yield { ok: false, reason: 'line_too_long', lineNumber: currentLine, length: raw.length };
        continue;
      }
      if (raw.trim().length > 0) {
        yield { ok: true, line: raw, lineNumber: currentLine };
      }
    }
  }

  for await (const chunk of iterateChunks(source, signal)) {
    if (signal?.aborted) return;
    let decoded: string;
    if (typeof chunk === 'string') {
      if (pendingBinary) {
        const flushed = decoder.decode();
        pendingBinary = false;
        if (flushed) {
          for (const line of pushText(flushed)) {
            if (signal?.aborted) return;
            yield line;
          }
        }
      }
      decoded = chunk;
    } else {
      pendingBinary = true;
      decoded = decoder.decode(chunk, { stream: true });
    }
    for (const line of pushText(decoded)) {
      if (signal?.aborted) return;
      yield line;
    }
  }

  if (signal?.aborted) return;

  if (pendingBinary) {
    const flushed = decoder.decode();
    pendingBinary = false;
    for (const line of pushText(flushed)) {
      if (signal?.aborted) return;
      yield line;
    }
  }

  if (discarding) {
    yield { ok: false, reason: 'line_too_long', lineNumber, length: discardedLength };
    return;
  }

  if (buffer.length > 0) {
    const raw = stripTrailingCr(buffer);
    buffer = '';
    if (raw.length > maxLineChars) {
      yield { ok: false, reason: 'line_too_long', lineNumber, length: raw.length };
    } else if (raw.trim().length > 0) {
      yield { ok: true, line: raw, lineNumber };
    }
  }
}
