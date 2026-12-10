import { describe, expect, it } from 'vitest';
import { fakeState } from '../../testing.ts';
import {
  BOOKMARKS_STORAGE_KEY,
  type BookmarkStorage,
  createBookmark,
  formatBookmarksJson,
  formatBookmarksMarkdown,
  loadBookmarks,
  MAX_BOOKMARKS,
  removeBookmark,
  saveBookmarks,
  upsertBookmark,
} from './bookmarks.ts';

function memoryStorage(): BookmarkStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

describe('vista bookmarks (#301)', () => {
  it('creates, deduplicates by canonical path, caps length, and removes bookmarks cleanly', () => {
    const state = fakeState({
      address: {
        ring: 'brightwater',
        sector: 'kalo',
        x: 1.5,
        y: -2,
        t: 0.4,
        look: [90, 5],
        overrides: {},
        flags: [],
      },
    });
    const first = createBookmark(state, undefined, 1000);
    expect(first.label).toBe('brightwater · kalo');
    expect(first.path).toBe('/r/brightwater/kalo/1.5,-2?t=0.4&look=90,5');

    const renamed = createBookmark(state, '  Sunset overlook  ', 2000);
    expect(renamed.label).toBe('Sunset overlook');

    let list = upsertBookmark([], first);
    list = upsertBookmark(list, renamed);
    expect(list).toHaveLength(1);
    expect(list[0]?.label).toBe('Sunset overlook');

    for (let i = 0; i < MAX_BOOKMARKS + 5; i++) {
      const s = fakeState({
        address: {
          ring: `ring-${i}`,
          overrides: {},
          flags: [],
        },
      });
      list = upsertBookmark(list, createBookmark(s, `Spot ${i}`, 3000 + i));
    }
    expect(list).toHaveLength(MAX_BOOKMARKS);
    expect(list[0]?.label).toBe(`Spot ${MAX_BOOKMARKS + 4}`);

    const targetId = list[0]?.id ?? '';
    const trimmed = removeBookmark(list, targetId);
    expect(trimmed).toHaveLength(MAX_BOOKMARKS - 1);
    expect(trimmed.some((b) => b.id === targetId)).toBe(false);
  });

  it('persists, reloads, and tolerates corrupted or throwing storage', () => {
    const store = memoryStorage();
    const bm = createBookmark(fakeState(), 'Arch vista', 4200);
    expect(saveBookmarks(store, [bm])).toBe(true);
    expect(loadBookmarks(store)).toEqual([bm]);

    store.data.set(BOOKMARKS_STORAGE_KEY, '{broken json');
    expect(loadBookmarks(store)).toEqual([]);

    store.data.set(BOOKMARKS_STORAGE_KEY, JSON.stringify([{ bad: true }, bm]));
    expect(loadBookmarks(store)).toEqual([bm]);

    const throwing: BookmarkStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadBookmarks(throwing)).toEqual([]);
    expect(saveBookmarks(throwing, [bm])).toBe(false);
  });

  it('exports Markdown and JSON comparison lists with absolute URLs', () => {
    const bm = createBookmark(fakeState(), 'Rim [Ridge]', 5000);
    const md = formatBookmarksMarkdown('https://arcward.app', [bm]);
    expect(md).toBe(
      '- [Rim Ridge](https://arcward.app/r/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud)',
    );
    const parsed = JSON.parse(formatBookmarksJson('https://arcward.app', [bm])) as Array<{
      label: string;
      url: string;
    }>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.label).toBe('Rim [Ridge]');
    expect(parsed[0]?.url).toBe(
      'https://arcward.app/r/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud',
    );
  });

  it('guards non-finite now/max and malformed export origins cleanly (#717)', () => {
    const bm = createBookmark(fakeState(), 'Safe', Number.NaN);
    expect(Number.isFinite(bm.savedAt)).toBe(true);
    expect(bm.id.startsWith('NaN')).toBe(false);

    expect(upsertBookmark([], bm, Number.NaN)).toEqual([]);
    expect(upsertBookmark([], bm, -1)).toEqual([]);

    expect(formatBookmarksMarkdown('not a url', [bm])).toBe(`- [Safe](${bm.path})`);
    const parsed = JSON.parse(formatBookmarksJson('', [bm])) as Array<{ url: string }>;
    expect(parsed[0]?.url).toBe(bm.path);
  });

  it('rejects malformed stored paths and sanitizes Markdown labels and URLs (#1054)', () => {
    const store = memoryStorage();
    const valid = createBookmark(fakeState(), 'Valid Spot', 6000);
    const badWhitespace = {
      ...valid,
      id: 'bad-ws',
      path: '/r/ring/kalo ) [x](https://evil.example',
    };
    const badParen = { ...valid, id: 'bad-paren', path: '/r/ring/kalo)evil' };
    const badCtrl = { ...valid, id: 'bad-ctrl', path: '/r/ring/kalo\n-injected' };
    store.data.set(
      BOOKMARKS_STORAGE_KEY,
      JSON.stringify([badWhitespace, badParen, badCtrl, valid]),
    );
    expect(loadBookmarks(store)).toEqual([valid]);

    // Direct formatBookmarksMarkdown call also escapes parentheses and strips control newlines.
    const tricky = {
      ...valid,
      label: 'Line1\nLine2 [tag]',
      path: '/r/brightwater/kalo(1)?t=0.5',
    };
    const md = formatBookmarksMarkdown('https://arcward.app', [tricky]);
    expect(md).not.toContain('\n');
    expect(md).toBe('- [Line1 Line2 tag](https://arcward.app/r/brightwater/kalo%281%29?t=0.5)');
  });

  it('persists and reloads canonical /w/ shared-world bookmarks, guards surrogate pairs, storage size, prototype keys, and non-http origins', () => {
    const store = memoryStorage();
    const sharedState = fakeState({
      address: {
        ring: 'island-three',
        shared: true,
        sector: 'tavu-mirel',
        x: 12.5,
        y: -4,
        t: 0.25,
        overrides: { ends: 'caps', bands: 6 },
        flags: ['live-presence'],
      },
    });
    const sharedBm = createBookmark(sharedState, `${'a'.repeat(63)}🪐tail`, 7000);
    expect(sharedBm.path).toBe(
      '/w/island-three/tavu-mirel/12.5,-4?t=0.25&ends=caps&bands=6&flags=live-presence',
    );
    // Surrogate-safe 64-char truncation avoids leaving a lone high surrogate.
    expect(sharedBm.label.length).toBe(63);
    expect(saveBookmarks(store, [sharedBm])).toBe(true);
    expect(loadBookmarks(store)).toEqual([sharedBm]);

    // Rejects malformed optional fields, array items, prototype-inherited fields, and oversized storage payloads.
    const badOptional = { ...sharedBm, id: 'bad-opt', sector: 123 };
    const badT = { ...sharedBm, id: 'bad-t', t: '0.5' };
    const inherited = Object.create(sharedBm);
    store.data.set(
      BOOKMARKS_STORAGE_KEY,
      JSON.stringify([badOptional, badT, [], inherited, sharedBm]),
    );
    expect(loadBookmarks(store)).toEqual([sharedBm]);

    store.data.set(BOOKMARKS_STORAGE_KEY, 'x'.repeat(70_000));
    expect(loadBookmarks(store)).toEqual([]);

    // Non-http(s) origin falls back to canonical relative path, and bracket-only label falls back to ring name.
    const bracketOnly = { ...sharedBm, label: '[ ]' };
    expect(formatBookmarksMarkdown('javascript:alert(1)', [bracketOnly])).toBe(
      `- [${sharedBm.ring}](${sharedBm.path})`,
    );
    expect(JSON.parse(formatBookmarksJson('javascript:alert(1)', [sharedBm]))).toMatchObject([
      { url: sharedBm.path },
    ]);

    // Non-array inputs degrade safely.
    expect(saveBookmarks(store, null as never)).toBe(false);
    expect(upsertBookmark(null as never, sharedBm)).toEqual([sharedBm]);
    expect(upsertBookmark([sharedBm], null as never)).toEqual([sharedBm]);
    expect(removeBookmark(null as never, 'x')).toEqual([]);
    expect(formatBookmarksMarkdown('https://arcward.app', null as never)).toBe('');
    expect(formatBookmarksJson('https://arcward.app', null as never)).toBe('[]');

    // Strips C0/DEL/C1 control chars on create/export, rejects C1 paths on reload, and skips malformed export rows.
    const dirtyBm = createBookmark(
      sharedState,
      '  \u0000Sky\u001b\u007f\u0085Bridge\u009f  ',
      8000,
    );
    expect(dirtyBm.label).toBe('Sky Bridge');
    const c1Path = { ...sharedBm, id: 'c1-path', path: '/r/brightwater/kalo\u0085bad' };
    const c1Label = { ...sharedBm, id: 'c1-label', label: 'Bad\u009bLabel' };
    store.data.set(BOOKMARKS_STORAGE_KEY, JSON.stringify([c1Path, c1Label, sharedBm]));
    expect(loadBookmarks(store)).toEqual([sharedBm]);

    const mdMixed = formatBookmarksMarkdown('https://arcward.app', [
      null as never,
      { ...sharedBm, label: 'A\u0000\u007f\u0085B', path: '/r/brightwater/kalo\u0007?t=0.5' },
    ]);
    expect(mdMixed).toBe('- [A B](https://arcward.app/r/brightwater/kalo?t=0.5)');
    expect(
      JSON.parse(
        formatBookmarksJson('https://arcward.app', [null as never, [] as never, sharedBm]),
      ),
    ).toHaveLength(1);
  });
});
