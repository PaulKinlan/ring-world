import { describe, expect, it } from 'vitest';
import { ArgError, parseArgs } from './args.ts';
import { RemoteError, remoteUrl, runRemote } from './remote.ts';

const NOW = 1_800_000_000_000;
const ENV = { ARCWARD_ACCESS_CLIENT_ID: 'id.access', ARCWARD_ACCESS_CLIENT_SECRET: 's3cret' };
const args = (...argv: string[]) => parseArgs(argv, {}, NOW);

function fake(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { fn, calls };
}

describe('remoteUrl', () => {
  it('maps the arguments onto the admin API', () => {
    expect(remoteUrl(args('errors', '--remote', '--since', '10m', '--session', 's1'))).toBe(
      `https://arcward.app/admin/api/errors?limit=50&since=${NOW - 600_000}&session=s1`,
    );
    expect(remoteUrl(args('events', '--remote', '--preview', '--name', 'frame.*'))).toBe(
      'https://arcward.app/admin/api/events?limit=50&db=preview&name=frame.*',
    );
    expect(remoteUrl(args('slow', '--remote', '--url', 'http://localhost:5173/'))).toBe(
      'http://localhost:5173/admin/api/slow?limit=50&budget=16.6',
    );
  });

  it('takes the site from ARCWARD_ADMIN_URL', () => {
    const a = parseArgs(['frames', '--remote'], { ARCWARD_ADMIN_URL: 'https://x.test/' }, NOW);
    expect(remoteUrl(a)).toMatch(/^https:\/\/x\.test\/admin\/api\/frames\?/);
  });

  it('refuses combinations that cannot work', () => {
    expect(() => args('--follow', '--remote')).toThrow(ArgError);
    expect(() => args('errors', '--preview')).toThrow(/needs --remote/);
    expect(() => args('errors', '--remote', '--db', 'x.sqlite')).toThrow(/do not go together/);
  });
});

describe('runRemote', () => {
  it('sends the service token and prints rows like the local command', async () => {
    const row = {
      id: '1',
      fingerprint: 'f',
      first_seen: NOW,
      last_seen: NOW,
      count: 2,
      message: 'boom',
      stack: null,
      build: 'b1',
      gen: null,
      address: null,
      gpu: null,
      thread: 'sim',
      session: 's1',
    };
    const f = fake(200, { rows: [row] });
    const out = await runRemote(args('errors', '--remote'), ENV, f.fn);
    expect(out).toContain('x2  [sim]  boom');
    expect(f.calls[0]?.init.headers).toEqual({
      'CF-Access-Client-Id': 'id.access',
      'CF-Access-Client-Secret': 's3cret',
    });
    expect(JSON.parse(await runRemote(args('errors', '--remote', '--json'), ENV, f.fn))).toEqual([
      row,
    ]);

    const mapped = {
      ...row,
      stack: 'at a (/assets/index.js:1:10)',
      resolved_stack: 'at renderFrame (packages/render/src/frame.ts:99:4)',
    };
    const fm = fake(200, { rows: [mapped] });
    expect(await runRemote(args('errors', '--remote'), ENV, fm.fn)).toContain(
      'at renderFrame (packages/render/src/frame.ts:99:4)',
    );
    expect(await runRemote(args('errors', '--remote', '--raw-stack'), ENV, fm.fn)).toContain(
      'at a (/assets/index.js:1:10)',
    );
  });

  it('passes slow reports through', async () => {
    const f = fake(200, { db: 'prod', budget: 16.6, frames: [], hists: [] });
    expect(await runRemote(args('slow', '--remote'), ENV, f.fn)).toBe('No frames over 16.6 ms.');
  });

  it('says what is missing or refused', async () => {
    await expect(runRemote(args('errors', '--remote'), {}, fake(200, {}).fn)).rejects.toThrow(
      /ARCWARD_ACCESS_CLIENT_ID/,
    );
    await expect(runRemote(args('errors', '--remote'), ENV, fake(302, '').fn)).rejects.toThrow(
      /not accepted/,
    );
    await expect(runRemote(args('errors', '--remote'), ENV, fake(403, 'no').fn)).rejects.toThrow(
      RemoteError,
    );
    await expect(
      runRemote(args('errors', '--remote'), ENV, fake(404, { error: 'not found' }).fn),
    ).rejects.toThrow(/404: not found/);
    await expect(
      runRemote(args('errors', '--remote'), ENV, fake(500, '<html>').fn),
    ).rejects.toThrow(/not JSON/);
  });

  it('wraps network errors, applies an AbortSignal timeout, and guards malformed JSON shapes (#521)', async () => {
    const netFail = async (_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      throw new TypeError('fetch failed');
    };
    await expect(runRemote(args('errors', '--remote'), ENV, netFail)).rejects.toThrow(RemoteError);

    const stall = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new DOMException('aborted', 'AbortError')),
          { once: true },
        );
      });
    await expect(runRemote(args('errors', '--remote'), ENV, stall, 20)).rejects.toThrow(
      RemoteError,
    );

    // Valid non-object JSON on both error and OK responses must throw RemoteError instead of TypeError.
    await expect(
      runRemote(args('errors', '--remote'), ENV, fake(500, JSON.stringify(null)).fn),
    ).rejects.toThrow(RemoteError);
    await expect(
      runRemote(args('errors', '--remote'), ENV, fake(502, JSON.stringify('bad gateway')).fn),
    ).rejects.toThrow(RemoteError);
    await expect(
      runRemote(args('errors', '--remote'), ENV, fake(200, JSON.stringify(null)).fn),
    ).rejects.toThrow(RemoteError);
    await expect(
      runRemote(args('errors', '--remote'), ENV, fake(200, JSON.stringify([])).fn),
    ).rejects.toThrow(RemoteError);
    await expect(
      runRemote(args('errors', '--remote'), ENV, fake(200, JSON.stringify('ok')).fn),
    ).rejects.toThrow(RemoteError);

    // HTTP 200 objects missing expected array fields must throw RemoteError rather than crashing formatters.
    await expect(runRemote(args('errors', '--remote'), ENV, fake(200, {}).fn)).rejects.toThrow(
      RemoteError,
    );
    await expect(
      runRemote(args('slow', '--remote'), ENV, fake(200, { budget: 16.6 }).fn),
    ).rejects.toThrow(RemoteError);
  });

  it('guards nullish args/env, non-finite query params, and >32-bit timeoutMs wrap-to-1ms', async () => {
    expect(() => remoteUrl(null as never)).toThrow(ArgError);
    await expect(
      runRemote(args('errors', '--remote'), null as never, fake(200, {}).fn),
    ).rejects.toThrow(ArgError);
    const nanArgs = {
      ...args('slow', '--remote'),
      since: Number.NaN,
      limit: -5,
      budget: Number.NaN,
    };
    const url = remoteUrl(nanArgs);
    expect(url).toContain('limit=50');
    expect(url).toContain('budget=16.6');
    expect(url).not.toContain('since=');

    // Timeout > 2^31 - 1 ms must clamp to MAX_INTERVAL_MS instead of wrapping to 1 ms in Node setTimeout.
    const slowOk = async (_u: string, init: RequestInit) => {
      await new Promise((r) => setTimeout(r, 15));
      expect(init.signal?.aborted).toBe(false);
      return new Response(JSON.stringify({ rows: [] }), { status: 200 });
    };
    expect(await runRemote(args('errors', '--remote'), ENV, slowOk, 3_000_000_000)).toBe(
      'No errors.',
    );
  });
});
