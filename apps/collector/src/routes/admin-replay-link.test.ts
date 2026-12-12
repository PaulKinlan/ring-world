import { describe, expect, it } from 'vitest';
import { adminPage } from './admin-page.ts';
import {
  buildAdminReplayClientScript,
  buildLocalReplayUrl,
  extractReplayTraceFromRecord,
  MAX_REPLAY_URL_PARAM_CHARS,
} from './admin-replay-link.ts';

describe('admin-replay-link (#5454)', () => {
  it('exports MAX_REPLAY_URL_PARAM_CHARS = 8192 and builds validated localhost replay URLs', () => {
    expect(MAX_REPLAY_URL_PARAM_CHARS).toBe(8192);

    const trace = 'QVJBUkFCQ0RFRmdoaWprbG1ub3A_-123';
    expect(
      buildLocalReplayUrl({
        address: '/r/amber-hollow?class=great',
        encodedReplay: trace,
      }),
    ).toEqual({
      url: `http://localhost:5173/r/amber-hollow?class=great&flags=crash-replay&replay=${trace}`,
      truncated: false,
      targetOrigin: 'http://localhost:5173',
    });

    // Preserves existing ?flags=... without duplicating crash-replay and supports /w/ + 127.0.0.1.
    expect(
      buildLocalReplayUrl({
        address: '/w/velvet-tide?flags=first-light,clean',
        encodedReplay: trace,
        localOrigin: 'http://127.0.0.1:4173',
      }),
    ).toEqual({
      url: `http://127.0.0.1:4173/w/velvet-tide?flags=first-light%2Cclean%2Ccrash-replay&replay=${trace}`,
      truncated: false,
      targetOrigin: 'http://127.0.0.1:4173',
    });

    // Supports empty localOrigin for relative URLs and defaults nullish/blank addresses to /r/amber-hollow.
    expect(
      buildLocalReplayUrl({
        address: null,
        encodedReplay: trace,
        localOrigin: '',
      }),
    ).toEqual({
      url: `/r/amber-hollow?flags=crash-replay&replay=${trace}`,
      truncated: false,
      targetOrigin: '',
    });
  });

  it('rejects open-redirect, XSS, path-traversal, and malformed replay parameters', () => {
    const trace = 'QVJBUkFCQ0RFRg';

    // Invalid addresses
    expect(
      buildLocalReplayUrl({ address: 'javascript:alert(1)', encodedReplay: trace }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({ address: '//evil.example/r/amber', encodedReplay: trace }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({ address: 'https://evil.example/r/amber', encodedReplay: trace }),
    ).toBeNull();
    expect(buildLocalReplayUrl({ address: '/r/../admin', encodedReplay: trace })).toBeNull();
    expect(buildLocalReplayUrl({ address: '/r/amber\\hollow', encodedReplay: trace })).toBeNull();
    expect(buildLocalReplayUrl({ address: '/admin#errors', encodedReplay: trace })).toBeNull();
    expect(buildLocalReplayUrl({ address: '/r/', encodedReplay: trace })).toBeNull();
    expect(buildLocalReplayUrl({ address: '/r/amber\nhollow', encodedReplay: trace })).toBeNull();

    // Invalid localOrigin
    expect(
      buildLocalReplayUrl({
        address: '/r/amber-hollow',
        encodedReplay: trace,
        localOrigin: 'https://attacker.example',
      }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({
        address: '/r/amber-hollow',
        encodedReplay: trace,
        localOrigin: 'http://localhost.attacker.example:5173',
      }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({
        address: '/r/amber-hollow',
        encodedReplay: trace,
        localOrigin: 'http://user:pass@localhost:5173',
      }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({
        address: '/r/amber-hollow',
        encodedReplay: trace,
        localOrigin: 'http://localhost:5173/path',
      }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({
        address: '/r/amber-hollow',
        encodedReplay: trace,
        localOrigin: 'javascript:alert(1)',
      }),
    ).toBeNull();

    // Invalid encodedReplay
    expect(buildLocalReplayUrl({ address: '/r/amber-hollow', encodedReplay: '' })).toBeNull();
    expect(
      buildLocalReplayUrl({ address: '/r/amber-hollow', encodedReplay: 'abc=123' }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({ address: '/r/amber-hollow', encodedReplay: 'abc+def/ghi' }),
    ).toBeNull();
    expect(
      buildLocalReplayUrl({ address: '/r/amber-hollow', encodedReplay: 'abc def' }),
    ).toBeNull();
  });

  it('flags oversized traces with truncated: true instead of emitting an oversized replay query', () => {
    const oversized = 'A'.repeat(MAX_REPLAY_URL_PARAM_CHARS + 1);
    const res = buildLocalReplayUrl({
      address: '/r/amber-hollow?class=orbital',
      encodedReplay: oversized,
    });
    expect(res).toEqual({
      url: 'http://localhost:5173/r/amber-hollow?class=orbital&flags=crash-replay',
      truncated: true,
      targetOrigin: 'http://localhost:5173',
    });
    expect(res?.url.includes('replay=')).toBe(false);
  });

  it('extracts valid base64url crash replays across error and report schemas without prototype pollution', () => {
    expect(extractReplayTraceFromRecord({ data_json: '{"replay":"QVJBUkFC"}' })).toBe('QVJBUkFC');
    expect(extractReplayTraceFromRecord({ data: { crashReplay: 'QVJBUkFC_1-2' } })).toBe(
      'QVJBUkFC_1-2',
    );
    expect(extractReplayTraceFromRecord({ crashReplay: 'QVJBUkFCQ0Q' })).toBe('QVJBUkFCQ0Q');
    expect(
      extractReplayTraceFromRecord({
        body: { crash_report_api: { replay: 'QVJBUkZPTw' } },
      }),
    ).toBe('QVJBUkZPTw');
    expect(
      extractReplayTraceFromRecord({
        body_json: JSON.stringify({ d: { replay: 'QVJBUkJBUg' } }),
      }),
    ).toBe('QVJBUkJBUg');

    // Rejects inherited/polluted prototype properties and invalid strings.
    const inherited = Object.create({ replay: 'INHERITED_TRACE' }) as Record<string, unknown>;
    expect(extractReplayTraceFromRecord(inherited)).toBeNull();
    expect(
      extractReplayTraceFromRecord({ data_json: '{"__proto__":{"replay":"EVIL"}}' }),
    ).toBeNull();
    expect(extractReplayTraceFromRecord({ replay: 'has spaces!@' })).toBeNull();
    expect(extractReplayTraceFromRecord({ data_json: '{broken' })).toBeNull();
  });

  it('wires Replay Locally and Copy Trace helpers into adminPage cleanly without unsafe innerHTML', async () => {
    const html = adminPage('paul@example.com', 'dev');
    expect(html).toContain('Replay Locally');
    expect(html).toContain('Copy Trace');
    expect(html).toContain('buildLocalReplayUrl');
    expect(html).not.toMatch(/\.innerHTML\s*=/);

    // Execute generated pure-DOM client helpers directly for normal and oversized rows.
    const copied: string[] = [];
    const el = (tag: string, attrs: Record<string, string> | null, ...kids: unknown[]) => ({
      tag,
      attrs: attrs ?? {},
      kids,
      textContent: kids.length === 1 && typeof kids[0] === 'string' ? kids[0] : '',
      onclick: null as null | (() => Promise<void>),
    });
    const factory = new Function(
      'el',
      'navigator',
      `${buildAdminReplayClientScript()}\nreturn { replayCell };`,
    ) as (
      elFn: typeof el,
      nav: { clipboard: { writeText: (t: string) => Promise<void> } },
    ) => {
      replayCell: (r: Record<string, unknown>) => unknown;
    };
    const { replayCell } = factory(el, {
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });

    expect(replayCell({ message: 'no trace' })).toBe('');
    const normal = replayCell({
      address: '/r/cedar-arch?class=small',
      d: { replay: 'QVJBUkFC' },
    }) as {
      kids: Array<{
        tag: string;
        attrs: Record<string, string>;
        textContent: string;
        onclick: (() => Promise<void>) | null;
      }>;
    };
    expect(normal.kids[0]?.attrs.href).toBe(
      'http://localhost:5173/r/cedar-arch?class=small&flags=crash-replay&replay=QVJBUkFC',
    );
    expect(normal.kids[0]?.attrs.rel).toBe('noopener noreferrer');
    expect(normal.kids[0]?.textContent).toBe('Replay Locally');
    expect(normal.kids[1]?.textContent).toBe('Copy');
    await normal.kids[1]?.onclick?.();
    expect(copied).toEqual(['QVJBUkFC']);

    const bigTrace = 'B'.repeat(MAX_REPLAY_URL_PARAM_CHARS + 10);
    const oversized = replayCell({ body: { crashReplay: bigTrace } }) as typeof normal;
    expect(oversized.kids[0]?.attrs.href).toBe(
      'http://localhost:5173/r/amber-hollow?flags=crash-replay',
    );
    expect(oversized.kids[0]?.textContent).toBe('Open Ring');
    expect(oversized.kids[1]?.textContent).toBe('Copy Trace');
  });
});
