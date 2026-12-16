// HTTP and WebSocket loopback proxy forwarding for `apps/web/dev/collector-proxy.ts`.
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const RETRYABLE_PROXY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const TRANSIENT_UPSTREAM_ERRORS = new Set(['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT']);

export function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v.join('; ') : v;
}

function sanitizeErrorHeader(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length && out.length < 240; i++) {
    const code = raw.charCodeAt(i);
    out += code >= 0x20 && code <= 0x7e ? (raw[i] as string) : ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function sendCollectorUnavailable(res: ServerResponse, detail?: string): void {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  res.statusCode = 503;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (detail) {
    const clean = sanitizeErrorHeader(detail);
    if (clean) res.setHeader('X-Arcward-Collector-Error', clean);
  }
  res.end(JSON.stringify({ error: 'collector unavailable' }));
}

function rewriteProxiedOrigin(
  req: Pick<IncomingMessage, 'headers'> & { readonly socket?: unknown },
  target: URL,
): string | null {
  const rawOrigin = headerValue(req.headers, 'origin')?.trim();
  const incomingHost = headerValue(req.headers, 'host')?.trim();
  if (!rawOrigin || !incomingHost) return null;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(rawOrigin);
  } catch {
    return null;
  }
  const forwardedProto = headerValue(req.headers, 'x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  const isTls = Boolean(
    req.socket &&
      typeof req.socket === 'object' &&
      (req.socket as { encrypted?: unknown }).encrypted === true,
  );
  const expectedProto =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? `${forwardedProto}:`
      : isTls
        ? 'https:'
        : 'http:';
  if (
    parsedOrigin.protocol !== expectedProto ||
    parsedOrigin.host.toLowerCase() !== incomingHost.toLowerCase()
  ) {
    return null;
  }
  return target.origin;
}

export function proxyHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  target: URL,
  attempt = 0,
): void {
  const upstreamUrl = new URL(req.url ?? '/', target);
  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined && !HOP_BY_HOP.has(k.toLowerCase())) headers[k] = v;
  }
  headers.host = upstreamUrl.host;
  if (req.headers.host) headers['x-forwarded-host'] = req.headers.host;
  const proxiedOrigin = rewriteProxiedOrigin(req, upstreamUrl);
  if (proxiedOrigin !== null) headers.origin = proxiedOrigin;

  const method = (req.method ?? 'GET').toUpperCase();
  const rawLen = req.headers['content-length'];
  const parsedLen = typeof rawLen === 'string' ? Number(rawLen.trim()) : Number.NaN;
  const hasExplicitBody =
    req.headers['transfer-encoding'] !== undefined ||
    (rawLen !== undefined && (!Number.isFinite(parsedLen) || parsedLen > 0));
  const hasBody = hasExplicitBody || (method !== 'GET' && method !== 'HEAD');
  const canRetry = attempt === 0 && !hasBody && RETRYABLE_PROXY_METHODS.has(method);

  let responded = false;
  let clientClosed = false;
  const requester = upstreamUrl.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstreamReq = requester(
    upstreamUrl,
    // Disable globalAgent keep-alive reuse across tests and short-lived dev upstreams (#6962).
    { method: req.method, headers, agent: false },
    (upstreamRes) => {
      responded = true;
      if (res.destroyed || res.writableEnded) {
        upstreamRes.resume();
        return;
      }
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  const onResClose = (): void => {
    if (!res.writableFinished) {
      clientClosed = true;
      upstreamReq.destroy();
    }
  };
  res.once('close', onResClose);
  upstreamReq.on('error', (err: NodeJS.ErrnoException) => {
    res.off('close', onResClose);
    if (clientClosed || res.destroyed || res.writableEnded) return;
    const code = typeof err?.code === 'string' ? err.code : '';
    if (canRetry && !responded && !res.headersSent && TRANSIENT_UPSTREAM_ERRORS.has(code)) {
      proxyHttpRequest(req, res, target, attempt + 1);
      return;
    }
    sendCollectorUnavailable(res);
  });
  if (!hasBody || req.readableEnded) {
    if (!req.readableEnded) req.resume();
    upstreamReq.end();
  } else {
    req.pipe(upstreamReq);
  }
}

export function proxyWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: URL,
): void {
  const port = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80;
  const proxiedOrigin = rewriteProxiedOrigin(req, target);
  const upstream: Socket = netConnect(port, target.hostname, () => {
    const rawHeaders: string[] = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i] ?? '';
      const v = req.rawHeaders[i + 1] ?? '';
      const lower = k.toLowerCase();
      if (lower === 'host') {
        rawHeaders.push(`Host: ${target.host}`);
      } else if (lower === 'origin' && proxiedOrigin !== null) {
        rawHeaders.push(`Origin: ${proxiedOrigin}`);
      } else {
        rawHeaders.push(`${k}: ${v}`);
      }
    }
    upstream.write(`${rawHeaders.join('\r\n')}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}
