// Shared lifecycle teardown and playbackStats sanitization helpers for audio worklet loaders.

/** Computes sanitized non-negative underrun totals and deltas from host `playbackStats`. */
export function nextUnderrunDelta(
  rawEvents: number,
  base: number,
  prevTotal: number,
): { total: number; delta: number } {
  if (!Number.isFinite(rawEvents)) return { total: prevTotal, delta: 0 };
  const total = Math.max(0, rawEvents - base);
  const delta = total - prevTotal;
  return { total, delta: Math.max(delta, 0) };
}

/**
 * Tears down an `AudioWorkletNode` and master `GainNode` safely so an error in one Web Audio
 * call (for example a closed port or already-disconnected node) never leaks remaining cleanup.
 */
export function safeTeardownWorklet(
  current: AudioWorkletNode | null,
  output: GainNode,
  disconnectOutput: boolean,
  sendStop: boolean,
): void {
  if (current) {
    if (sendStop) {
      try {
        current.port.postMessage({ type: 'stop' });
      } catch {
        // Port may already be closed or detached during error teardown.
      }
    }
    current.port.onmessage = null;
    current.onprocessorerror = null;
    try {
      current.port.close();
    } catch {
      // Ignore closed/unclosable MessagePort errors on teardown.
    }
    try {
      current.disconnect();
    } catch {
      // Ignore InvalidStateError if the worklet node was already disconnected.
    }
  }
  if (disconnectOutput) {
    try {
      output.disconnect();
    } catch {
      // Ignore InvalidStateError if the output gain was already disconnected.
    }
  }
}
