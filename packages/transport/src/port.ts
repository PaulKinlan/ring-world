// What a Channel, JobPool or snapshot can talk through: a MessagePort, a Worker, or a
// worker's own global scope (pass `self as unknown as PortLike`, see core WorkerScope).

export interface PortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: 'message', listener: (ev: MessageEvent) => void): void;
  /** MessagePort only: needed once when listening with addEventListener. */
  start?(): void;
}

/** Listens for messages and returns a function that stops listening. */
export function listen(port: PortLike, fn: (ev: MessageEvent) => void): () => void {
  if (!port || typeof port.addEventListener !== 'function') {
    throw new RangeError('listen: invalid port');
  }
  if (typeof fn !== 'function') {
    throw new RangeError('listen: listener must be a function');
  }
  port.addEventListener('message', fn);
  try {
    port.start?.();
  } catch (err) {
    try {
      port.removeEventListener?.('message', fn);
    } catch {
      // Ignore rollback errors and rethrow the original start() failure.
    }
    throw err;
  }
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    try {
      port.removeEventListener?.('message', fn);
    } catch {
      // Best-effort teardown on already-closed ports.
    }
  };
}

/** Thrown into a request() promise when its timeout passes. */
export class TimeoutError extends Error {
  override name = 'TimeoutError';
}

/** Thrown into a job's result promise when the job is cancelled. */
export class CancelledError extends Error {
  override name = 'CancelledError';
}

/** Thrown into a request() promise when the other side's handler threw. */
export class RemoteError extends Error {
  override name = 'RemoteError';
}

export function errorText(e: unknown): string {
  if (e instanceof Error) {
    try {
      return `${e.name}: ${e.message}`;
    } catch {
      return 'Error';
    }
  }
  try {
    return String(e);
  } catch {
    return '[unprintable error]';
  }
}
