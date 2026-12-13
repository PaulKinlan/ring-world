// Authenticated HTTP + keepalive / sendBeacon transport for `/_/sidekick/:sidekickId/*` (#4879).
import type {
  AckTransportResult,
  HandoffRequestPayload,
  HandoffTransport,
  HandoffTransportCallOptions,
  HandoffTransportResult,
  StatusTransportResult,
  TakeBackTransportResult,
} from './types.ts';
import {
  decodeAckResponse,
  decodeHandoffResponse,
  decodeStatusResponse,
  decodeTakeBackResponse,
  encodeHandoffRequestBody,
} from './wire.ts';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type BeaconLike = (url: string, data?: BodyInit | null) => boolean;

export interface HttpHandoffTransportOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly sendBeaconImpl?: BeaconLike | null;
}

const MAX_KEEPALIVE_BYTES = 60 * 1024;

function buildHeaders(bearerToken?: string | null, withJson = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (withJson) headers['Content-Type'] = 'application/json';
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  return headers;
}

export function createHttpHandoffTransport(
  options: HttpHandoffTransportOptions = {},
): HandoffTransport {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  const fetchFn: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const beaconFn: BeaconLike | null =
    options.sendBeaconImpl !== undefined
      ? options.sendBeaconImpl
      : typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
        ? (url, data) => navigator.sendBeacon(url, data)
        : null;

  const endpoint = (sidekickId: string, action: string) =>
    `${baseUrl}/_/sidekick/${encodeURIComponent(sidekickId)}/${action}`;

  return {
    async handoff(
      sidekickId: string,
      payload: HandoffRequestPayload,
      opts: HandoffTransportCallOptions = {},
    ): Promise<HandoffTransportResult> {
      const url = endpoint(sidekickId, 'handoff');
      const body = encodeHandoffRequestBody(payload);

      // Same-origin beacon path: `sendBeacon` sends `arcward_id` cookies automatically, uses
      // `Blob(..., 'application/json')` to satisfy SidekickDO's strict `application/json` guard,
      // and avoids blocking pagehide when no custom Authorization bearer header is required.
      if (opts.useBeacon && beaconFn && !opts.bearerToken) {
        const blob = new Blob([body], { type: 'application/json' });
        if (blob.size <= MAX_KEEPALIVE_BYTES && beaconFn(url, blob)) {
          return {
            ok: true,
            active: payload.snapshot.state.queue.length > 0,
            acceptedTasks: payload.snapshot.state.queue.length,
            queuedViaBeacon: true,
          };
        }
      }

      try {
        const keepalive = Boolean(opts.keepalive) && body.length <= MAX_KEEPALIVE_BYTES;
        const resp = await fetchFn(url, {
          method: 'POST',
          credentials: 'same-origin',
          keepalive,
          headers: buildHeaders(opts.bearerToken, true),
          body,
        });
        const raw: unknown = await resp.json().catch(() => null);
        return decodeHandoffResponse(raw, resp.status);
      } catch {
        return { ok: false, status: 0, code: 'network_error' };
      }
    },

    async status(
      sidekickId: string,
      opts: HandoffTransportCallOptions = {},
    ): Promise<StatusTransportResult> {
      try {
        const resp = await fetchFn(endpoint(sidekickId, 'status'), {
          method: 'GET',
          credentials: 'same-origin',
          headers: buildHeaders(opts.bearerToken, false),
        });
        const raw: unknown = await resp.json().catch(() => null);
        return decodeStatusResponse(raw, resp.status);
      } catch {
        return { ok: false, status: 0, code: 'network_error' };
      }
    },

    async takeBack(
      sidekickId: string,
      expectedLeaseVersion: number,
      opts: HandoffTransportCallOptions = {},
    ): Promise<TakeBackTransportResult> {
      try {
        const resp = await fetchFn(endpoint(sidekickId, 'take-back'), {
          method: 'POST',
          credentials: 'same-origin',
          headers: buildHeaders(opts.bearerToken, true),
          body: JSON.stringify({ expectedLeaseVersion }),
        });
        const raw: unknown = await resp.json().catch(() => null);
        return decodeTakeBackResponse(raw, resp.status);
      } catch {
        return { ok: false, status: 0, code: 'network_error' };
      }
    },

    async ack(
      sidekickId: string,
      leaseVersion: number,
      opts: HandoffTransportCallOptions = {},
    ): Promise<AckTransportResult> {
      try {
        const resp = await fetchFn(endpoint(sidekickId, 'ack'), {
          method: 'POST',
          credentials: 'same-origin',
          keepalive: Boolean(opts.keepalive),
          headers: buildHeaders(opts.bearerToken, true),
          body: JSON.stringify({ leaseVersion }),
        });
        const raw: unknown = await resp.json().catch(() => null);
        return decodeAckResponse(raw, resp.status);
      } catch {
        return { ok: false, status: 0, code: 'network_error' };
      }
    },
  };
}
