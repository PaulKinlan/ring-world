// Unit tests for dev-only `/_/sculpt/models/*` Vite middleware (#5875).
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  handleSculptModelsRequest,
  SCULPT_MODELS_BUILD_PATH,
  SCULPT_MODELS_PRESETS_PATH,
  sculptModelsMiddleware,
  WAVE44_DEV_PRESETS,
} from './sculpt-models-middleware.ts';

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
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });
  const res = {
    statusCode: 200,
    setHeader(name: string, val: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), Array.isArray(val) ? val.join(', ') : String(val));
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk) rawBody += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      resolveDone();
      return res;
    },
  } as unknown as ServerResponse;
  return { res, headers, body: () => rawBody, done };
}

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('sculptModelsMiddleware (#5875)', () => {
  it('registers strictly with apply: serve and serves preset allowlist', async () => {
    const plugin = sculptModelsMiddleware(REPO_ROOT);
    expect(plugin.apply).toBe('serve');
    expect(plugin.name).toBe('arcward-sculpt-models');

    const { res, done, body, headers } = createMockRes();
    const handled = await handleSculptModelsRequest(
      createMockReq('GET', SCULPT_MODELS_PRESETS_PATH),
      res,
      REPO_ROOT,
    );
    await done;
    expect(handled).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    const json = JSON.parse(body()) as { ok: boolean; presets: unknown[] };
    expect(json.ok).toBe(true);
    expect(json.presets).toHaveLength(WAVE44_DEV_PRESETS.length);
  });

  it('rejects non-allowlisted preset IDs with 400 and invokes real subprocess for valid SDF preset', async () => {
    const bad = createMockRes();
    await handleSculptModelsRequest(
      createMockReq('POST', SCULPT_MODELS_BUILD_PATH, JSON.stringify({ presetId: 'bad/preset' })),
      bad.res,
      REPO_ROOT,
    );
    await bad.done;
    expect(bad.res.statusCode).toBe(400);

    const good = createMockRes();
    await handleSculptModelsRequest(
      createMockReq(
        'POST',
        SCULPT_MODELS_BUILD_PATH,
        JSON.stringify({
          presetId: 'wave44/catmull-helm',
          subdivideLevel: 1,
          taubinIterations: 2,
          creaseDeg: 36,
        }),
      ),
      good.res,
      REPO_ROOT,
    );
    await good.done;
    expect(good.res.statusCode).toBe(200);
    const out = JSON.parse(good.body()) as {
      ok: boolean;
      glbBase64?: string;
      triangleCounts?: number[];
    };
    expect(out.ok).toBe(true);
    expect(out.glbBase64?.length ?? 0).toBeGreaterThan(100);
    expect(out.triangleCounts?.[0]).toBeGreaterThan(10);
  });
});
