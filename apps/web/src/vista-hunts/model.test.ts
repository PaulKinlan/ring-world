// Tests first for `web-vista-hunts` (#4945, design 57): time-scrubbed photo mode previews do not
// count; a solved hunt cannot be solved twice. Uses the real generator, check and light.
import type { RingSpec } from '@arcward/core';
import { dayFractionAt } from '@arcward/light';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { checkVista, dailyVistaHunt, type VistaCheck, vistaWorldFor } from '@arcward/sim';
import { ringContext, type VistaHunt } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  emptyVistaBook,
  isVistaOpen,
  judgeVistaPhoto,
  loadVistaBook,
  openVistaDays,
  saveVistaBook,
  VISTA_HUNTS_STORAGE_PREFIX,
  VistaClockGuard,
  type VistaStorage,
  vistaDayIndexOf,
  vistaHint,
  vistaListRows,
} from './model.ts';

const DAY_MS = 86_400_000;
const NOW_MS = Date.UTC(2026, 11, 11, 17, 0);
const TODAY = vistaDayIndexOf(NOW_MS);
const { spec } = ringSpecFromName('tavu-mirel', presets.small as never) as { spec: RingSpec };
const ctx = ringContext(spec);
const world = vistaWorldFor(ctx);
const hunt = dailyVistaHunt(ctx, NOW_MS);

function solvingCheck(h: VistaHunt = hunt): VistaCheck {
  return checkVista(h, h.solution.pose, 60, h.solution.timeS, world);
}

function fractionAt(h: VistaHunt, timeS: number): number {
  return dayFractionAt(spec, h.place.pos.ts0 * 64 + h.place.pos.s, timeS);
}

function memoryStorage(
  initial: Record<string, string> = {},
): VistaStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

describe('judgeVistaPhoto', () => {
  it('solves once, and a solved hunt cannot be solved twice', () => {
    const check = solvingCheck();
    expect(check.solved).toBe(true);
    const book = emptyVistaBook(hunt.ringKey);
    const first = judgeVistaPhoto({ hunt, book, check, clockMoved: false, nowMs: NOW_MS });
    expect(first.outcome).toBe('solved');
    expect(first.book).not.toBe(book);
    expect(first.book.solved[hunt.date]).toEqual({
      date: hunt.date,
      template: hunt.template,
      solvedAtMs: NOW_MS,
      daysLate: 0,
    });
    expect(book.solved).toEqual({});

    const second = judgeVistaPhoto({
      hunt,
      book: first.book,
      check,
      clockMoved: false,
      nowMs: NOW_MS + 60_000,
    });
    expect(second.outcome).toBe('already-solved');
    expect(second.book).toBe(first.book);
    expect(second.book.solved[hunt.date]?.solvedAtMs).toBe(NOW_MS);
    expect(isVistaOpen(hunt, first.book, TODAY)).toBe(false);
  });

  it('does not count a photo taken in a window the clock was moved into', () => {
    const check = solvingCheck();
    const book = emptyVistaBook(hunt.ringKey);
    const preview = judgeVistaPhoto({ hunt, book, check, clockMoved: true, nowMs: NOW_MS });
    expect(preview.outcome).toBe('preview');
    expect(preview.book).toBe(book);
    expect(preview.message).toMatch(/preview/);
    // A photo that is wrong anyway says what is wrong, not that it was a preview.
    const late = checkVista(hunt, hunt.solution.pose, 60, hunt.window.endTimeS + 500, world);
    expect(
      judgeVistaPhoto({ hunt, book, check: late, clockMoved: true, nowMs: NOW_MS }).outcome,
    ).toBe('time');
  });

  it('keeps a hunt open for a week and then closes it', () => {
    const check = solvingCheck();
    const book = emptyVistaBook(hunt.ringKey);
    const sixLate = judgeVistaPhoto({
      hunt,
      book,
      check,
      clockMoved: false,
      nowMs: NOW_MS + 6 * DAY_MS,
    });
    expect(sixLate.outcome).toBe('solved');
    expect(sixLate.book.solved[hunt.date]?.daysLate).toBe(6);
    const sevenLate = judgeVistaPhoto({
      hunt,
      book,
      check,
      clockMoved: false,
      nowMs: NOW_MS + 7 * DAY_MS,
    });
    expect(sevenLate.outcome).toBe('closed');
    const early = judgeVistaPhoto({ hunt, book, check, clockMoved: false, nowMs: NOW_MS - DAY_MS });
    expect(early.outcome).toBe('closed');
    expect(openVistaDays(TODAY)).toEqual([0, 1, 2, 3, 4, 5, 6].map((k) => TODAY - k));
  });

  it('gives a gentle hint for each near miss', () => {
    const { pose, timeS } = hunt.solution;
    const book = emptyVistaBook(hunt.ringKey);
    const judge = (check: VistaCheck) =>
      judgeVistaPhoto({ hunt, book, check, clockMoved: false, nowMs: NOW_MS });
    const lateS = hunt.window.endTimeS + hunt.window.dayLengthS / 4;
    const far = {
      pos: { ...pose.pos, u: hunt.place.pos.u + hunt.tolerance.distanceM * 3 },
      look: pose.look,
    };
    const down = { pos: pose.pos, look: { yaw: pose.look.yaw, pitch: pose.look.pitch - 1.3 } };

    expect(judge(checkVista(hunt, pose, 60, lateS, world))).toMatchObject({
      outcome: 'time',
      message: 'Right place, wrong time.',
    });
    expect(judge(checkVista(hunt, far, 60, timeS, world))).toMatchObject({
      outcome: 'place',
      message: 'Right time, wrong place.',
    });
    expect(judge(checkVista(hunt, far, 60, lateS, world)).message).toBe(
      'Not the place, and not the hour.',
    );
    const framing = judge(checkVista(hunt, down, 60, timeS, world));
    expect(framing.outcome).toBe('framing');
    expect(framing.message).toMatch(
      /^Right place, right time\. Turn the camera to the (star|arch)\.$/,
    );
    expect(vistaHint(hunt, { ...solvingCheck(), solved: false, missing: 'blocked' })).toMatch(
      /in the way/,
    );
    expect(vistaHint(hunt, solvingCheck())).toMatch(/Take the photo/);
  });
});

describe('VistaClockGuard', () => {
  const mid = hunt.solution.timeS;
  const day = hunt.window.dayLengthS;
  const beforeS = hunt.window.startTimeS - 30;

  /** Runs the clock by itself from `fromS` for `seconds`, a reading every half second. */
  function run(guard: VistaClockGuard, fromS: number, seconds: number, wallMs: number): number {
    for (let t = 0; t <= seconds; t += 0.5) guard.observe(fromS + t, wallMs + t * 1000);
    return wallMs + seconds * 1000;
  }

  it('counts a window the clock ran into by itself', () => {
    const guard = new VistaClockGuard();
    run(guard, beforeS, mid - beforeS, 0);
    expect(guard.movedIntoWindow(hunt, mid, fractionAt(hunt, mid))).toBe(false);
  });

  it('does not count a window that was scrubbed into, until it comes round again', () => {
    const guard = new VistaClockGuard();
    let wall = run(guard, beforeS - day / 2, 10, 0);
    // Photo mode's scrubber: the clock lands in the middle of the window.
    guard.observe(mid, wall + 500);
    expect(guard.movedIntoWindow(hunt, mid, fractionAt(hunt, mid))).toBe(true);
    // Waiting inside the same window does not launder it.
    wall = run(guard, mid, 5, wall + 500);
    expect(guard.movedIntoWindow(hunt, mid + 5, fractionAt(hunt, mid + 5))).toBe(true);
    // The next day's window, reached by the clock itself, counts.
    const next = mid + day;
    expect(guard.movedIntoWindow(hunt, next, fractionAt(hunt, next))).toBe(false);
  });

  it('treats a timelapse, a rewind and a page that starts inside the window as moved', () => {
    const lapse = new VistaClockGuard();
    lapse.observe(beforeS, 0);
    // 30x timelapse: half a second of wall clock, fifteen seconds of game clock, into the window.
    for (let k = 1; k <= 4; k++) lapse.observe(beforeS + k * 15, k * 500);
    const t = beforeS + 60;
    expect(t).toBeGreaterThan(hunt.window.startTimeS);
    expect(t).toBeLessThan(hunt.window.endTimeS);
    expect(lapse.movedIntoWindow(hunt, t, fractionAt(hunt, t))).toBe(true);

    const rewind = new VistaClockGuard();
    rewind.observe(hunt.window.endTimeS + 100, 0);
    rewind.observe(mid, 500);
    expect(rewind.movedIntoWindow(hunt, mid, fractionAt(hunt, mid))).toBe(true);

    const fresh = new VistaClockGuard();
    fresh.observe(mid, 0);
    expect(fresh.movedIntoWindow(hunt, mid, fractionAt(hunt, mid))).toBe(true);
    fresh.reset();
    expect(fresh.movedIntoWindow(hunt, mid, fractionAt(hunt, mid))).toBe(false);
  });

  it('forgives a stalled page: a few seconds between readings is not a scrub', () => {
    const guard = new VistaClockGuard();
    guard.observe(beforeS, 0);
    guard.observe(beforeS + 4, 4000);
    guard.observe(beforeS + 4.5, 4500);
    run(guard, beforeS + 4.5, mid - beforeS - 4.5, 4500);
    expect(guard.movedIntoWindow(hunt, mid, fractionAt(hunt, mid))).toBe(false);
    guard.observe(Number.NaN, 1);
    expect(guard.movedIntoWindow(hunt, mid, fractionAt(hunt, mid))).toBe(false);
  });
});

describe('the book and the list', () => {
  it('round-trips through storage, one record per ring', () => {
    const storage = memoryStorage();
    const solved = judgeVistaPhoto({
      hunt,
      book: loadVistaBook(storage, hunt.ringKey),
      check: solvingCheck(),
      clockMoved: false,
      nowMs: NOW_MS,
    }).book;
    expect(saveVistaBook(storage, solved)).toBe(true);
    expect([...storage.data.keys()]).toEqual([VISTA_HUNTS_STORAGE_PREFIX + hunt.ringKey]);
    expect(loadVistaBook(storage, hunt.ringKey)).toEqual(solved);
    expect(loadVistaBook(storage, 'another-ring').solved).toEqual({});
  });

  it('reads damaged or hostile storage as an empty book', () => {
    const key = VISTA_HUNTS_STORAGE_PREFIX + hunt.ringKey;
    for (const raw of [
      '{',
      'null',
      '[]',
      '{"solved":[]}',
      '{"solved":{"nope":{}}}',
      '{"solved":{"2026-12-11":{"template":5}}}',
    ]) {
      expect(loadVistaBook(memoryStorage({ [key]: raw }), hunt.ringKey).solved).toEqual({});
    }
    const throwing: VistaStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(loadVistaBook(throwing, hunt.ringKey).solved).toEqual({});
    expect(saveVistaBook(throwing, emptyVistaBook(hunt.ringKey))).toBe(false);
    expect(saveVistaBook(null, emptyVistaBook(hunt.ringKey))).toBe(false);
    expect(loadVistaBook(null, hunt.ringKey).solved).toEqual({});
  });

  it("lists the last week's hunts, today first, with what is solved", () => {
    const hunts = openVistaDays(TODAY).map((d) => dailyVistaHunt(ctx, d * DAY_MS));
    const older = dailyVistaHunt(ctx, (TODAY - 9) * DAY_MS);
    const yesterday = hunts[1] as VistaHunt;
    const book = judgeVistaPhoto({
      hunt: yesterday,
      book: emptyVistaBook(hunt.ringKey),
      check: solvingCheck(yesterday),
      clockMoved: false,
      nowMs: NOW_MS,
    }).book;
    expect(book.solved[yesterday.date]?.daysLate).toBe(1);
    const rows = vistaListRows([older, ...[...hunts].reverse()], book, TODAY);
    expect(rows).toHaveLength(7);
    expect(rows.map((r) => r.dayIndex)).toEqual(openVistaDays(TODAY));
    expect(rows[0]).toMatchObject({ today: true, solved: false, clue: hunt.clue, date: hunt.date });
    expect(rows[1]).toMatchObject({ today: false, solved: true });
    expect(rows.filter((r) => r.solved)).toHaveLength(1);
  });
});
