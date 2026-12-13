// The job pool: the render worker hands worldgen jobs to N worldgen workers, nearest
// (lowest priority number) first, a few in flight per worker so none sits idle.
//
// Wire messages (all `v: 1`), pool -> worker:
//   { type: 'job', job, payload }        a job to run
//   { type: 'cancel', job }              skip it if it has not started
//   anything sent with broadcast()       e.g. core's `setRing`
// worker -> pool:
//   { type: 'jobDone', job, result }     result's buffers travel in the transfer list
//   { type: 'jobFailed', job, error }
//   { type: 'jobSkipped', job }          the worker saw the cancel in time
import { PROTOCOL_VERSION } from '@arcward/core';
import { type HeapItem, IndexedHeap } from './heap.ts';
import { CancelledError, errorText, listen, type PortLike } from './port.ts';

export interface JobPoolOptions {
  /** Jobs sent to one worker before it answers. 2 keeps a worker busy across the round trip. */
  maxInFlightPerWorker: number;
  /** Called for malformed or unknown worker messages (development). Default silent no-op. */
  onError?(error: Error, detail?: unknown): void;
}

export interface JobPoolStats {
  queued: number;
  inFlight: number;
  done: number;
  cancelled: number;
  failed: number;
  /** Cancelled jobs the worker confirmed it never ran. */
  skipped: number;
}

interface Entry<Job, Result> extends HeapItem {
  id: number;
  priority: number;
  /** Submission order, so equal priorities run first come, first served. */
  seq: number;
  job: Job;
  transfer: Transferable[] | undefined;
  resolve(r: Result): void;
  reject(e: unknown): void;
  /** Index of the worker running it, or -1 while queued. */
  worker: number;
  cancelled: boolean;
}

type FromWorker =
  | { v: 1; type: 'jobDone'; job: number; result: unknown }
  | { v: 1; type: 'jobFailed'; job: number; error: string }
  | { v: 1; type: 'jobSkipped'; job: number };

function sanitizeMaxInFlight(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function sanitizePriority(priority: number): number {
  if (typeof priority !== 'number' || Number.isNaN(priority)) {
    return Number.POSITIVE_INFINITY;
  }
  return priority;
}

const less = (a: Entry<unknown, unknown>, b: Entry<unknown, unknown>): boolean =>
  a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq);

export class JobPool<Job, Result> {
  readonly #ports: readonly PortLike[];
  readonly #inFlight: number[];
  readonly #max: number;
  readonly #onError: (error: Error, detail?: unknown) => void;
  readonly #queue = new IndexedHeap<Entry<Job, Result>>(less);
  readonly #entries = new Map<number, Entry<Job, Result>>();
  readonly #unlisten: (() => void)[];
  #nextId = 1;
  #seq = 0;
  #closed = false;
  #done = 0;
  #cancelled = 0;
  #failed = 0;
  #skipped = 0;

  constructor(ports: PortLike[], opts: JobPoolOptions) {
    if (ports.length === 0) throw new Error('JobPool needs at least one port');
    this.#ports = ports.slice();
    this.#inFlight = ports.map(() => 0);
    this.#max = sanitizeMaxInFlight(opts.maxInFlightPerWorker);
    this.#onError = opts.onError ?? noop;
    this.#unlisten = ports.map((p, i) => listen(p, (ev) => this.#onMessage(i, ev.data)));
  }

  /** Lower `priority` runs first; ties run in submission order. */
  submit(
    job: Job,
    priority: number,
    transfer?: Transferable[],
  ): { id: number; result: Promise<Result> } {
    const id = this.#nextId++;
    if (this.#closed) {
      const result = Promise.reject(new Error('job pool closed'));
      result.catch(noop);
      return { id, result };
    }
    let resolve!: (r: Result) => void;
    let reject!: (e: unknown) => void;
    const result = new Promise<Result>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Cancelling is routine (tiles go out of view), so a cancelled job that nobody awaits
    // must not show up as an unhandled rejection in obs.
    result.catch(noop);
    const e: Entry<Job, Result> = {
      heapIndex: -1,
      id,
      priority: sanitizePriority(priority),
      seq: this.#seq++,
      job,
      transfer,
      resolve,
      reject,
      worker: -1,
      cancelled: false,
    };
    this.#entries.set(id, e);
    this.#queue.push(e);
    this.#pump();
    return { id, result };
  }

  /** Changes a queued job's priority. No effect once it has been sent to a worker. */
  reprioritise(id: number, priority: number): void {
    const e = this.#entries.get(id);
    if (!e || e.worker >= 0) return;
    e.priority = sanitizePriority(priority);
    this.#queue.update(e);
  }

  /** Drops a queued job, or tells its worker to skip it if not started. Its promise rejects with CancelledError. */
  cancel(id: number): void {
    const e = this.#entries.get(id);
    if (!e || e.cancelled) return;
    e.cancelled = true;
    this.#cancelled++;
    if (e.worker < 0) {
      this.#queue.remove(e);
      this.#entries.delete(id);
    } else {
      // Keep the entry until the worker answers, so its slot stays counted.
      try {
        this.#ports[e.worker]?.postMessage({ v: PROTOCOL_VERSION, type: 'cancel', job: id });
      } catch {
        // Dead or detached worker port: caller still receives CancelledError and close() finishes.
      }
    }
    e.reject(new CancelledError(`job ${id} cancelled`));
  }

  /** Sends one message to every worker (for example `setRing`). Nothing is transferred. */
  broadcast(msg: { v: 1; type: string }): void {
    if (this.#closed) return;
    let firstError: unknown;
    let hasError = false;
    for (const p of this.#ports) {
      try {
        p.postMessage(msg);
      } catch (err) {
        if (!hasError) {
          firstError = err;
          hasError = true;
        }
      }
    }
    if (hasError) throw firstError;
  }

  stats(): JobPoolStats {
    let inFlight = 0;
    for (const n of this.#inFlight) inFlight += n;
    return {
      queued: this.#queue.size,
      inFlight,
      done: this.#done,
      cancelled: this.#cancelled,
      failed: this.#failed,
      skipped: this.#skipped,
    };
  }

  /** Stops listening and cancels everything outstanding. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      for (const id of [...this.#entries.keys()]) this.cancel(id);
    } finally {
      for (const u of this.#unlisten) u();
      // Listeners are detached so in-flight worker replies will never arrive; release retained
      // entries and zero in-flight counts.
      this.#entries.clear();
      this.#inFlight.fill(0);
    }
  }

  #pump(): void {
    if (this.#closed) return;
    const inFlight = this.#inFlight;
    while (this.#queue.size > 0) {
      let w = -1;
      let least = this.#max;
      for (let i = 0; i < inFlight.length; i++) {
        const n = inFlight[i] as number;
        if (n < least) {
          least = n;
          w = i;
        }
      }
      if (w < 0) return;
      const e = this.#queue.pop() as Entry<Job, Result>;
      e.worker = w;
      inFlight[w] = least + 1;
      const msg = { v: PROTOCOL_VERSION, type: 'job', job: e.id, payload: e.job };
      const port = this.#ports[w] as PortLike;
      try {
        if (e.transfer) port.postMessage(msg, e.transfer);
        else port.postMessage(msg);
      } catch (err) {
        // Uncloneable job or bad transfer list: the worker never got it, so free the slot.
        inFlight[w] = least;
        this.#entries.delete(e.id);
        this.#failed++;
        e.reject(err);
      }
      e.job = undefined as never;
      e.transfer = undefined;
    }
  }

  #reportError(error: Error, detail?: unknown): void {
    try {
      this.#onError(error, detail);
    } catch {
      // Error callback failures must never propagate out of message dispatch.
    }
  }

  #onMessage(worker: number, data: unknown): void {
    if (this.#closed) return;
    const m = data as FromWorker | null;
    if (import.meta.env.DEV) {
      if (typeof m !== 'object' || m === null || m.v !== PROTOCOL_VERSION) {
        this.#reportError(new Error(`job pool: message without v: ${PROTOCOL_VERSION}`), m);
        return;
      }
    }
    if (typeof m !== 'object' || m === null) return;
    if (m.type !== 'jobDone' && m.type !== 'jobFailed' && m.type !== 'jobSkipped') {
      if (import.meta.env.DEV) this.#reportError(new Error('job pool: unknown message'), m);
      return;
    }
    const e = this.#entries.get(m.job);
    if (!e || e.worker !== worker) return;
    this.#entries.delete(m.job);
    this.#inFlight[worker] = (this.#inFlight[worker] as number) - 1;
    if (m.type === 'jobSkipped') this.#skipped++;
    else if (!e.cancelled) {
      if (m.type === 'jobDone') {
        this.#done++;
        e.resolve(m.result as Result);
      } else {
        this.#failed++;
        e.reject(new Error(m.error));
      }
    }
    this.#pump();
  }
}

function noop(): void {}

export interface JobOutput<Result> {
  result: Result;
  transfer: Transferable[];
}

export interface ServeJobsOptions {
  /** Messages that are not jobs, such as a broadcast `setRing`. */
  onMessage?(msg: unknown): void;
  /** Called for malformed incoming messages (development). Default silent no-op. */
  onError?(error: Error, detail?: unknown): void;
}

/**
 * The worker side of a JobPool. Jobs run one at a time, in the order the pool sent them,
 * each in its own task so a `cancel` that arrives meanwhile is seen before the job starts.
 * The handler may return a promise.
 */
export function serveJobs<Job, Result>(
  port: PortLike,
  handler: (job: Job) => JobOutput<Result> | Promise<JobOutput<Result>>,
  opts: ServeJobsOptions = {},
): () => void {
  const queue: { job: number; payload: Job }[] = [];
  let head = 0;
  const cancelled = new Set<number>();
  let running = false;
  let scheduled = false;
  let stopped = false;
  // A MessageChannel posts a task with no timer clamping, unlike setTimeout.
  const tick = new MessageChannel();
  const schedule = (): void => {
    if (stopped || scheduled || running) return;
    scheduled = true;
    tick.port2.postMessage(0);
  };
  const post = (msg: unknown, transfer?: Transferable[]): void => {
    if (transfer?.length) port.postMessage(msg, transfer);
    else port.postMessage(msg);
  };
  const safePost = (msg: unknown): void => {
    try {
      post(msg);
    } catch {
      // Detached or closed port during error reporting: avoid unhandled rejection in tick handler.
    }
  };
  const next = async (): Promise<void> => {
    scheduled = false;
    if (stopped || head >= queue.length) return;
    const item = queue[head] as { job: number; payload: Job };
    queue[head++] = undefined as never;
    if (head > 64 && head * 2 > queue.length) {
      queue.splice(0, head);
      head = 0;
    }
    const job = item.job;
    if (cancelled.delete(job)) {
      safePost({ v: PROTOCOL_VERSION, type: 'jobSkipped', job });
    } else {
      running = true;
      try {
        const out = await handler(item.payload);
        if (!stopped) {
          try {
            post({ v: PROTOCOL_VERSION, type: 'jobDone', job, result: out.result }, out.transfer);
          } catch (e) {
            // Uncloneable result or bad transfer list.
            safePost({ v: PROTOCOL_VERSION, type: 'jobFailed', job, error: errorText(e) });
          }
        }
      } catch (e) {
        if (!stopped)
          safePost({ v: PROTOCOL_VERSION, type: 'jobFailed', job, error: errorText(e) });
      } finally {
        running = false;
      }
    }
    if (!stopped && head < queue.length) schedule();
  };
  const onError = opts.onError ?? noop;
  const reportError = (error: Error, detail?: unknown): void => {
    try {
      onError(error, detail);
    } catch {
      // Error callback failures must never propagate out of message dispatch.
    }
  };
  tick.port1.onmessage = () => void next();
  const unlisten = listen(port, (ev) => {
    if (stopped) return;
    const m = ev.data as { v?: unknown; type?: unknown; job?: unknown; payload?: unknown };
    if (import.meta.env.DEV && (typeof m !== 'object' || m === null || m.v !== PROTOCOL_VERSION)) {
      reportError(new Error(`serveJobs: message without v: ${PROTOCOL_VERSION}`), m);
      return;
    }
    if (m?.type === 'job') {
      if (typeof m.job === 'number' && Number.isSafeInteger(m.job)) {
        queue.push({ job: m.job, payload: m.payload as Job });
        schedule();
      }
    } else if (m?.type === 'cancel') {
      if (typeof m.job === 'number' && Number.isSafeInteger(m.job)) {
        // Only remember cancels for jobs still waiting here; the rest already ran.
        for (let i = head; i < queue.length; i++)
          if (queue[i]?.job === m.job) {
            cancelled.add(m.job);
            break;
          }
      }
    } else opts.onMessage?.(m);
  });
  return () => {
    if (stopped) return;
    stopped = true;
    unlisten();
    queue.length = 0;
    head = 0;
    cancelled.clear();
    tick.port1.onmessage = null;
    tick.port1.close();
    tick.port2.close();
  };
}
