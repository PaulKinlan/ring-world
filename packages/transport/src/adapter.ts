// Pluggable Tier-2 real-time TransportAdapter contract (`docs/design/65-client-first-layering-and-transport.md`, #5377).
// Separates reliable JSON/Channel `control` frames from unreliable/drop-oldest binary `datagrams`.
import type { LinkQualitySnapshot } from './link-quality.ts';
import type { PortLike } from './port.ts';

/** Canonical physical transport implementations (Design Doc 65 Section 4.3). */
export type TransportKind =
  | 'local-loopback'
  | 'do-websocket'
  | 'webrtc-datachannel'
  | 'webtransport';

export type TransportConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface TransportCapabilities {
  readonly kind: TransportKind;
  /** True when the datagram plane avoids TCP head-of-line blocking (UDP/QUIC datagrams). */
  readonly unreliableDatagrams: boolean;
  /** Maximum binary payload per datagram/frame in bytes before dropping. */
  readonly maxDatagramBytes: number;
  /** True when the remote peer supports Cloudflare Durable Object hibernation ($0 idle). */
  readonly hibernatable: boolean;
}

export interface RuntimeTransportCapabilities {
  readonly webSocket: boolean;
  readonly webrtcDataChannel: boolean;
  readonly webTransport: boolean;
}

/** Reliable ordered control plane compatible with `new Channel(adapter.control)`. */
export type ControlPlanePort = PortLike;

/** Best-effort binary datagram plane (e.g., 44 B `PosePacket`) with bounded drop-oldest queueing. */
export interface DatagramPlane {
  readonly maxBytes: number;
  readonly queued: number;
  readonly dropped: number;
  send(bytes: Uint8Array): boolean;
  onDatagram(listener: (bytes: Uint8Array) => void): () => void;
}

export interface TransportAdapter {
  readonly kind: TransportKind;
  readonly capabilities: TransportCapabilities;
  readonly control: ControlPlanePort;
  readonly datagrams: DatagramPlane;
  connect(signal?: AbortSignal): Promise<void>;
  state(): TransportConnectionState;
  linkQuality(): LinkQualitySnapshot;
  onControl(listener: (msg: unknown) => void): () => void;
  onDatagram(listener: (bytes: Uint8Array) => void): () => void;
  onStateChange(listener: (state: TransportConnectionState) => void): () => void;
  onError(listener: (err: Error) => void): () => void;
  close(code?: number, reason?: string): void;
}

export interface TransportEndpoint {
  /** Base HTTP(S) or WS(S) origin, e.g. `location.origin`. */
  readonly origin: string;
  /** Route path, e.g. `/_/w/:ringKey/shard/:rs/:ru/ws` or `/presence/ws`. */
  readonly path: string;
  /** Read-only neighbor shard subscription (rejects outbound datagrams). */
  readonly readOnly?: boolean;
}

export interface WebRtcSignalEnvelope {
  readonly v: 1;
  readonly type: 'rtc.offer' | 'rtc.answer' | 'rtc.ice';
  readonly toAuthorId: string;
  readonly payload: string;
}

export interface TransportConnectOptions {
  readonly endpoint: TransportEndpoint;
  readonly maxMessageBytes?: number;
  readonly preferUnreliable?: boolean;
  readonly onSignalOut?: (signal: WebRtcSignalEnvelope) => void;
}

export type TransportAdapterFactory = (opts: TransportConnectOptions) => Promise<TransportAdapter>;

function hasGlobalConstructor(env: Record<string, unknown>, key: string): boolean {
  try {
    return typeof env[key] === 'function';
  } catch {
    return false;
  }
}

/**
 * Safely probes browser/worker/Node runtime support for WebSocket, WebRTC DataChannels, and WebTransport
 * without throwing when restricted globals are absent or guarded.
 */
export function probeTransportCapabilities(
  env: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): RuntimeTransportCapabilities {
  if (!env || typeof env !== 'object') {
    return { webSocket: false, webrtcDataChannel: false, webTransport: false };
  }
  return {
    webSocket: hasGlobalConstructor(env, 'WebSocket'),
    webrtcDataChannel: hasGlobalConstructor(env, 'RTCPeerConnection'),
    webTransport: hasGlobalConstructor(env, 'WebTransport'),
  };
}
