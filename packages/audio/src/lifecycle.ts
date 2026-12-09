// Shared lifecycle teardown and playbackStats sanitization helpers for audio worklet loaders.

/** Computes sanitized non-negative underrun totals and deltas from host `playbackStats`. */
export function nextUnderrunDelta(
  rawEvents: number,
  base: number,
  prevTotal: number,
): { total: number; delta: number } {
  const safePrev = Number.isFinite(prevTotal) && prevTotal > 0 ? prevTotal : 0;
  if (!Number.isFinite(rawEvents)) return { total: safePrev, delta: 0 };
  const safeBase = Number.isFinite(base) && base > 0 ? base : 0;
  const total = Math.max(0, rawEvents - safeBase);
  const delta = total - safePrev;
  return { total, delta: Math.max(delta, 0) };
}

/**
 * Tears down an `AudioWorkletNode` and master `GainNode` safely so an error in one Web Audio
 * call (for example a closed port or already-disconnected node) never leaks remaining cleanup.
 */
export function safeTeardownWorklet(
  current: AudioWorkletNode | null,
  output: GainNode | null | undefined,
  disconnectOutput: boolean,
  sendStop: boolean,
): void {
  if (current) {
    let port: MessagePort | null = null;
    try {
      port = current.port ?? null;
    } catch {
      // Accessing .port can throw on a torn-down/hostile node proxy.
    }
    if (port) {
      if (sendStop) {
        try {
          port.postMessage({ type: 'stop' });
        } catch {
          // Port may already be closed or detached during error teardown.
        }
      }
      try {
        port.onmessage = null;
      } catch {
        // Ignore non-writable port handlers during teardown.
      }
      try {
        port.close();
      } catch {
        // Ignore closed/unclosable MessagePort errors on teardown.
      }
    }
    try {
      current.onprocessorerror = null;
    } catch {
      // Ignore non-writable handler on torn-down nodes.
    }
    try {
      current.disconnect();
    } catch {
      // Ignore InvalidStateError if the worklet node was already disconnected.
    }
  }
  if (disconnectOutput && output) {
    try {
      output.disconnect();
    } catch {
      // Ignore InvalidStateError if the output gain was already disconnected.
    }
  }
}
