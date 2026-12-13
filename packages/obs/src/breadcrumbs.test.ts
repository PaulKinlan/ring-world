import type { ObsRecord } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { safeJson, utf8Length } from './batch.ts';
import {
  attachBreadcrumbsToErrorData,
  BREADCRUMB_CAPACITY,
  BREADCRUMB_MAX_BYTES,
  BREADCRUMB_MAX_ENTRY_CHARS,
  BreadcrumbRing,
  IGNORED_BREADCRUMB_EVENTS,
} from './breadcrumbs.ts';

type EventRecord = Extract<ObsRecord, { k: 'event' }>;

function makeEvent(
  n: string,
  t: number,
  d?: Record<string, unknown>,
  th: EventRecord['th'] = 'main',
): EventRecord {
  return d === undefined ? { k: 'event', n, th, t } : { k: 'event', n, th, t, d };
}

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe('BreadcrumbRing', () => {
  it('retains only the newest 25 events in chronological order when pushing 40 events', () => {
    const ring = new BreadcrumbRing();
    expect(BREADCRUMB_CAPACITY).toBe(25);

    for (let i = 0; i < 40; i++) {
      ring.push(makeEvent(`evt.${i}`, 1000 + i, { step: i }));
    }

    const snap = ring.snapshot();
    expect(snap).toHaveLength(25);
    expect(snap.map((b) => b.n)).toEqual(Array.from({ length: 25 }, (_, i) => `evt.${i + 15}`));
    expect(snap[0]?.t).toBe(1015);
    expect(snap[24]?.t).toBe(1039);
  });

  it('ignores obs.start and loaf events while keeping notable lifecycle, resource, ws, and gameplay events', () => {
    expect(IGNORED_BREADCRUMB_EVENTS.has('obs.start')).toBe(true);
    expect(IGNORED_BREADCRUMB_EVENTS.has('loaf')).toBe(true);

    const ring = new BreadcrumbRing();
    const recorded = [
      'nav.goto',
      'flag.change',
      'resource.load_error',
      'resource.http_error',
      'net.ws_error',
      'mode.enter',
    ];

    ring.push(makeEvent('obs.start', 1, { telemetry: true }));
    ring.push(makeEvent('loaf', 2, { dur: 84 }));
    for (let i = 0; i < recorded.length; i++) {
      ring.push(makeEvent(recorded[i] as string, 10 + i, { seq: i }, i % 2 === 0 ? 'main' : 'sim'));
    }
    ring.push(makeEvent('loaf', 99, { dur: 61 }));

    expect(ring.snapshot().map((b) => b.n)).toEqual(recorded);
  });

  it('scrubs emails, secret query strings, and full URLs while truncating cleanly at surrogate boundaries', () => {
    const ring = new BreadcrumbRing();
    ring.push(
      makeEvent('resource.http_error', 100, {
        url: 'https://alice:secret@cdn.example.com/assets/sky.ktx2?token=topsecret&sig=123',
        user: 'player@example.com',
        encoded: 'bob%40secret.org',
        rel: '/api/world?auth=xyz',
      }),
    );
    // Construct a string whose UTF-16 boundary at 119 splits a 2-unit emoji surrogate pair.
    const emojiTail = `${'x'.repeat(110)}${'😀'.repeat(15)}`;
    ring.push(makeEvent('long.msg', 101, { note: emojiTail }));

    const snap = ring.snapshot();
    expect(snap).toHaveLength(2);

    const [first, second] = snap;
    expect(first?.d).toBeDefined();
    expect(first?.d?.length).toBeLessThanOrEqual(BREADCRUMB_MAX_ENTRY_CHARS);
    expect(first?.d).not.toContain('alice');
    expect(first?.d).not.toContain('topsecret');
    expect(first?.d).not.toContain('cdn.example.com');
    expect(first?.d).not.toContain('player@example.com');
    expect(first?.d).not.toContain('bob%40secret.org');
    expect(first?.d).not.toContain('auth=xyz');
    expect(first?.d).toContain('/assets/sky.ktx2');

    expect(second?.d).toBeDefined();
    expect(second?.d?.length).toBeLessThanOrEqual(BREADCRUMB_MAX_ENTRY_CHARS);
    expect(hasLoneSurrogate(second?.d ?? '')).toBe(false);
  });

  it('bounds snapshot UTF-8 size to <= 1536 bytes by dropping oldest entries first and resets on clear()', () => {
    const ring = new BreadcrumbRing();
    expect(BREADCRUMB_MAX_BYTES).toBe(1536);

    for (let i = 0; i < 25; i++) {
      ring.push(makeEvent(`ev.${i}`, 2000 + i, { msg: `${i}:${'界'.repeat(45)}` }));
    }

    const snap = ring.snapshot();
    expect(snap.length).toBeGreaterThan(0);
    expect(snap.length).toBeLessThan(25);
    expect(snap[snap.length - 1]?.n).toBe('ev.24');
    const json = safeJson(snap) ?? '';
    expect(json.length).toBeGreaterThan(2);
    expect(utf8Length(json)).toBeLessThanOrEqual(BREADCRUMB_MAX_BYTES);

    ring.clear();
    expect(ring.snapshot()).toEqual([]);
  });
});

describe('attachBreadcrumbsToErrorData', () => {
  it('returns existingData unchanged when ring is empty or existingData already owns breadcrumbs', () => {
    const emptyRing = new BreadcrumbRing();
    const base = { kind: 'render.gpu', line: 12, col: 4 };
    expect(attachBreadcrumbsToErrorData(base, emptyRing)).toBe(base);
    expect(attachBreadcrumbsToErrorData(undefined, emptyRing)).toBeUndefined();

    const populated = new BreadcrumbRing();
    populated.push(makeEvent('nav.goto', 10, { to: '/r/a' }));
    const withExistingCrumbs = { kind: 'sim', breadcrumbs: [{ t: 1, th: 'main', n: 'custom' }] };
    expect(attachBreadcrumbsToErrorData(withExistingCrumbs, populated)).toBe(withExistingCrumbs);
  });

  it('preserves replay (3000 B) and trims oldest breadcrumbs first to stay <= 4096 B without mutating input', () => {
    const ring = new BreadcrumbRing();
    for (let i = 0; i < 25; i++) {
      ring.push(makeEvent(`step.${i}`, 3000 + i, { detail: 'v'.repeat(60) }));
    }

    const replay = 'A'.repeat(3000);
    const input = { kind: 'sim.tick', line: 42, col: 8, replay };
    const frozenSnapshot = structuredClone(input);

    const out = attachBreadcrumbsToErrorData(input, ring, 4096);
    expect(input).toEqual(frozenSnapshot);
    expect(out).toBeDefined();
    expect(out?.kind).toBe('sim.tick');
    expect(out?.line).toBe(42);
    expect(out?.col).toBe(8);
    expect(out?.replay).toBe(replay);

    const crumbs = (out?.breadcrumbs ?? []) as Array<{ n: string }>;
    expect(crumbs.length).toBeGreaterThan(0);
    expect(crumbs.length).toBeLessThan(25);
    expect(crumbs[crumbs.length - 1]?.n).toBe('step.24');
    const encodedOut = safeJson(out) ?? '';
    expect(encodedOut.length).toBeGreaterThan(3000);
    expect(utf8Length(encodedOut)).toBeLessThanOrEqual(4096);
  });

  it('preserves BigInt metadata and leaves existingData untouched when 3584 B replay + metadata leave zero room', () => {
    const ring = new BreadcrumbRing();
    for (let i = 0; i < 5; i++) {
      ring.push(makeEvent(`step.${i}`, 4000 + i, { detail: 'long-context-entry'.repeat(4) }));
    }

    const bigIntInput = { seed: 42n };
    const withBigInt = attachBreadcrumbsToErrorData(bigIntInput, ring, 4096);
    expect(withBigInt?.seed).toBe(42n);
    expect((withBigInt?.breadcrumbs as unknown[] | undefined)?.length).toBe(5);

    const replay3584 = 'B'.repeat(3584);
    const tightInput = {
      replay: replay3584,
      kind: 'crash.gpu',
      note: 'x'.repeat(450),
    };
    const out = attachBreadcrumbsToErrorData(tightInput, ring, 4096);
    expect(out).toBe(tightInput);
    expect(out?.replay).toBe(replay3584);
    expect(out?.breadcrumbs).toBeUndefined();
  });
});
