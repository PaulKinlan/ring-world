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
  it('defaults production digests to human and supports explicit cohorts', () => {
    for (const command of ['errors', 'events', 'slow']) {
      expect(remoteUrl(args(command, '--remote'))).toContain('automation=human');
      expect(remoteUrl(args(command, '--remote', '--automation', 'agent'))).toContain(
        'automation=agent',
      );
      expect(remoteUrl(args(command, '--remote', '--automation=all'))).toContain('automation=all');
    }
    expect(() => args('errors', '--automation', 'bot')).toThrow(/automation/);
  });
  it('maps the arguments onto the admin API', () => {
    expect(remoteUrl(args('errors', '--remote', '--since', '10m', '--session', 's1'))).toBe(
      `https://arcward.app/admin/api/errors?limit=50&since=${NOW - 600_000}&session=s1&automation=human`,
    );
    expect(remoteUrl(args('events', '--remote', '--preview', '--name', 'frame.*'))).toBe(
      'https://arcward.app/admin/api/events?limit=50&db=preview&name=frame.*',
    );
    expect(remoteUrl(args('slow', '--remote', '--url', 'http://localhost:5173/'))).toBe(
      'http://localhost:5173/admin/api/slow?limit=50&budget=16.6&automation=human',
    );
  });

  it('takes the site from ARCWARD_ADMIN_URL', () => {
    const a = parseArgs(
      ['frames', '--remote', '--budget', 'laptop:16.6', '--budget', 'low:33'],
      { ARCWARD_ADMIN_URL: 'https://x.test/' },
      NOW,
    );
    const params = new URL(remoteUrl(a)).searchParams;
    expect(params.get('lowBudget')).toBe('33');
    expect(params.get('highBudget')).toBe('16.6');
    expect(() => parseArgs(['frames', '--budget', 'low:-3'])).toThrow();
    expect(() => parseArgs(['slow', '--budget', 'low:33'])).toThrow();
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

    const withContext = {
      ...row,
      data: { phase: 'render', breadcrumbs: ['init', 'draw'] },
    };
    const fc = fake(200, { rows: [withContext] });
    const ctxText = await runRemote(args('errors', '--remote'), ENV, fc.fn);
    expect(ctxText).toContain('phase');
    expect(ctxText).toContain('breadcrumbs');
    expect(JSON.parse(await runRemote(args('errors', '--remote', '--json'), ENV, fc.fn))).toEqual([
      withContext,
    ]);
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

  it('redacts Access secrets from errors, rejects CRLF tokens, and caps 32-bit setTimeout overflow', async () => {
    const tokenEnv = {
      ARCWARD_ACCESS_CLIENT_ID: 'agent-client-secret-id.access',
      ARCWARD_ACCESS_CLIENT_SECRET: 'super-secret-cf-token-value-123456',
    };
    const echoErr = fake(500, {
      error: `upstream rejected CF-Access-Client-Secret=${tokenEnv.ARCWARD_ACCESS_CLIENT_SECRET} id=${tokenEnv.ARCWARD_ACCESS_CLIENT_ID}`,
    });
    let thrown: unknown;
    try {
      await runRemote(args('errors', '--remote'), tokenEnv, echoErr.fn);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(RemoteError);
    const msg = (thrown as Error).message;
    expect(msg).not.toContain(tokenEnv.ARCWARD_ACCESS_CLIENT_SECRET);
    expect(msg).not.toContain(tokenEnv.ARCWARD_ACCESS_CLIENT_ID);
    expect(msg).toContain('[REDACTED]');

    // Network failure messages must also scrub secrets and omit raw cause headers.
    const netThrowEnv = {
      ARCWARD_ACCESS_CLIENT_ID: 'my-client-token-id',
      ARCWARD_ACCESS_CLIENT_SECRET: 'my-secret-value-xyz',
    };
    let netErr: unknown;
    try {
      await runRemote(args('errors', '--remote'), netThrowEnv, async () => {
        throw new Error(`connect failed with ${netThrowEnv.ARCWARD_ACCESS_CLIENT_SECRET}`);
      });
    } catch (e) {
      netErr = e;
    }
    expect(netErr).toBeInstanceOf(RemoteError);
    expect((netErr as Error).message).not.toContain(netThrowEnv.ARCWARD_ACCESS_CLIENT_SECRET);
    expect((netErr as Error).cause).toBeUndefined();

    // CR/LF/NUL in credentials rejected without sending headers.
    await expect(
      runRemote(
        args('errors', '--remote'),
        { ARCWARD_ACCESS_CLIENT_ID: 'ok-id', ARCWARD_ACCESS_CLIENT_SECRET: 'bad\nsecret' },
        fake(200, { rows: [] }).fn,
      ),
    ).rejects.toThrow(ArgError);

    // Timeout values > 2^31-1 ms do not wrap setTimeout to 1 ms and fire prematurely: Node turns
    // an over-range delay into 1 ms, which would abort this 30 ms response if the cap were missing.
    const slowOk = (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const t = setTimeout(
          () => resolve(new Response(JSON.stringify({ rows: [] }), { status: 200 })),
          30,
        );
        init.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            reject(init.signal?.reason ?? new DOMException('aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    const okSlow = await runRemote(args('errors', '--remote'), tokenEnv, slowOk, 1e12);
    expect(okSlow).toBe('No errors.');
  });

  it('redacts secrets before truncating error text, and replaces the longer token first', async () => {
    const secret = 'straddling-secret-token-0123456789';
    const env = {
      ARCWARD_ACCESS_CLIENT_ID: 'client-id.access',
      ARCWARD_ACCESS_CLIENT_SECRET: secret,
    };
    const messageOf = async (status: number, body: unknown, e = env) => {
      try {
        await runRemote(args('errors', '--remote'), e, fake(status, body).fn);
      } catch (err) {
        expect(err).toBeInstanceOf(RemoteError);
        return (err as Error).message;
      }
      throw new Error('expected runRemote to reject');
    };

    // The secret starts at character 190 and crosses the 200-character cut.
    const pad = 'x'.repeat(190);
    const notJson = await messageOf(500, `${pad}${secret} tail`);
    expect(notJson).toContain('not JSON');
    expect(notJson).not.toContain(secret.slice(0, 10));
    expect(notJson).toContain('[REDACT');

    // A JSON error body with no `error` field is shown as text, cut to 200 characters.
    const noErrField = await messageOf(500, { detail: `${pad.slice(0, 178)}${secret}` });
    expect(noErrField).not.toContain(secret.slice(0, 10));

    // When one token contains the other, the longer is redacted whole, leaving no tail.
    const nested = {
      ARCWARD_ACCESS_CLIENT_ID: 'nested',
      ARCWARD_ACCESS_CLIENT_SECRET: 'nested-and-much-longer-secret',
    };
    const nestedMsg = await messageOf(
      500,
      {
        error: `bad ${nested.ARCWARD_ACCESS_CLIENT_SECRET} for ${nested.ARCWARD_ACCESS_CLIENT_ID}`,
      },
      nested,
    );
    expect(nestedMsg).not.toContain('-and-much-longer-secret');
    expect(nestedMsg).not.toContain('nested');

    // Access 403/3xx and oversized responses cancel the response body stream cleanly.
    let cancelled403 = false;
    await expect(
      runRemote(args('errors', '--remote'), env, async () => {
        const s = new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(8));
          },
          cancel() {
            cancelled403 = true;
          },
        });
        return new Response(s, { status: 403 });
      }),
    ).rejects.toThrow(RemoteError);
    expect(cancelled403).toBe(true);

    let cancelledBig = false;
    await expect(
      runRemote(args('errors', '--remote'), env, async () => {
        const s = new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(64));
          },
          cancel() {
            cancelledBig = true;
          },
        });
        return new Response(s, {
          status: 200,
          headers: { 'Content-Length': String(20 * 1024 * 1024) },
        });
      }),
    ).rejects.toThrow(/exceeds/i);
    expect(cancelledBig).toBe(true);
  });
});
