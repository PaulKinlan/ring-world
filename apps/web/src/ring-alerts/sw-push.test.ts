// The service worker's side of notifications (task web-ring-alerts, #4907): a push shows
// one short line and sets the badge; a tap opens that ring's page and nothing else.
import { describe, expect, it, vi } from 'vitest';
import {
  handleSwNotificationClick,
  handleSwPush,
  parseSwPush,
  type SwGlobalScope,
  type SwWindowClient,
} from '../sw.ts';

const GOOD = {
  v: 1,
  title: 'Amber Hollow',
  body: 'Eclipse over your camp soon.',
  path: '/r/amber-hollow',
  tag: 'eclipse:amber-hollow',
};

function scope(clients: SwWindowClient[] = []) {
  const shown: { title: string; options: unknown }[] = [];
  const opened: string[] = [];
  const setAppBadge = vi.fn(async () => {});
  const s = {
    location: { origin: 'https://arcward.app' },
    clients: {
      matchAll: async () => clients,
      openWindow: async (url: string) => void opened.push(url),
    },
    registration: {
      showNotification: async (title: string, options: unknown) =>
        void shown.push({ title, options }),
    },
    navigator: { setAppBadge },
  } as unknown as SwGlobalScope;
  return { s, shown, opened, setAppBadge };
}

async function waited(run: (event: { waitUntil(p: Promise<unknown>): void }) => void) {
  const waits: Promise<unknown>[] = [];
  run({ waitUntil: (p) => void waits.push(p) });
  await Promise.all(waits);
}

describe('reading a push', () => {
  it("accepts the server's shape", () => {
    expect(parseSwPush(JSON.stringify(GOOD))).toEqual({
      title: GOOD.title,
      body: GOOD.body,
      path: GOOD.path,
      tag: GOOD.tag,
    });
  });

  it('refuses anything else', () => {
    const bad: unknown[] = [
      null,
      '',
      'not json',
      '[]',
      JSON.stringify({ ...GOOD, v: 2 }),
      JSON.stringify({ ...GOOD, body: 'x'.repeat(121) }),
      JSON.stringify({ ...GOOD, body: 'two\nlines' }),
      JSON.stringify({ ...GOOD, title: 7 }),
      JSON.stringify({ ...GOOD, path: 'https://evil.example/' }),
      JSON.stringify({ ...GOOD, path: '//evil.example' }),
      JSON.stringify({ ...GOOD, path: '/admin' }),
      JSON.stringify({ ...GOOD, path: '/r/a/../../admin' }),
      JSON.stringify({ ...GOOD, path: '/r/a?flags=x' }),
      JSON.stringify({ ...GOOD, path: '/r/a\\b' }),
      'x'.repeat(3000),
    ];
    for (const text of bad) expect(parseSwPush(text as string)).toBeNull();
  });
});

describe('push', () => {
  it('shows the line and sets the badge', async () => {
    const t = scope();
    await waited((e) => handleSwPush(t.s, { ...e, data: { text: () => JSON.stringify(GOOD) } }));
    expect(t.shown).toEqual([
      {
        title: 'Amber Hollow',
        options: {
          body: 'Eclipse over your camp soon.',
          tag: 'eclipse:amber-hollow',
          icon: '/icon-192.png',
          badge: '/icon-192.png',
          data: { path: '/r/amber-hollow' },
        },
      },
    ]);
    expect(t.setAppBadge).toHaveBeenCalledOnce();
  });

  it('shows a plain line, never the payload, when the message is not understood', async () => {
    const t = scope();
    await waited((e) =>
      handleSwPush(t.s, {
        ...e,
        data: { text: () => '{"title":"<b>WIN</b>","path":"https://evil.example"}' },
      }),
    );
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]?.title).toBe('Arcward');
    expect(JSON.stringify(t.shown)).not.toContain('evil');
    const none = scope();
    await waited((e) => handleSwPush(none.s, { ...e, data: null }));
    expect(none.shown[0]?.title).toBe('Arcward');
  });
});

describe('tapping a notification', () => {
  const click = (t: ReturnType<typeof scope>, data: unknown) => {
    const close = vi.fn();
    return waited((e) =>
      handleSwNotificationClick(t.s, { ...e, notification: { close, data } }),
    ).then(() => close);
  };

  it('opens the ring when the game is not open', async () => {
    const t = scope();
    const close = await click(t, { path: '/r/amber-hollow' });
    expect(close).toHaveBeenCalledOnce();
    expect(t.opened).toEqual(['https://arcward.app/r/amber-hollow']);
  });

  it('focuses the game when it is already on that ring', async () => {
    const focus = vi.fn(async () => {});
    const t = scope([
      { url: 'https://arcward.app/r/other-ring', focus: vi.fn(async () => {}) },
      { url: 'https://arcward.app/r/amber-hollow?flags=ring-alerts', focus },
    ]);
    await click(t, { path: '/r/amber-hollow' });
    expect(focus).toHaveBeenCalledOnce();
    expect(t.opened).toEqual([]);
  });

  it('only ever opens this site', async () => {
    for (const data of [
      { path: 'https://evil.example/' },
      { path: '//evil.example' },
      {},
      null,
      'x',
    ]) {
      const t = scope();
      await click(t, data);
      expect(t.opened).toEqual(['https://arcward.app/']);
    }
  });
});
