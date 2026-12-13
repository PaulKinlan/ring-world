// Unit tests for dev-only `/_/sculpt/nano-banana` Vite middleware (`#5859`, zero network).
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  getSculptNanoBananaStatus,
  handleSculptNanoBananaRequest,
  MAX_NANO_BANANA_BODY_BYTES,
  runNanoBananaCliBridge,
  SCULPT_NANO_BANANA_GENERATE_PATH,
  SCULPT_NANO_BANANA_STATUS_PATH,
  sculptNanoBananaMiddleware,
} from './sculpt-nano-banana-middleware.ts';

function createMockReq(method: string, url: string, body?: string): IncomingMessage {
  const req = new EventEmitter() as IncomingMessage & { destroy(): void };
  req.method = method;
  req.url = url;
  req.headers = {};
  req.destroy = () => req;
  queueMicrotask(() => {
    if (body !== undefined) req.emit('data', Buffer.from(body, 'utf8'));
    req.emit('end');
  });
  return req;
}

function createMockRes() {
  const headers = new Map<string, string>();
  let rawBody = '';
  let sent = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });
  const res = {
    statusCode: 200,
    get headersSent() {
      return sent;
    },
    setHeader(name: string, val: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), Array.isArray(val) ? val.join(', ') : String(val));
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    end(chunk?: string | Buffer) {
      if (chunk) rawBody += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      sent = true;
      resolveDone();
      return res;
    },
  } as unknown as ServerResponse;
  return { res, headers, body: () => rawBody, done };
}

function makeTinyPng(size = 64): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.byteLength, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.byteLength; i++) {
      crc ^= out[i] ?? 0;
      for (let b = 0; b < 8; b++) crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    dv.setUint32(8 + data.byteLength, (crc ^ 0xffffffff) >>> 0, false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, size, false);
  idv.setUint32(4, size, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = size * 3;
  const raw = new Uint8Array(size * (1 + stride));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const q = Math.round(
        128 + 50 * Math.sin((2 * Math.PI * x) / size) * Math.cos((2 * Math.PI * y) / size),
      );
      const o = y * (1 + stride) + 1 + x * 3;
      raw[o] = q;
      raw[o + 1] = q;
      raw[o + 2] = q;
    }
  }
  const parts = [
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('sculptNanoBananaMiddleware (#5859)', () => {
  it('configures apply: serve so zero code runs in production builds', () => {
    const plugin = sculptNanoBananaMiddleware(REPO_ROOT);
    expect(plugin.apply).toBe('serve');
    expect(MAX_NANO_BANANA_BODY_BYTES).toBe(8 * 1024 * 1024);
    expect(getSculptNanoBananaStatus({}).offlineFallback).toBe(true);
    expect(typeof runNanoBananaCliBridge).toBe('function');
  });

  it('returns { configured: false, offlineFallback: true } safely when key is absent', async () => {
    const req = createMockReq('GET', SCULPT_NANO_BANANA_STATUS_PATH);
    const { res, headers, body, done } = createMockRes();
    const handled = await handleSculptNanoBananaRequest(req, res, REPO_ROOT, { env: {} });
    await done;
    expect(handled).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(JSON.parse(body())).toEqual({
      configured: false,
      offlineFallback: true,
      model: 'gemini-3.1-flash-image-preview',
      modes: ['blueprint', 'pbr-relief', 'relief-stamp'],
      keySource: 'none',
    });
  });

  it('returns configured: true without leaking API key or failing unrelated paths', async () => {
    const otherReq = createMockReq('GET', '/_/health');
    const otherRes = createMockRes();
    expect(
      await handleSculptNanoBananaRequest(otherReq, otherRes.res, REPO_ROOT, { env: {} }),
    ).toBe(false);

    const req = createMockReq('GET', SCULPT_NANO_BANANA_STATUS_PATH);
    const { res, body, done } = createMockRes();
    const fakeKey = `${'AI'}${'za'}SecretShouldNeverAppearInJson12345`;
    await handleSculptNanoBananaRequest(req, res, REPO_ROOT, {
      env: { GEMINI_API_KEY: fakeKey },
    });
    await done;
    const text = body();
    expect(text).not.toContain(fakeKey);
    expect(JSON.parse(text).configured).toBe(true);
    expect(JSON.parse(text).keySource).toBe('GEMINI_API_KEY');
  });

  it('gracefully returns 503 { configured: false, offlineFallback: true } on POST when unconfigured', async () => {
    const req = createMockReq(
      'POST',
      SCULPT_NANO_BANANA_GENERATE_PATH,
      JSON.stringify({ mode: 'blueprint', subject: 'explorer-suit' }),
    );
    const { res, body, done } = createMockRes();
    await handleSculptNanoBananaRequest(req, res, REPO_ROOT, { env: {} });
    await done;
    expect(res.statusCode).toBe(503);
    const parsed = JSON.parse(body());
    expect(parsed.configured).toBe(false);
    expect(parsed.offlineFallback).toBe(true);
    expect(parsed.errorCode).toBe('UNCONFIGURED');
  });

  it('rejects invalid payloads and processes an offline PNG plate end-to-end without API key', async () => {
    const badReq = createMockReq(
      'POST',
      SCULPT_NANO_BANANA_GENERATE_PATH,
      JSON.stringify({ mode: 'unknown-mode' }),
    );
    const badRes = createMockRes();
    await handleSculptNanoBananaRequest(badReq, badRes.res, REPO_ROOT, { env: {} });
    await badRes.done;
    expect(badRes.res.statusCode).toBe(400);

    const plateB64 = Buffer.from(makeTinyPng(64)).toString('base64');
    const okReq = createMockReq(
      'POST',
      SCULPT_NANO_BANANA_GENERATE_PATH,
      JSON.stringify({
        mode: 'pbr-relief',
        subject: 'hull armor seam test',
        size: 64,
        offlinePlateBase64: plateB64,
      }),
    );
    const okRes = createMockRes();
    await handleSculptNanoBananaRequest(okReq, okRes.res, REPO_ROOT, { env: {} });
    await okRes.done;
    expect(okRes.res.statusCode).toBe(200);
    const parsed = JSON.parse(okRes.body());
    expect(parsed.ok).toBe(true);
    expect(parsed.offline).toBe(true);
    expect(parsed.pbrRelief.size).toBe(64);
    expect(typeof parsed.pbrRelief.normalKtx2Base64).toBe('string');
    expect(parsed.provenance.sourceMdText).toContain('Id: hull-armor-seam-test');
  });
});
