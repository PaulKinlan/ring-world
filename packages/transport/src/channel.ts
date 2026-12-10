// Typed messages over one port, with id-matched request/response (docs/design/14,
// "How threads talk"). Game code uses this and never touches postMessage directly, so a
// WebSocket can later carry the same messages.
//
// Rules:
// - One Channel per port end. Two Channels on the same port would share reply ids.
// - `send` allocates nothing beyond the message you pass.
// - `request` adds a numeric `rid` field to the message object it sends (no copy is made).
// - In development builds every incoming message is checked for `v === 1` and a known
//   `type`; the check is removed from production builds.
import { PROTOCOL_VERSION } from '@arcward/core';
import { errorText, listen, type PortLike, RemoteError, TimeoutError } from './port.ts';

type Msg = { type: string };
type Handler = (msg: never) => void;

/** Reserved message type for replies to `request`. */
export const REPLY_TYPE = '$reply';

/** Maximum signed 32-bit timer delay accepted by setTimeout without overflowing to 1 ms. */
const MAX_TIMEOUT_MS = 2_147_483_647;

interface Reply {
  v: 1;
  type: typeof REPLY_TYPE;
  re: number;
  ok: boolean;
  value?: unknown;
  error?: string;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: unknown): void;
  timer: ReturnType<typeof setTimeout> | undefined;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
}

export interface ChannelOptions {
  /** Every message type this end may receive. Checked in development builds only. */
  types?: readonly string[];
  /** Called for malformed or unknown messages (development) and handler errors. Default console.error. */
  onError?(error: Error, data: unknown): void;
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Marks a handle() result whose parts should be transferred, not copied. */
export class Transfer<T> {
  readonly value: T;
  readonly transfer: Transferable[];
  constructor(value: T, transfer: Transferable[]) {
    this.value = value;
    this.transfer = transfer;
  }
}
export function withTransfer<T>(value: T, transfer: Transferable[]): Transfer<T> {
  return new Transfer(value, transfer);
}

export class Channel<In extends Msg, Out extends Msg> {
  readonly #port: PortLike;
  readonly #handlers = new Map<string, Handler[]>();
  readonly #pending = new Map<number, Pending>();
  readonly #types: ReadonlySet<string> | undefined;
  readonly #onError: (error: Error, data: unknown) => void;
  readonly #unlisten: () => void;
  #nextId = 1;
  #closed = false;

  constructor(port: PortLike, opts: ChannelOptions = {}) {
    const safeOpts = opts ?? {};
    this.#port = port;
    this.#types = safeOpts.types ? new Set(safeOpts.types) : undefined;
    this.#onError = safeOpts.onError ?? ((e, d) => console.error('[transport]', e, d));
    this.#unlisten = listen(port, this.#onMessage);
  }

  send(msg: Out, transfer?: Transferable[]): void {
    if (this.#closed) return;
    if (transfer) this.#port.postMessage(msg, transfer);
    else this.#port.postMessage(msg);
  }

  on<T extends In['type']>(type: T, fn: (msg: Extract<In, { type: T }>) => void): () => void {
    if (this.#closed) return () => {};
    // Copy on change (subscribing is rare; dispatch is not).
    const list = this.#handlers.get(type);
    this.#handlers.set(type, list ? list.concat(fn as Handler) : [fn as Handler]);
    return () => {
      // Replace the array rather than splice it, so a dispatch already running over the
      // old array still reaches every listener.
      const l = this.#handlers.get(type);
      if (!l) return;
      const i = l.indexOf(fn as Handler);
      if (i < 0) return;
      const next = l.slice(0, i).concat(l.slice(i + 1));
      if (next.length === 0) this.#handlers.delete(type);
      else this.#handlers.set(type, next);
    };
  }

  /** Sends `msg` and waits for the other side to `reply` (or `handle`) it. */
  request<R>(msg: Out, transfer?: Transferable[], opts: RequestOptions = {}): Promise<R> {
    const { signal, timeoutMs } = opts ?? {};
    if (this.#closed) return Promise.reject(new Error('channel closed'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0)) {
      return Promise.reject(
        new RangeError(`Channel.request: timeoutMs must be finite and >= 0, got ${timeoutMs}`),
      );
    }
    const id = this.#nextId++;
    try {
      (msg as Out & { rid: number }).rid = id;
    } catch (e) {
      return Promise.reject(e);
    }
    return new Promise<R>((resolve, reject) => {
      const p: Pending = {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer: undefined,
        signal,
        onAbort: undefined,
      };
      if (timeoutMs !== undefined) {
        const delayMs = Math.min(timeoutMs, MAX_TIMEOUT_MS);
        p.timer = setTimeout(() => {
          this.#settle(id);
          reject(new TimeoutError(`request '${msg.type}' timed out after ${timeoutMs} ms`));
        }, delayMs);
      }
      if (signal) {
        p.onAbort = () => {
          this.#settle(id);
          reject(signal.reason);
        };
        signal.addEventListener('abort', p.onAbort, { once: true });
      }
      this.#pending.set(id, p);
      try {
        this.send(msg, transfer);
      } catch (e) {
        this.#settle(id);
        reject(e);
      }
    });
  }

  /** Answers a message that came from `request`. Does nothing if it was a plain `send`. */
  reply(req: In, value: unknown, transfer?: Transferable[]): void {
    if (this.#closed) return;
    const re = (req as In & { rid?: number }).rid;
    if (typeof re !== 'number') return;
    const r: Reply = { v: PROTOCOL_VERSION, type: REPLY_TYPE, re, ok: true, value };
    this.#port.postMessage(r, transfer ?? []);
  }

  /** Like `on`, but the handler's return value (or thrown error) goes back as the reply. */
  handle<T extends In['type']>(
    type: T,
    fn: (msg: Extract<In, { type: T }>) => unknown,
  ): () => void {
    return this.on(type, (msg) => {
      const re = (msg as { rid?: number }).rid;
      let out: unknown;
      try {
        out = fn(msg);
      } catch (e) {
        this.#replyError(re, e);
        return;
      }
      if (
        out !== null &&
        (typeof out === 'object' || typeof out === 'function') &&
        typeof (out as PromiseLike<unknown>).then === 'function'
      ) {
        try {
          (out as PromiseLike<unknown>).then(
            (v) => this.#replyValue(msg, v),
            (e) => this.#replyError(re, e),
          );
        } catch (e) {
          this.#replyError(re, e);
        }
      } else {
        this.#replyValue(msg, out);
      }
    });
  }

  /** Stops listening, releases retained handlers, and rejects every outstanding request. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#unlisten();
    } catch {
      // Isolate port unlisten failures so handlers and pending promises still tear down.
    }
    this.#handlers.clear();
    for (const [id, p] of this.#pending) {
      this.#settle(id);
      p.reject(new Error('channel closed'));
    }
  }

  /** Requests still waiting for a reply. */
  get pending(): number {
    return this.#pending.size;
  }

  #replyValue(msg: In, v: unknown): void {
    if (this.#closed) return;
    try {
      if (v instanceof Transfer) this.reply(msg, v.value, v.transfer);
      else this.reply(msg, v);
    } catch (e) {
      // Uncloneable value or bad transfer list: tell the requester instead of leaving it waiting.
      this.#replyError((msg as { rid?: number }).rid, e);
    }
  }

  #reportError(e: Error, data: unknown): void {
    try {
      this.#onError(e, data);
    } catch {
      // Error callback failures must never propagate out of message dispatch.
    }
  }

  #replyError(re: number | undefined, e: unknown): void {
    if (this.#closed) return;
    if (typeof re !== 'number') {
      this.#reportError(e instanceof Error ? e : new Error(String(e)), undefined);
      return;
    }
    const r: Reply = { v: PROTOCOL_VERSION, type: REPLY_TYPE, re, ok: false, error: errorText(e) };
    try {
      this.#port.postMessage(r);
    } catch {
      // Port closed/detached while reporting remote handler failure.
    }
  }

  #settle(id: number): Pending | undefined {
    const p = this.#pending.get(id);
    if (!p) return undefined;
    this.#pending.delete(id);
    if (p.timer !== undefined) clearTimeout(p.timer);
    if (p.signal && p.onAbort) {
      try {
        p.signal.removeEventListener('abort', p.onAbort);
      } catch {
        // Ignore AbortSignal teardown failures.
      }
    }
    return p;
  }

  readonly #onMessage = (ev: MessageEvent): void => {
    if (this.#closed) return;
    const m = ev?.data as Record<string, unknown> | null;
    const isObj = typeof m === 'object' && m !== null && !Array.isArray(m);
    const msgVersion = isObj && Object.hasOwn(m, 'v') ? m.v : undefined;
    const msgType = isObj && Object.hasOwn(m, 'type') ? m.type : undefined;
    if (import.meta.env.DEV) {
      if (!isObj || msgVersion !== PROTOCOL_VERSION) {
        this.#reportError(new Error(`message without v: ${PROTOCOL_VERSION}`), m);
        return;
      }
      if (typeof msgType !== 'string') {
        this.#reportError(new Error('message without a string type'), m);
        return;
      }
      if (msgType !== REPLY_TYPE && this.#types && !this.#types.has(msgType)) {
        this.#reportError(new Error(`unknown message type '${msgType}'`), m);
        return;
      }
    }
    if (!isObj || typeof msgType !== 'string') return;
    if (msgType === REPLY_TYPE) {
      const re = Object.hasOwn(m, 're') ? m.re : undefined;
      if (typeof re !== 'number') return;
      const p = this.#settle(re);
      if (!p) return; // timed out, aborted or closed: drop it
      const ok = Object.hasOwn(m, 'ok') ? m.ok : false;
      if (ok) {
        p.resolve(Object.hasOwn(m, 'value') ? m.value : undefined);
      } else {
        const rawErr = Object.hasOwn(m, 'error') ? m.error : undefined;
        const errMsg = typeof rawErr === 'string' && rawErr.length > 0 ? rawErr : 'remote error';
        p.reject(new RemoteError(errMsg));
      }
      return;
    }
    const list = this.#handlers.get(msgType);
    if (!list || list.length === 0) {
      if (import.meta.env.DEV) this.#reportError(new Error(`no handler for '${msgType}'`), m);
      return;
    }
    for (let i = 0; i < list.length; i++) {
      if (this.#closed) break;
      try {
        (list[i] as (msg: unknown) => void)(m);
      } catch (e) {
        this.#reportError(e instanceof Error ? e : new Error(String(e)), m);
      }
    }
  };
}
