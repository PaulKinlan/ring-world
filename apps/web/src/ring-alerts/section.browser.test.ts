// Real-DOM test of notifications in the Upcoming panel (task web-ring-alerts, #4907): the
// "Notify me" button, the "Notifications" section, and "Turn all off".
import type { RingPos } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachUpcoming, UPCOMING_STYLE_ID } from '../upcoming/boot.ts';
import { ringSpecFromName } from '../world.ts';
import { createRingAlerts } from './boot.ts';
import type { PushApi, SubscriptionJson } from './client.ts';
import type { PermissionState3, PushPlatform } from './platform.ts';
import { mountRingAlertsSection, RING_ALERTS_STYLE_ID } from './section.ts';
import type { StorageLike } from './store.ts';

const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const SUB: SubscriptionJson = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) },
};
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(UPCOMING_STYLE_ID)?.remove();
  document.getElementById(RING_ALERTS_STYLE_ID)?.remove();
});

function harness(realTime = true) {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' as never });
  const data = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
  const calls: string[] = [];
  let permission: PermissionState3 = 'default';
  let sub: SubscriptionJson | null = null;
  const platform: PushPlatform = {
    supported: () => true,
    permission: () => permission,
    async requestPermission() {
      calls.push('requestPermission');
      permission = 'granted';
      return permission;
    },
    subscription: async () => sub,
    async subscribe() {
      sub = SUB;
      return sub;
    },
    async unsubscribe() {
      calls.push('browser-unsubscribe');
      sub = null;
    },
    clearBadge() {},
    canInstall: () => true,
    async promptInstall() {
      calls.push('promptInstall');
      return true;
    },
    stop() {},
  };
  let n = 0;
  const api: PushApi = {
    publicKey: async () => 'K'.repeat(87),
    subscribe: async () => true,
    async schedule(_s, alert) {
      n += 1;
      calls.push(`schedule:${alert.template}:${JSON.stringify(alert.place)}`);
      return { ok: true, id: `id-${n}` };
    },
    async cancel(_s, id) {
      calls.push(`cancel:${id}`);
      return true;
    },
    async unsubscribe() {
      calls.push('server-unsubscribe');
      return true;
    },
  };
  const pos = { ts0: 10, s: 5, u: 0, h: 101.65 } as RingPos;
  const app = {
    spec,
    flags: [],
    ringRealTime: realTime,
    sim: { send() {} },
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 1_000, mode: 'walk' as const }),
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    exitPointerLock() {},
  } as unknown as App;
  const alerts = createRingAlerts({
    platform,
    api,
    storage,
    now: () => T0,
    // No quiet hours and one zone, so the test does not depend on when or where it runs.
    clock: { timeZone: 'UTC' },
  });
  alerts.setQuiet(0, 0);
  const section = mountRingAlertsSection(document, alerts, (text) => {
    const status = document.querySelector('.aw-upcoming [role=status]');
    if (status) status.textContent = text;
  });
  alerts.onChange(() => section.update());
  const c = attachUpcoming(app, {
    now: () => T0,
    storage,
    tickMs: 0,
    rateSampleMs: 0,
    locale: 'en-GB',
    timeZone: 'UTC',
    alerts: {
      element: section.element,
      kinds: () => alerts.kinds(),
      press: (line) => alerts.press(line),
      lines: (lines, ring) => alerts.lines(lines, ring),
      watched: (place) => alerts.watched(place),
      onChange: (redraw) => alerts.onChange(redraw),
      stop: () => alerts.stop(),
    },
  });
  cleanups.push(() => c.stop());
  const q = <T extends HTMLElement>(sel: string) =>
    document.querySelector<T>(`.aw-upcoming ${sel}`);
  const all = <T extends HTMLElement>(sel: string) => [
    ...document.querySelectorAll<T>(`.aw-upcoming ${sel}`),
  ];
  const status = () => q('[role=status]')?.textContent ?? '';
  const until = async (test: () => boolean) => {
    for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(test()).toBe(true);
  };
  return { c, alerts, calls, q, all, status, until };
}

describe('notifications in the Upcoming panel', () => {
  it('asks only after "Notify me", then shows the kind as on and the alerts as waiting', async () => {
    const h = harness();
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await h.c.refresh();
    await h.alerts.settled();
    expect(h.calls).toEqual([]);
    expect(h.q('.aw-ring-alerts summary')?.textContent).toBe('Notifications (off)');
    expect(h.q<HTMLButtonElement>('[data-action="alerts-off"]')?.disabled).toBe(true);

    const bells = h.all<HTMLButtonElement>('button[data-notify]');
    expect(bells.length).toBeGreaterThanOrEqual(1);
    for (const b of bells) {
      expect(b.textContent).toBe('Notify me');
      expect(b.getAttribute('aria-pressed')).toBe('false');
    }
    const eclipse = h.q<HTMLButtonElement>('li[data-kind="eclipse"] button[data-notify]');
    eclipse?.click();
    await h.until(() => /You will be told about eclipses and nightfall/.test(h.status()));
    expect(h.calls[0]).toBe('requestPermission');
    // The spot's label never leaves the browser: the server gets the kind of place.
    expect(h.calls[1]).toBe('schedule:night:{"kind":"spot"}');
    expect(h.q('li[data-kind="eclipse"] button[data-notify]')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(h.q('li[data-kind="eclipse"] button[data-notify]')?.textContent).toBe('Notifying');
    expect(h.q('.aw-ring-alerts summary')?.textContent).toMatch(/^Notifications \(\d waiting\)$/);
    expect(h.q<HTMLInputElement>('.aw-ring-alerts input[data-kind="eclipse"]')?.checked).toBe(true);
    expect(h.q<HTMLInputElement>('.aw-ring-alerts input[data-kind="first-light"]')?.checked).toBe(
      false,
    );
  });

  it('turns everything off in one press and tells the server to forget this browser', async () => {
    const h = harness();
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await h.c.refresh();
    h.q<HTMLButtonElement>('li[data-kind="eclipse"] button[data-notify]')?.click();
    await h.until(() => h.alerts.state.scheduled.length > 0);
    const off = h.q<HTMLButtonElement>('[data-action="alerts-off"]');
    expect(off?.disabled).toBe(false);
    off?.click();
    await h.until(() => /All notifications are off/.test(h.status()));
    expect(h.calls).toContain('server-unsubscribe');
    expect(h.calls).toContain('browser-unsubscribe');
    expect(h.q('.aw-ring-alerts summary')?.textContent).toBe('Notifications (off)');
    expect(h.q('li[data-kind="eclipse"] button[data-notify]')?.textContent).toBe('Notify me');
  });

  it('offers install once a place is watched, and not before', async () => {
    const h = harness();
    await h.c.refresh();
    const install = () => h.q<HTMLButtonElement>('[data-action="install"]');
    expect(install()?.hidden).toBe(true);
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await h.until(() => install()?.hidden === false);
    expect(h.q<HTMLDetailsElement>('.aw-ring-alerts')?.open).toBe(true);
    install()?.click();
    await h.until(() => install()?.hidden === true);
    expect(h.calls).toContain('promptInstall');
  });

  it('explains that notifications need ring time when the ring does not keep it', async () => {
    const h = harness(false);
    h.q<HTMLButtonElement>('[data-action="watch-here"]')?.click();
    await h.c.refresh();
    h.q<HTMLButtonElement>('button[data-notify]')?.click();
    await h.until(() => /ring-real-time/.test(h.status()));
    expect(h.calls).toEqual([]);
  });

  it('has quiet hours the player can change', async () => {
    const h = harness();
    const from = h.q<HTMLInputElement>('input[data-quiet="start"]');
    const to = h.q<HTMLInputElement>('input[data-quiet="end"]');
    expect(from?.value).toBe('00:00');
    if (from && to) {
      from.value = '21:30';
      to.value = '07:15';
      to.dispatchEvent(new Event('change'));
    }
    expect(h.alerts.state.quiet).toEqual([21 * 60 + 30, 7 * 60 + 15]);
  });
});
