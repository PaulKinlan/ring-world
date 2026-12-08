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
  port.addEventListener('message', fn);
  port.start?.();
  return () => port.removeEventListener?.('message', fn);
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
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}
