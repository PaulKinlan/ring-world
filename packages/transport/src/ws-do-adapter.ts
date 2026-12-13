// `WebSocketDoAdapter`: Phase B.3 `TransportAdapter` over `WebSocketPort` + `ReconnectBackoff` + `LinkQualityTracker`.
// Separates JSON/Channel `control` from binary `datagrams` with bounded drop-oldest backpressure and zero raw console calls.
import type {
  ControlPlanePort,
  DatagramPlane,
  TransportAdapter,
  TransportCapabilities,
  TransportConnectionState,
  TransportEndpoint,
} from './adapter.ts';
import {
  type LinkQualityOptions,
  LinkQualityTracker,
  ReconnectBackoff,
  type ReconnectBackoffConfig,
} from './link-quality.ts';
import {
  DEFAULT_WS_MAX_MESSAGE_BYTES,
  DEFAULT_WS_MAX_QUEUED,
  type WebSocketLike,
  WebSocketPort,
  WS_READY_OPEN,
} from './ws-port.ts';

/** Default bounded datagram queue size before oldest stale frames are evicted. */
export const DEFAULT_DO_DATAGRAM_QUEUE_MAX = 8;
/** Default socket send-buffer threshold (bytes) treated as congested for unreliable datagrams. */
export const DEFAULT_DO_CONGESTION_BYTES = 16_384;

export type WebSocketFactory = (
  url: string,
  ctx: { readonly signal?: AbortSignal },
) => WebSocketLike | Promise<WebSocketLike>;

export interface WebSocketDoAdapterOptions {
  readonly endpoint?: TransportEndpoint;
  readonly url?: string;
  readonly socketFactory?: WebSocketFactory;
  readonly maxMessageBytes?: number;
  readonly maxControlQueued?: number;
  readonly maxDatagramQueued?: number;
  readonly congestionBytes?: number;
  readonly autoReconnect?: boolean;
  readonly reconnectBackoff?: ReconnectBackoff | ReconnectBackoffConfig;
  readonly linkQuality?: LinkQualityTracker | LinkQualityOptions;
}

function toWebSocketUrl(opts: WebSocketDoAdapterOptions): string {
  if (typeof opts.url === 'string' && opts.url.trim().length > 0) {
    const parsed = new URL(opts.url.trim());
    if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
    else if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      throw new RangeError(`WebSocketDoAdapter: unsupported URL protocol "${parsed.protocol}"`);
    }
    return parsed.toString();
  }
  const ep = opts.endpoint ?? { origin: '', path: '/presence/ws' };
  const rawOrigin = ep.origin.trim();
  const baseStr =
    rawOrigin.length > 0
      ? rawOrigin
      : (() => {
          try {
            return globalThis.location?.origin ?? '';
          } catch {
            return '';
          }
        })();
  if (!baseStr) {
    throw new RangeError('WebSocketDoAdapter: endpoint.origin or url is required');
  }
  const base = new URL(baseStr);
  if (base.protocol === 'http:') base.protocol = 'ws:';
  else if (base.protocol === 'https:') base.protocol = 'wss:';
  if (base.protocol !== 'ws:' && base.protocol !== 'wss:') {
    throw new RangeError(`WebSocketDoAdapter: unsupported origin protocol "${base.protocol}"`);
  }
  const resolved = new URL(ep.path.trim() || '/', base);
  if (resolved.origin !== base.origin) {
    throw new RangeError('WebSocketDoAdapter: endpoint.path must stay same-origin');
  }
  return resolved.toString();
}

function readBufferedAmount(ws: WebSocketLike | null): number {
  if (!ws || typeof ws !== 'object') return 0;
  try {
    const raw = (ws as { bufferedAmount?: unknown }).bufferedAmount;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0;
  } catch {
    return 0;
  }
}

function makeControlRelay(
  dispatch: (msg: unknown) => void,
  onSend: (msg: unknown) => void,
): ControlPlanePort {
  const listeners = new Set<(ev: MessageEvent) => void>();
  return {
    postMessage(message: unknown) {
      onSend(message);
    },
    addEventListener(type: 'message', listener: (ev: MessageEvent) => void) {
      if (type === 'message' && typeof listener === 'function') listeners.add(listener);
    },
    removeEventListener(type: 'message', listener: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.delete(listener);
    },
    start() {
      // Listeners receive messages synchronously upon delivery.
    },
    get _deliver() {
      return (msg: unknown) => {
        dispatch(msg);
        const ev = { data: msg } as MessageEvent;
        for (const fn of [...listeners]) fn(ev);
      };
    },
  } as ControlPlanePort & { readonly _deliver?: (msg: unknown) => void };
}

/**
 * Creates a Phase B.3 `TransportAdapter` backed by Cloudflare Durable Object Hibernating WebSockets
 * (`WebSocketPort` + `ReconnectBackoff` + `LinkQualityTracker`).
 */
export function createWebSocketDoAdapter(opts: WebSocketDoAdapterOptions = {}): TransportAdapter {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const targetUrl = toWebSocketUrl(safeOpts);
  const readOnly = Boolean(safeOpts.endpoint?.readOnly);
  const maxBytes =
    typeof safeOpts.maxMessageBytes === 'number' &&
    Number.isFinite(safeOpts.maxMessageBytes) &&
    safeOpts.maxMessageBytes > 0
      ? Math.floor(safeOpts.maxMessageBytes)
      : DEFAULT_WS_MAX_MESSAGE_BYTES;
  const maxControlQueued =
    typeof safeOpts.maxControlQueued === 'number' &&
    Number.isFinite(safeOpts.maxControlQueued) &&
    safeOpts.maxControlQueued >= 0
      ? Math.floor(safeOpts.maxControlQueued)
      : DEFAULT_WS_MAX_QUEUED;
  const maxDatagramQueued =
    typeof safeOpts.maxDatagramQueued === 'number' &&
    Number.isFinite(safeOpts.maxDatagramQueued) &&
    safeOpts.maxDatagramQueued >= 0
      ? Math.floor(safeOpts.maxDatagramQueued)
      : DEFAULT_DO_DATAGRAM_QUEUE_MAX;
  const congestionBytes =
    typeof safeOpts.congestionBytes === 'number' &&
    Number.isFinite(safeOpts.congestionBytes) &&
    safeOpts.congestionBytes > 0
      ? Math.floor(safeOpts.congestionBytes)
      : DEFAULT_DO_CONGESTION_BYTES;
  const autoReconnect = safeOpts.autoReconnect !== false;

  const linkTracker =
    safeOpts.linkQuality instanceof LinkQualityTracker
      ? safeOpts.linkQuality
      : new LinkQualityTracker({ ...(safeOpts.linkQuality ?? {}), connected: false });
  const backoff =
    safeOpts.reconnectBackoff instanceof ReconnectBackoff
      ? safeOpts.reconnectBackoff
      : new ReconnectBackoff(safeOpts.reconnectBackoff);

  const socketFactory: WebSocketFactory =
    safeOpts.socketFactory ??
    ((u) => {
      if (typeof globalThis.WebSocket !== 'function') {
        throw new Error('WebSocketDoAdapter: global WebSocket constructor unavailable');
      }
      return new globalThis.WebSocket(u) as unknown as WebSocketLike;
    });

  const controlListeners = new Set<(msg: unknown) => void>();
  const datagramListeners = new Set<(bytes: Uint8Array) => void>();
  const stateListeners = new Set<(state: TransportConnectionState) => void>();
  const errorListeners = new Set<(err: Error) => void>();

  const controlQueue: unknown[] = [];
  const datagramQueue: Uint8Array[] = [];
  let droppedDatagrams = 0;

  let currentState: TransportConnectionState = 'idle';
  let ws: WebSocketLike | null = null;
  let port: WebSocketPort | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let connectingPromise: Promise<void> | null = null;
  let cancelPendingConnect: ((err: Error) => void) | null = null;
  let connectGeneration = 0;

  const emitError = (err: Error) => {
    for (const fn of [...errorListeners]) {
      try {
        fn(err);
      } catch {
        // Isolate user error listener exceptions.
      }
    }
  };

  const setState = (next: TransportConnectionState) => {
    if (currentState === next) return;
    currentState = next;
    linkTracker.setConnected(next === 'open');
    for (const fn of [...stateListeners]) {
      try {
        fn(next);
      } catch (err) {
        emitError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  };

  const controlPort = makeControlRelay(
    (msg) => {
      for (const fn of [...controlListeners]) {
        try {
          fn(msg);
        } catch (err) {
          emitError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    },
    (msg) => {
      if (currentState === 'closed') {
        throw new Error('WebSocketDoAdapter: transport is closed');
      }
      if (msg instanceof Uint8Array || ArrayBuffer.isView(msg) || msg instanceof ArrayBuffer) {
        throw new TypeError('WebSocketDoAdapter: send binary payloads via adapter.datagrams');
      }
      if (port && currentState === 'open' && !port.disposed) {
        port.postMessage(msg);
        return;
      }
      if (controlQueue.length >= maxControlQueued) {
        throw new RangeError(
          `WebSocketDoAdapter: outbound control queue full (${maxControlQueued})`,
        );
      }
      controlQueue.push(msg);
    },
  ) as ControlPlanePort & { readonly _deliver?: (msg: unknown) => void };

  const deliverControl = controlPort._deliver ?? (() => {});

  const clearReconnectTimer = () => {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const isSocketCongested = (): boolean =>
    !ws || ws.readyState !== WS_READY_OPEN || readBufferedAmount(ws) >= congestionBytes;

  const flushQueues = () => {
    if (!port || port.disposed || currentState !== 'open') return;
    while (controlQueue.length > 0 && port && !port.disposed && currentState === 'open') {
      const next = controlQueue.shift();
      try {
        port.postMessage(next);
      } catch (err) {
        emitError(err instanceof Error ? err : new Error(String(err)));
      }
    }
    while (datagramQueue.length > 0 && port && !port.disposed && !isSocketCongested()) {
      const next = datagramQueue.shift();
      if (!next) break;
      try {
        port.postMessage(next);
      } catch (err) {
        emitError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  };

  const detachActivePort = (closeUnderlying: boolean, code?: number, reason?: string) => {
    const activePort = port;
    port = null;
    ws = null;
    if (activePort) {
      try {
        activePort.dispose(closeUnderlying, code, reason);
      } catch {
        // Ignore teardown failures on closed sockets.
      }
    }
  };

  const openSocket = (signal?: AbortSignal): Promise<void> => {
    if (currentState === 'closed') {
      return Promise.reject(new Error('WebSocketDoAdapter: transport is closed'));
    }
    if (currentState === 'open' && port && !port.disposed) {
      return Promise.resolve();
    }
    if (connectingPromise) return connectingPromise;

    clearReconnectTimer();
    if (currentState === 'idle') setState('connecting');
    const gen = ++connectGeneration;

    let settledNow = false;
    const createdPromise = new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        settledNow = true;
        reject(new Error('WebSocketDoAdapter: connect aborted'));
        return;
      }

      let settled = false;
      const finishResolve = () => {
        if (settled) return;
        settled = true;
        settledNow = true;
        cancelPendingConnect = null;
        signal?.removeEventListener('abort', onAbort);
        connectingPromise = null;
        resolve();
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        settledNow = true;
        cancelPendingConnect = null;
        signal?.removeEventListener('abort', onAbort);
        connectingPromise = null;
        reject(err);
      };
      cancelPendingConnect = finishReject;
      const onAbort = () => {
        connectGeneration++;
        detachActivePort(true, 1000, 'aborted');
        if (currentState !== 'closed') setState('idle');
        finishReject(new Error('WebSocketDoAdapter: connect aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const failConnect = (err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        emitError(error);
        finishReject(error);
      };

      const attachSocket = (sock: WebSocketLike) => {
        if (gen !== connectGeneration || currentState === 'closed' || signal?.aborted) {
          try {
            sock.close?.(1000, 'cancelled');
          } catch {
            // Ignore teardown of superseded socket.
          }
          finishReject(new Error('WebSocketDoAdapter: connect cancelled'));
          return;
        }

        ws = sock;
        const handlePortOpen = () => {
          if (gen !== connectGeneration || currentState === 'closed') return;
          backoff.reset();
          setState('open');
          flushQueues();
          finishResolve();
        };
        const handleSocketOpen = () => {
          sock.removeEventListener?.('open', handleSocketOpen);
          handlePortOpen();
        };

        const createdPort = new WebSocketPort(sock, {
          maxMessageBytes: maxBytes,
          maxQueued: maxControlQueued + maxDatagramQueued + 8,
          deliverBinaryAsMessage: false,
          linkQuality: linkTracker,
          reconnectBackoff: backoff,
          onBinary(bytes) {
            if (currentState === 'closed') return;
            for (const fn of [...datagramListeners]) {
              try {
                fn(bytes);
              } catch (err) {
                emitError(err instanceof Error ? err : new Error(String(err)));
              }
            }
          },
          onError(err) {
            emitError(err);
          },
          onClose(code, reason) {
            if (gen !== connectGeneration || currentState === 'closed') return;
            sock.removeEventListener?.('open', handleSocketOpen);
            detachActivePort(false);
            if (!settled) {
              finishReject(
                new Error(
                  `WebSocketDoAdapter: closed before open (${code ?? 1006}${reason ? `: ${reason}` : ''})`,
                ),
              );
            }
            if (autoReconnect && code !== 1000) {
              setState('reconnecting');
              const delayMs = backoff.nextDelayMs();
              reconnectTimer = setTimeout(() => {
                reconnectTimer = undefined;
                if (currentState === 'reconnecting') {
                  void openSocket().catch((err) => {
                    emitError(err instanceof Error ? err : new Error(String(err)));
                  });
                }
              }, delayMs);
            } else {
              setState('closed');
            }
          },
        });

        createdPort.addEventListener('message', (ev) => {
          if (currentState === 'closed') return;
          deliverControl(ev.data);
        });
        port = createdPort;

        if (sock.readyState === WS_READY_OPEN) {
          handlePortOpen();
        } else {
          sock.addEventListener?.('open', handleSocketOpen);
        }
      };

      try {
        const sockOrPromise = socketFactory(targetUrl, { signal });
        if (
          sockOrPromise &&
          typeof (sockOrPromise as PromiseLike<WebSocketLike>).then === 'function'
        ) {
          Promise.resolve(sockOrPromise).then(attachSocket, failConnect);
        } else {
          attachSocket(sockOrPromise as WebSocketLike);
        }
      } catch (err) {
        failConnect(err);
      }
    });

    if (!settledNow) connectingPromise = createdPromise;
    return createdPromise;
  };

  const datagrams: DatagramPlane = {
    maxBytes,
    get queued() {
      return datagramQueue.length;
    },
    get dropped() {
      return droppedDatagrams;
    },
    send(bytes: Uint8Array): boolean {
      if (readOnly || currentState === 'closed') return false;
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
        return false;
      }
      if (currentState === 'open' && port && !port.disposed && !isSocketCongested()) {
        if (datagramQueue.length > 0) flushQueues();
        if (!isSocketCongested() && datagramQueue.length === 0) {
          try {
            port.postMessage(bytes);
            return true;
          } catch (err) {
            emitError(err instanceof Error ? err : new Error(String(err)));
            return false;
          }
        }
      }
      if (maxDatagramQueued === 0) {
        droppedDatagrams += 1;
        return false;
      }
      if (datagramQueue.length >= maxDatagramQueued) {
        datagramQueue.shift();
        droppedDatagrams += 1;
      }
      // Copy on queue so caller-owned scratch buffers (e.g. reused 44 B PosePacket views) cannot alias.
      datagramQueue.push(bytes.slice());
      return true;
    },
    onDatagram(listener) {
      if (typeof listener !== 'function') return () => {};
      datagramListeners.add(listener);
      return () => {
        datagramListeners.delete(listener);
      };
    },
  };

  const capabilities: TransportCapabilities = {
    kind: 'do-websocket',
    unreliableDatagrams: false,
    maxDatagramBytes: maxBytes,
    hibernatable: true,
  };

  return {
    kind: 'do-websocket',
    capabilities,
    control: controlPort,
    datagrams,
    connect: openSocket,
    state: () => currentState,
    linkQuality: () => linkTracker.getSnapshot(),
    onControl(listener) {
      if (typeof listener !== 'function') return () => {};
      controlListeners.add(listener);
      return () => {
        controlListeners.delete(listener);
      };
    },
    onDatagram: datagrams.onDatagram,
    onStateChange(listener) {
      if (typeof listener !== 'function') return () => {};
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    onError(listener) {
      if (typeof listener !== 'function') return () => {};
      errorListeners.add(listener);
      return () => {
        errorListeners.delete(listener);
      };
    },
    close(code = 1000, reason = '') {
      if (currentState === 'closed') return;
      connectGeneration++;
      clearReconnectTimer();
      controlQueue.length = 0;
      datagramQueue.length = 0;
      setState('closed');
      cancelPendingConnect?.(new Error('WebSocketDoAdapter: transport closed'));
      detachActivePort(true, code, reason);
      controlListeners.clear();
      datagramListeners.clear();
      stateListeners.clear();
      errorListeners.clear();
    },
  };
}
