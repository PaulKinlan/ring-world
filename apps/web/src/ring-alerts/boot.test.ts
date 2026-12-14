// The opt-in flow (task web-ring-alerts, #4907), with a stand-in browser and server: no
// permission prompt without a press, scheduling on each refresh, and turning it all off
// deletes the subscription on the server.
import { describe, expect, it } from 'vitest';
import type { UpcomingAlertsRing } from '../upcoming/boot.ts';
import type { UpcomingLine } from '../upcoming/model.ts';
import {
  ALL_OFF,
  BLOCKED,
  createRingAlerts,
  DECLINED,
  NEEDS_REAL_TIME,
  NO_WORKER,
  NOT_SET_UP,
  NOT_SUPPORTED,
} from './boot.ts';
import type { PushApi, ScheduleResult, SubscriptionJson } from './client.ts';
import { line } from './model.test.ts';
import type { PlannedAlert } from './model.ts';
import type { PermissionState3, PushPlatform } from './platform.ts';
import { RING_ALERTS_STORAGE_KEY, type StorageLike } from './store.ts';

const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);
const HOUR = 3_600_000;
const RING: UpcomingAlertsRing = { name: 'amber-hollow', lightKind: 'squares', realTime: true };
const SUB: SubscriptionJson = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) },
};

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

function fakePlatform(
  over: Partial<{
    permission: PermissionState3;
    answer: PermissionState3;
    supported: boolean;
    worker: boolean;
    installable: boolean;
  }> = {},
) {
  const calls: string[] = [];
  let permission = over.permission ?? 'default';
  let sub: SubscriptionJson | null = null;
  let installable = over.installable ?? false;
  const platform: PushPlatform = {
    supported: () => over.supported ?? true,
    permission: () => permission,
    async requestPermission() {
      calls.push('requestPermission');
      permission = over.answer ?? 'granted';
      return permission;
    },
    subscription: async () => sub,
    async subscribe(key) {
      calls.push(`subscribe:${key}`);
      if (over.worker === false) return null;
      sub = SUB;
      return sub;
    },
    async unsubscribe() {
      calls.push('unsubscribe');
      sub = null;
    },
    clearBadge: () => void calls.push('clearBadge'),
    canInstall: () => installable,
    async promptInstall() {
      calls.push('promptInstall');
      installable = false;
      return true;
    },
    stop: () => void calls.push('stop'),
  };
  return { platform, calls };
}

function fakeApi(
  over: Partial<{ key: string | null; schedule: (n: number) => ScheduleResult }> = {},
) {
  const calls: string[] = [];
  const scheduled: PlannedAlert[] = [];
  let n = 0;
  const api: PushApi = {
    async publicKey() {
      calls.push('key');
      return over.key === undefined ? 'K'.repeat(87) : over.key;
    },
    async subscribe() {
      calls.push('subscribe');
      return true;
    },
    async schedule(_sub, alert) {
      n += 1;
      const result = over.schedule?.(n) ?? { ok: true as const, id: `id-${n}` };
      calls.push(`schedule:${alert.template}:${result.ok ? result.id : result.reason}`);
      if (result.ok) scheduled.push(alert);
      return result;
    },
    async cancel(_sub, id) {
      calls.push(`cancel:${id}`);
      return true;
    },
    async unsubscribe(sub) {
      calls.push(`unsubscribe:${sub.endpoint}`);
      return true;
    },
  };
  return { api, calls, scheduled };
}

function setup(
  platformOver: Parameters<typeof fakePlatform>[0] = {},
  apiOver: Parameters<typeof fakeApi>[0] = {},
) {
  const p = fakePlatform(platformOver);
  const a = fakeApi(apiOver);
  const storage = memory();
  const state = { now: NOON };
  const make = () =>
    createRingAlerts({
      platform: p.platform,
      api: a.api,
      storage,
      now: () => state.now,
      clock: { timeZone: 'UTC' },
    });
  return {
    ...p,
    platformCalls: p.calls,
    api: a.api,
    apiCalls: a.calls,
    sent: a.scheduled,
    storage,
    state,
    make,
    alerts: make(),
  };
}

const LINES: UpcomingLine[] = [
  line({ placeId: 'spot:a', startMs: NOON + HOUR }),
  line({ placeId: 'spot:b', startMs: NOON + 2 * HOUR }),
  line({ kind: 'first-light', placeId: 'spot:a', startMs: NOON + 3 * HOUR }),
];

describe('asking for permission', () => {
  it('never asks without a press: not on load, not when lines arrive, not when a place is watched', async () => {
    const t = setup({ installable: true });
    t.alerts.lines(LINES, RING);
    t.alerts.watched({
      id: 'spot:a',
      name: 'Spot 1',
      source: 'spot',
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    t.alerts.setQuiet(60, 120);
    await t.alerts.settled();
    expect(t.platformCalls).toEqual(['clearBadge']);
    expect(t.apiCalls).toEqual([]);
    expect([...t.alerts.kinds()]).toEqual([]);
  });

  it('asks on "Notify me", subscribes and schedules the next events of that kind', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.settled();
    const first = LINES[0] as UpcomingLine;
    const said = await t.alerts.press(first);
    expect(said).toMatch(/eclipses/);
    expect(t.platformCalls).toEqual([
      'clearBadge',
      'requestPermission',
      `subscribe:${'K'.repeat(87)}`,
    ]);
    expect(t.apiCalls).toEqual([
      'key',
      'subscribe',
      'schedule:eclipse:id-1',
      'schedule:eclipse:id-2',
    ]);
    expect([...t.alerts.kinds()]).toEqual(['eclipse']);
    expect(t.sent.map((s) => s.atMs)).toEqual([NOON + HOUR - 600_000, NOON + 2 * HOUR - 600_000]);
    // Only a kind of place is sent: the label "Spot 1" stays here.
    expect(JSON.stringify(t.sent)).not.toContain('Spot 1');
    expect(t.alerts.state.scheduled.map((s) => s.id)).toEqual(['id-1', 'id-2']);
  });

  it('says so and schedules nothing when the player says no, or has blocked the site', async () => {
    const no = setup({ answer: 'default' });
    expect(await no.alerts.press(LINES[0] as UpcomingLine)).toBe(DECLINED);
    expect(no.apiCalls).toEqual([]);
    const denied = setup({ answer: 'denied' });
    expect(await denied.alerts.press(LINES[0] as UpcomingLine)).toBe(BLOCKED);
    const blocked = setup({ permission: 'denied' });
    expect(await blocked.alerts.press(LINES[0] as UpcomingLine)).toBe(BLOCKED);
    expect(blocked.platformCalls).toEqual(['clearBadge']);
    expect(blocked.alerts.state.kinds).toEqual([]);
  });

  it('explains what is missing instead of asking', async () => {
    const free = setup();
    free.alerts.lines(LINES, { ...RING, realTime: false });
    expect(await free.alerts.press(LINES[0] as UpcomingLine)).toBe(NEEDS_REAL_TIME);
    expect(free.platformCalls).toEqual(['clearBadge']);

    expect(await setup({ supported: false }).alerts.press(LINES[0] as UpcomingLine)).toBe(
      NOT_SUPPORTED,
    );
    expect(await setup({}, { key: null }).alerts.press(LINES[0] as UpcomingLine)).toBe(NOT_SET_UP);
    expect(await setup({ worker: false }).alerts.press(LINES[0] as UpcomingLine)).toBe(NO_WORKER);
  });
});

describe('each visit', () => {
  it('schedules nothing twice, cancels what moved, and adds what is new', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    t.apiCalls.length = 0;

    // A minute later, the same list: nothing to do.
    t.state.now += 60_000;
    t.alerts.lines(LINES, RING);
    await t.alerts.settled();
    expect(t.apiCalls).toEqual([]);

    // A reload (a new controller over the same storage) and a generator change: the second
    // eclipse moved by twenty minutes and a third place appeared.
    const again = t.make();
    again.lines(
      [
        LINES[0] as UpcomingLine,
        line({ placeId: 'spot:b', startMs: NOON + 2 * HOUR + 20 * 60_000 }),
        line({ placeId: 'spot:c', startMs: NOON + 4 * HOUR }),
      ],
      RING,
    );
    await again.settled();
    expect(t.apiCalls).toEqual(['cancel:id-2', 'schedule:eclipse:id-3', 'schedule:eclipse:id-4']);
    expect(again.state.scheduled.map((s) => s.id)).toEqual(['id-1', 'id-3', 'id-4']);
  });

  it('forgets alerts whose time has passed and schedules the next ones', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    t.apiCalls.length = 0;
    t.state.now = NOON + 90 * 60_000;
    t.alerts.lines(
      [
        line({ placeId: 'spot:b', startMs: NOON + 2 * HOUR }),
        line({ placeId: 'spot:a', startMs: NOON + 5 * HOUR }),
      ],
      RING,
    );
    await t.alerts.settled();
    expect(t.apiCalls).toEqual(['schedule:eclipse:id-3']);
    expect(t.alerts.state.scheduled.map((s) => s.id)).toEqual(['id-2', 'id-3']);
  });

  it('does nothing on a ring that does not keep real time', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    t.apiCalls.length = 0;
    t.alerts.lines([line({ placeId: 'spot:z', startMs: NOON + 6 * HOUR })], {
      ...RING,
      realTime: false,
    });
    await t.alerts.settled();
    expect(t.apiCalls).toEqual([]);
  });

  it('subscribes again when the server has forgotten this browser', async () => {
    const t = setup(
      {},
      { schedule: (n) => (n === 1 ? { ok: false, reason: 'gone' } : { ok: true, id: `id-${n}` }) },
    );
    t.alerts.lines([LINES[0] as UpcomingLine], RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    expect(t.apiCalls).toEqual([
      'key',
      'subscribe',
      'schedule:eclipse:gone',
      'subscribe',
      'schedule:eclipse:id-2',
    ]);
  });

  it('stops asking when the server says six are waiting', async () => {
    const t = setup({}, { schedule: () => ({ ok: false, reason: 'full' }) });
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    expect(t.apiCalls.filter((c) => c.startsWith('schedule'))).toHaveLength(1);
  });

  it('turning a kind off cancels its alerts and keeps the others', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    await t.alerts.setKind('first-light', true);
    expect(t.alerts.state.scheduled).toHaveLength(3);
    t.apiCalls.length = 0;
    const said = await t.alerts.press(LINES[0] as UpcomingLine);
    expect(said).toMatch(/No more/);
    expect(t.apiCalls).toEqual(['cancel:id-1', 'cancel:id-2']);
    expect([...t.alerts.kinds()]).toEqual(['first-light']);
    // The permission prompt was shown once in all of this.
    expect(t.platformCalls.filter((c) => c === 'requestPermission')).toHaveLength(1);
  });

  it('quiet hours changed in the section drop the alerts inside them', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    t.apiCalls.length = 0;
    // Quiet from 12:30 to 13:30 UTC: the 12:50 alert goes, the 13:50 one stays.
    t.alerts.setQuiet(12 * 60 + 30, 13 * 60 + 30);
    await t.alerts.settled();
    expect(t.apiCalls).toEqual(['cancel:id-1']);
    t.alerts.setQuiet(-1, 99_999);
    expect(t.alerts.state.quiet).toEqual([750, 810]);
  });
});

describe('turning it all off', () => {
  it('deletes the subscription on the server and in the browser, and forgets every alert', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    expect(t.alerts.active).toBe(true);
    t.apiCalls.length = 0;
    t.platformCalls.length = 0;
    expect(await t.alerts.turnAllOff()).toBe(ALL_OFF);
    expect(t.apiCalls).toEqual([`unsubscribe:${SUB.endpoint}`]);
    expect(t.platformCalls).toEqual(['unsubscribe']);
    expect(t.alerts.state.kinds).toEqual([]);
    expect(t.alerts.state.scheduled).toEqual([]);
    expect(t.alerts.active).toBe(false);
    expect(JSON.parse(t.storage.data.get(RING_ALERTS_STORAGE_KEY) ?? '{}')).toMatchObject({
      kinds: [],
      scheduled: [],
    });
    // Nothing is scheduled afterwards.
    t.alerts.lines(LINES, RING);
    await t.alerts.settled();
    expect(t.apiCalls).toEqual([`unsubscribe:${SUB.endpoint}`]);
  });
});

describe('install offer and badge', () => {
  it('clears the badge when the game opens', () => {
    expect(setup().platformCalls).toEqual(['clearBadge']);
  });

  it('offers install once, after a place is watched, and never on arrival', async () => {
    const t = setup({ installable: true });
    const place = {
      id: 'spot:a',
      name: 'Spot 1',
      source: 'spot' as const,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
    };
    expect(t.alerts.installOffer).toBe(false);
    let redraws = 0;
    t.alerts.onChange(() => {
      redraws += 1;
    });
    t.alerts.watched(place);
    expect(t.alerts.installOffer).toBe(true);
    expect(redraws).toBe(1);
    expect(t.platformCalls).not.toContain('promptInstall');
    expect(await t.alerts.install()).toBe(true);
    expect(t.alerts.installOffer).toBe(false);

    // Another visit, another watched place: it was offered once already.
    const later = setup({ installable: true });
    later.storage.data.set(
      RING_ALERTS_STORAGE_KEY,
      t.storage.data.get(RING_ALERTS_STORAGE_KEY) ?? '',
    );
    const again = later.make();
    again.watched(place);
    expect(again.installOffer).toBe(false);
  });

  it('makes no offer where the browser has not said the game can be installed', () => {
    const t = setup({ installable: false });
    t.alerts.watched({
      id: 'spot:a',
      name: 'Spot 1',
      source: 'spot',
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    expect(t.alerts.installOffer).toBe(false);
    expect(t.alerts.state.installOffered).toBe(false);
  });

  it('handles offline scheduling refusal gracefully without throwing or corrupting preferences', async () => {
    const t = setup({}, { schedule: () => ({ ok: false, reason: 'offline' }) });
    t.alerts.lines(LINES, RING);
    const msg = await t.alerts.press(LINES[0] as UpcomingLine);
    expect(msg).toMatch(/eclipses/);
    expect([...t.alerts.kinds()]).toEqual(['eclipse']);
    expect(t.alerts.state.scheduled).toEqual([]);

    // Non-pushable kind returns honest explanation without requesting permission.
    const tBlocked = setup({ permission: 'default' });
    const unsupported = await tBlocked.alerts.press(
      line({ kind: 'flowering', placeId: 'spot:a', startMs: NOON + HOUR }),
    );
    expect(unsupported).toMatch(/calendar/i);
    expect(tBlocked.platformCalls).toEqual(['clearBadge']);
  });

  it('cancels pending alerts when the watched place is deleted and keeps other rings on switch', async () => {
    const t = setup();
    t.alerts.lines(LINES, RING);
    await t.alerts.press(LINES[0] as UpcomingLine);
    expect(t.alerts.state.scheduled).toHaveLength(2);
    t.apiCalls.length = 0;

    // Delete spot:b from upcoming list -> cancels id-2 while keeping id-1.
    t.alerts.lines([LINES[0] as UpcomingLine], RING);
    await t.alerts.settled();
    expect(t.apiCalls).toEqual(['cancel:id-2']);
    expect(t.alerts.state.scheduled.map((s) => s.id)).toEqual(['id-1']);

    // Ring switch keeps other ring's scheduled alert untouched cleanly.
    t.apiCalls.length = 0;
    t.alerts.lines([line({ placeId: 'spot:other', startMs: NOON + 4 * HOUR })], {
      name: 'velvet-tide',
      lightKind: 'orbital',
      realTime: true,
    });
    await t.alerts.settled();
    expect(t.apiCalls).toContain('schedule:night:id-3');
    expect(t.alerts.state.scheduled.map((s) => s.ring)).toEqual(['amber-hollow', 'velvet-tide']);
  });
});
