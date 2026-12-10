// Thin `PortLike` adapter over browser `WebSocket` and Cloudflare `workerd` `WebSocketPair`
// (`docs/design/37-mcp-webmcp-and-shared-worlds.md`). Lets existing `Channel<In, Out>`
// (`v: 1`, `rid`, `$reply`, timeouts, `AbortSignal`) run unchanged over Hibernating WebSockets
// while also passing raw binary frames (e.g. 44-byte pose packets) with zero JSON overhead.
import {
  type LinkQualitySnapshot,
  LinkQualityTracker,
  ReconnectBackoff,
  type ReconnectBackoffConfig,
} from './link-quality.ts';
import type { PortLike } from './port.ts';

export const WS_READY_CONNECTING = 0;
export const WS_READY_OPEN = 1;
export const WS_READY_CLOSING = 2;
export const WS_READY_CLOSED = 3;

/** Default per-frame payload byte cap (64 KiB, matching `docs/design/37`). */
export const DEFAULT_WS_MAX_MESSAGE_BYTES = 65_536;
/** Default outbound queue cap while a browser WebSocket is still in `CONNECTING`. */
export const DEFAULT_WS_MAX_QUEUED = 64;

/** Structural WebSocket subset compatible with both DOM `WebSocket` and Cloudflare `workerd`. */
export interface WebSocketLike {
  readonly readyState: number;
  binaryType?: string;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close?(code?: number, reason?: string): void;
  /** Cloudflare `workerd` server-side `WebSocketPair` method. */
  accept?(): void;
  addEventListener?(type: string, listener: (ev: unknown) => void): void;
  removeEventListener?(type: string, listener: (ev: unknown) => void): void;
}

export interface WebSocketPortOptions {
  /** Maximum accepted inbound/outbound message byte size (default 64 KiB). */
  readonly maxMessageBytes?: number;
  /** Queue outbound frames while `readyState === CONNECTING` and flush on `'open'` (default true). */
  readonly queueWhileConnecting?: boolean;
  /** Maximum queued frames while connecting (default 64). */
  readonly maxQueued?: number;
  /** Call `ws.accept?.()` on construction for `workerd` server sockets (default false). */
  readonly acceptSocket?: boolean;
  /** Optional fast-path callback invoked for raw binary frames (e.g. 44-byte pose packets). */
  readonly onBinary?: (bytes: Uint8Array) => void;
  /** Whether binary frames also fire `PortLike` `'message'` listeners (default true when `onBinary` is omitted). */
  readonly deliverBinaryAsMessage?: boolean;
  /** Called on malformed JSON, oversized frames, or send/listener errors. */
  readonly onError?: (err: Error, raw?: unknown) => void;
  /** Called once when the underlying WebSocket closes. */
  readonly onClose?: (code?: number, reason?: string) => void;
  /** Optional external link-quality tracker (a bounded internal tracker is created by default). */
  readonly linkQuality?: LinkQualityTracker;
  /** Optional deterministic reconnect backoff config or instance. */
  readonly reconnectBackoff?: ReconnectBackoff | ReconnectBackoffConfig;
}

const SHARED_TEXT_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;
const MAX_WS_CLOSE_REASON_BYTES = 123;

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function utf8ByteLength(str: string): number {
  if (SHARED_TEXT_ENCODER) {
    return SHARED_TEXT_ENCODER.encode(str).byteLength;
  }
  return str.length * 2;
}

function normalizeCloseCode(code: number): number {
  if (!Number.isSafeInteger(code)) return 1000;
  if (code === 1000 || (code >= 3000 && code <= 4999)) return code;
  return 1000;
}

function truncateCloseReason(reason: string): string {
  if (typeof reason !== 'string' || reason.length === 0) return '';
  if (utf8ByteLength(reason) <= MAX_WS_CLOSE_REASON_BYTES) return reason;
  let end = Math.min(reason.length, MAX_WS_CLOSE_REASON_BYTES);
  while (end > 0 && utf8ByteLength(reason.slice(0, end)) > MAX_WS_CLOSE_REASON_BYTES) {
    end -= 1;
  }
  if (end > 0) {
    const last = reason.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return reason.slice(0, end);
}

/**
 * Adapts a browser or Cloudflare `workerd` WebSocket into `PortLike` so `new Channel(port)`
 * works identically over local workers and remote Durable Object Hibernating WebSockets.
 */
export class WebSocketPort implements PortLike {
  readonly #ws: WebSocketLike;
  readonly #maxMessageBytes: number;
  readonly #queueWhileConnecting: boolean;
  readonly #maxQueued: number;
  readonly #onBinary: ((bytes: Uint8Array) => void) | undefined;
  readonly #deliverBinaryAsMessage: boolean;
  readonly #onError: (err: Error, raw?: unknown) => void;
  readonly #onClose: ((code?: number, reason?: string) => void) | undefined;
  readonly #linkQuality: LinkQualityTracker;
  readonly #reconnectBackoff: ReconnectBackoff;
  readonly #listeners = new Set<(ev: MessageEvent) => void>();
  readonly #queue: Array<string | Uint8Array> = [];
  #disposed = false;
  #notifiedClose = false;

  constructor(ws: WebSocketLike, opts: WebSocketPortOptions = {}) {
    if (!ws || typeof ws.send !== 'function') {
      throw new RangeError('WebSocketPort: invalid WebSocket');
    }
    const safeOpts = opts ?? {};
    this.#ws = ws;
    this.#maxMessageBytes =
      safeOpts.maxMessageBytes !== undefined &&
      Number.isFinite(safeOpts.maxMessageBytes) &&
      safeOpts.maxMessageBytes > 0
        ? Math.floor(safeOpts.maxMessageBytes)
        : DEFAULT_WS_MAX_MESSAGE_BYTES;
    this.#queueWhileConnecting = safeOpts.queueWhileConnecting !== false;
    this.#maxQueued =
      safeOpts.maxQueued !== undefined &&
      Number.isFinite(safeOpts.maxQueued) &&
      safeOpts.maxQueued >= 0
        ? Math.floor(safeOpts.maxQueued)
        : DEFAULT_WS_MAX_QUEUED;
    this.#onBinary = safeOpts.onBinary;
    this.#deliverBinaryAsMessage =
      safeOpts.deliverBinaryAsMessage !== undefined
        ? safeOpts.deliverBinaryAsMessage
        : safeOpts.onBinary === undefined;
    this.#onError = safeOpts.onError ?? ((err) => console.error('[transport/ws]', err));
    this.#onClose = safeOpts.onClose;
    this.#linkQuality =
      safeOpts.linkQuality ??
      new LinkQualityTracker({ connected: ws.readyState === WS_READY_OPEN });
    this.#reconnectBackoff =
      safeOpts.reconnectBackoff instanceof ReconnectBackoff
        ? safeOpts.reconnectBackoff
        : new ReconnectBackoff(safeOpts.reconnectBackoff);

    if (safeOpts.acceptSocket && typeof ws.accept === 'function') {
      ws.accept();
    }
    // DOM `WebSocket` defaults to `'blob'`; switch to `'arraybuffer'` so binary pose frames
    // arrive synchronously without async Blob decoding.
    if ('binaryType' in ws && ws.binaryType !== 'arraybuffer') {
      try {
        ws.binaryType = 'arraybuffer';
      } catch {
        // Ignore read-only binaryType implementations.
      }
    }

    ws.addEventListener?.('open', this.#handleOpen);
    ws.addEventListener?.('message', this.#handleMessage);
    ws.addEventListener?.('close', this.#handleClose);
    ws.addEventListener?.('error', this.#handleSocketError);
  }

  get queued(): number {
    return this.#queue.length;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Records a measured ping/pong round-trip time sample (ms) on this socket's link tracker. */
  recordRttSample(rttMs: number): void {
    this.#linkQuality.recordSample(rttMs);
  }

  /** Records a timed-out ping/heartbeat probe on this socket's link tracker. */
  recordPingTimeout(): void {
    this.#linkQuality.recordTimeout();
  }

  /** Returns the current EWMA RTT, jitter, packet-loss, and link-health snapshot. */
  getLinkQuality(): LinkQualitySnapshot {
    return this.#linkQuality.getSnapshot();
  }

  /** Computes the next deterministic capped exponential reconnect delay (ms) and increments attempts. */
  nextReconnectDelayMs(): number {
    return this.#reconnectBackoff.nextDelayMs();
  }

  /** Resets the reconnect backoff attempt counter cleanly. */
  resetReconnectBackoff(): void {
    this.#reconnectBackoff.reset();
  }

  postMessage(message: unknown, _transfer?: Transferable[]): void {
    if (this.#disposed) {
      throw new Error('WebSocketPort: port is disposed');
    }
    const state = this.#ws.readyState;
    if (state >= WS_READY_CLOSING) {
      throw new Error('WebSocketPort: socket is closing or closed');
    }

    const binary = toUint8Array(message);
    let wirePayload: string | Uint8Array;
    if (binary !== null) {
      if (binary.byteLength > this.#maxMessageBytes) {
        throw new RangeError(
          `WebSocketPort: binary payload (${binary.byteLength} B) exceeds maxMessageBytes (${this.#maxMessageBytes} B)`,
        );
      }
      wirePayload = binary;
    } else {
      let json: string;
      try {
        json = JSON.stringify(message);
      } catch (err) {
        throw new TypeError(
          `WebSocketPort: message is not JSON-serializable (${err instanceof Error ? err.message : String(err)})`,
        );
      }
      if (typeof json !== 'string') {
        throw new TypeError('WebSocketPort: message serialized to undefined');
      }
      if (json.length > this.#maxMessageBytes) {
        throw new RangeError(
          `WebSocketPort: JSON payload (${json.length}+ B) exceeds maxMessageBytes (${this.#maxMessageBytes} B)`,
        );
      }
      const bytes = utf8ByteLength(json);
      if (bytes > this.#maxMessageBytes) {
        throw new RangeError(
          `WebSocketPort: JSON payload (${bytes} B) exceeds maxMessageBytes (${this.#maxMessageBytes} B)`,
        );
      }
      wirePayload = json;
    }

    if (state === WS_READY_CONNECTING) {
      if (!this.#queueWhileConnecting) {
        throw new Error('WebSocketPort: socket is not open yet');
      }
      if (this.#queue.length >= this.#maxQueued) {
        throw new RangeError(
          `WebSocketPort: outbound connect queue full (${this.#maxQueued} frames)`,
        );
      }
      // Copy queued binary payloads so callers reusing a zero-alloc scratch `Uint8Array`
      // cannot alias frames waiting for the socket to open.
      this.#queue.push(wirePayload instanceof Uint8Array ? wirePayload.slice() : wirePayload);
      return;
    }

    this.#ws.send(wirePayload);
  }

  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void {
    if (this.#disposed || type !== 'message' || typeof listener !== 'function') return;
    this.#listeners.add(listener);
  }

  removeEventListener(type: 'message', listener: (ev: MessageEvent) => void): void {
    if (type !== 'message') return;
    this.#listeners.delete(listener);
  }

  start(): void {
    // No-op: WebSocket listeners begin receiving immediately (matches PortLike contract).
  }

  /**
   * Direct ingress hook for Cloudflare Durable Object Hibernation API (`webSocketMessage(ws, msg)`),
   * letting DO handlers feed raw string/binary payloads straight into an attached `Channel`.
   */
  deliverMessage(rawData: string | ArrayBuffer | ArrayBufferView): void {
    if (this.#disposed) return;
    if (typeof rawData === 'string') {
      if (rawData.length > this.#maxMessageBytes) {
        this.#reportError(
          new RangeError(
            `WebSocketPort: inbound text frame (${rawData.length}+ B) exceeds maxMessageBytes (${this.#maxMessageBytes} B)`,
          ),
          rawData,
        );
        return;
      }
      const bytes = utf8ByteLength(rawData);
      if (bytes > this.#maxMessageBytes) {
        this.#reportError(
          new RangeError(
            `WebSocketPort: inbound text frame (${bytes} B) exceeds maxMessageBytes (${this.#maxMessageBytes} B)`,
          ),
          rawData,
        );
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch (err) {
        this.#reportError(
          err instanceof Error ? err : new SyntaxError('WebSocketPort: malformed JSON frame'),
          rawData,
        );
        return;
      }
      this.#dispatchToListeners(parsed);
      return;
    }

    const bin = toUint8Array(rawData);
    if (bin !== null) {
      if (bin.byteLength > this.#maxMessageBytes) {
        this.#reportError(
          new RangeError(
            `WebSocketPort: inbound binary frame (${bin.byteLength} B) exceeds maxMessageBytes (${this.#maxMessageBytes} B)`,
          ),
          bin,
        );
        return;
      }
      if (this.#onBinary) {
        try {
          this.#onBinary(bin);
        } catch (err) {
          this.#reportError(err instanceof Error ? err : new Error(String(err)), bin);
        }
      }
      if (this.#deliverBinaryAsMessage) {
        this.#dispatchToListeners(bin);
      }
      return;
    }

    this.#reportError(new TypeError('WebSocketPort: unsupported inbound frame payload'), rawData);
  }

  /** Removes listeners, clears any queued frames, and optionally closes the underlying socket. */
  dispose(closeSocket = false, code = 1000, reason = ''): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#linkQuality.setConnected(false);
    this.#queue.length = 0;
    this.#listeners.clear();
    try {
      this.#ws.removeEventListener?.('open', this.#handleOpen);
      this.#ws.removeEventListener?.('message', this.#handleMessage);
      this.#ws.removeEventListener?.('close', this.#handleClose);
      this.#ws.removeEventListener?.('error', this.#handleSocketError);
    } catch {
      // Ignore listener teardown failures on closed sockets.
    }
    if (
      closeSocket &&
      typeof this.#ws.close === 'function' &&
      this.#ws.readyState < WS_READY_CLOSING
    ) {
      try {
        this.#ws.close(normalizeCloseCode(code), truncateCloseReason(reason));
      } catch {
        // Ignore close errors during teardown.
      }
    }
  }

  #reportError(err: Error, raw?: unknown): void {
    try {
      this.#onError(err, raw);
    } catch {
      // Error callback failures must never propagate out of transport dispatch.
    }
  }

  #dispatchToListeners(data: unknown): void {
    const ev = { data } as MessageEvent;
    const snapshot = Array.from(this.#listeners);
    for (let i = 0; i < snapshot.length; i++) {
      if (this.#disposed) break;
      try {
        (snapshot[i] as (e: MessageEvent) => void)(ev);
      } catch (err) {
        this.#reportError(err instanceof Error ? err : new Error(String(err)), data);
      }
    }
  }

  readonly #handleOpen = (): void => {
    if (this.#disposed || this.#ws.readyState !== WS_READY_OPEN) return;
    this.#linkQuality.setConnected(true);
    this.#reconnectBackoff.reset();
    while (this.#queue.length > 0 && !this.#disposed && this.#ws.readyState === WS_READY_OPEN) {
      const next = this.#queue.shift();
      if (next === undefined) break;
      try {
        this.#ws.send(next);
      } catch (err) {
        this.#reportError(err instanceof Error ? err : new Error(String(err)), next);
      }
    }
  };

  readonly #handleMessage = (ev: unknown): void => {
    if (this.#disposed) return;
    let data: unknown;
    if (ev && typeof ev === 'object' && !Array.isArray(ev)) {
      try {
        data = (ev as { data?: unknown }).data;
      } catch {
        data = undefined;
      }
    }
    if (typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      this.deliverMessage(data);
    } else {
      this.#reportError(new TypeError('WebSocketPort: unsupported MessageEvent.data'), ev);
    }
  };

  readonly #handleClose = (ev: unknown): void => {
    this.#linkQuality.setConnected(false);
    this.#queue.length = 0;
    if (this.#notifiedClose) return;
    this.#notifiedClose = true;
    const evObj = ev && typeof ev === 'object' && !Array.isArray(ev) ? ev : null;
    let rawCode: unknown;
    let rawReason: unknown;
    if (evObj) {
      try {
        rawCode = (evObj as { code?: unknown }).code;
        rawReason = (evObj as { reason?: unknown }).reason;
      } catch {
        rawCode = undefined;
        rawReason = undefined;
      }
    }
    const code = typeof rawCode === 'number' && Number.isFinite(rawCode) ? rawCode : undefined;
    const reason = typeof rawReason === 'string' ? rawReason : undefined;
    try {
      this.#onClose?.(code, reason);
    } catch (err) {
      this.#reportError(err instanceof Error ? err : new Error(String(err)), ev);
    }
  };

  readonly #handleSocketError = (ev: unknown): void => {
    if (this.#disposed) return;
    const err = ev instanceof Error ? ev : new Error('WebSocketPort: socket error');
    this.#reportError(err, ev);
  };
}
