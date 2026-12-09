// Node unit tests for `?flags=shared-directory` — Shared-Worlds Active Directory & Join Modal.
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import sharedDirectoryFlag, { SHARED_DIRECTORY_FLAG } from '../flags/shared-directory.ts';
import { attachSharedDirectory } from './boot.ts';
import {
  buildJoinSharedWorldUrl,
  fetchSharedDirectory,
  formatRelativeActivity,
  isSafeRelativeUrl,
  isSharedWorldPath,
  JOIN_WORLD_FLAGS,
  parseDirectoryResponse,
  SHARED_DIRECTORY_HOTKEY_CODE,
  sanitizeRingSlug,
  shouldToggleSharedDirectoryKey,
} from './model.ts';

function makeFakeApp(): App {
  return {
    spec: ringSpecFromSeed(77n, 'small').spec,
    flags: [SHARED_DIRECTORY_FLAG],
    exitPointerLock: vi.fn(),
  } as unknown as App;
}

describe('shared-directory model, URL sanitization & parser (?flags=shared-directory)', () => {
  it('sanitizes ring slugs, rejects unsafe/protocol-relative URLs, and builds Join World links', () => {
    expect(isSharedWorldPath('/w/aurora-ridge')).toBe(true);
    expect(isSharedWorldPath('/r/solo-ring')).toBe(false);

    expect(sanitizeRingSlug('  Aurora Ridge!!  ')).toBe('aurora-ridge');
    expect(sanitizeRingSlug('___')).toBeNull();
    expect(sanitizeRingSlug('a'.repeat(65))).toBeNull();

    expect(isSafeRelativeUrl('/w/aurora-ridge?flags=live-presence')).toBe(true);
    expect(isSafeRelativeUrl('//evil.example/w/ring')).toBe(false);
    expect(isSafeRelativeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeRelativeUrl('https://evil.example/w/ring')).toBe(false);
    expect(isSafeRelativeUrl('/w/ring\nHeader: bad')).toBe(false);

    expect(buildJoinSharedWorldUrl('Crimson Bay')).toBe(`/w/crimson-bay?flags=${JOIN_WORLD_FLAGS}`);
    expect(buildJoinSharedWorldUrl('   ')).toBeNull();
  });

  it('parses, deduplicates, and sorts /_/w/directory responses by lastActivityMs', () => {
    const entries = parseDirectoryResponse({
      worlds: [
        {
          ringKey: 'Older-Ring',
          worldOpCount: 12,
          editOpCount: 3,
          regionCount: 2,
          lastActivityMs: 1_700_000_000_000,
          hasAgentActivity: false,
        },
        {
          ringKey: 'Active_Habitat',
          worldOpCount: 40,
          editOpCount: 18,
          regionCount: 5,
          lastActivityMs: 1_700_005_000_000,
          hasAgentActivity: true,
        },
        {
          ringKey: 'older-ring',
          worldOpCount: 14,
          editOpCount: 4,
          regionCount: 3,
          lastActivityMs: 1_700_001_000_000,
          hasAgentActivity: true,
        },
        { ringKey: '!!!', worldOpCount: 1 },
      ],
    });

    expect(entries).toHaveLength(2);
    expect(entries[0]?.ringKey).toBe('active-habitat');
    expect(entries[0]?.hasAgentActivity).toBe(true);
    expect(entries[0]?.editOpCount).toBe(18);
    expect(entries[1]?.ringKey).toBe('older-ring');
    expect(entries[1]?.worldOpCount).toBe(14);

    const now = 1_700_010_000_000;
    expect(formatRelativeActivity(now - 20_000, now)).toBe('just now');
    expect(formatRelativeActivity(now - 180_000, now)).toBe('3m ago');
    expect(formatRelativeActivity(now - 7_200_000, now)).toBe('2h ago');
    expect(formatRelativeActivity(now - 172_800_000, now)).toBe('2d ago');
  });

  it('handles 200, 503, and offline fetch failures gracefully without throwing', async () => {
    const okFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            worlds: [
              {
                ringKey: 'dawn-arch',
                worldOpCount: 7,
                editOpCount: 2,
                regionCount: 1,
                lastActivityMs: 1_700_000_000_000,
                hasAgentActivity: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    ) as unknown as typeof fetch;

    const ok = await fetchSharedDirectory({ fetchFn: okFetch, limit: 20 });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.entries[0]?.ringKey).toBe('dawn-arch');
    expect(okFetch).toHaveBeenCalledWith('/_/w/directory?limit=20', expect.any(Object));

    const errFetch = vi.fn(
      async () => new Response('down', { status: 503 }),
    ) as unknown as typeof fetch;
    const fail = await fetchSharedDirectory({ fetchFn: errFetch });
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.status).toBe(503);

    const netFetch = vi.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    const netFail = await fetchSharedDirectory({ fetchFn: netFetch });
    expect(netFail.ok).toBe(false);
  });
});

describe('shared-directory privacy discipline, Alt+Shift+7 guards & lazy flag', () => {
  it('makes ZERO automatic network requests on /r/ until refresh(), and auto-fetches on /w/ open', async () => {
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ worlds: [] }), { status: 200 }),
    ) as unknown as typeof fetch;

    // Private /r/ world: opening never fetches automatically.
    const priv = attachSharedDirectory(makeFakeApp(), { pathname: '/r/solo', fetchFn });
    expect(priv.isSharedWorld).toBe(false);
    expect(priv.loadState).toBe('consent');
    priv.setOpen(true);
    expect(fetchFn).not.toHaveBeenCalled();
    await priv.refresh();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(priv.loadState).toBe('loaded');
    priv.stop();

    // Shared /w/ world: stays quiet at boot, then auto-fetches when opened.
    const sharedFetch = vi.fn(
      async () => new Response(JSON.stringify({ worlds: [] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const pub = attachSharedDirectory(makeFakeApp(), {
      pathname: '/w/aurora',
      fetchFn: sharedFetch,
    });
    expect(pub.isSharedWorld).toBe(true);
    expect(sharedFetch).not.toHaveBeenCalled();
    pub.setOpen(true);
    await Promise.resolve();
    expect(sharedFetch).toHaveBeenCalledTimes(1);
    pub.stop();
  });

  it('guards collision-free Alt+Shift+7 and registers the lazy FeatureFlag', () => {
    expect(
      shouldToggleSharedDirectoryKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: SHARED_DIRECTORY_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(true);

    expect(
      shouldToggleSharedDirectoryKey({
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: SHARED_DIRECTORY_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(false);

    expect(sharedDirectoryFlag.name).toBe(SHARED_DIRECTORY_FLAG);
    expect(sharedDirectoryFlag.task).toBe('shared-worlds-directory');
    expect(typeof sharedDirectoryFlag.apply).toBe('function');
  });
});
