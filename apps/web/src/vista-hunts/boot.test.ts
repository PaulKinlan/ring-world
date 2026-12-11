// The hunts controller with stand-ins for the page (#4945): the card's contents, the live hint
// in photo mode, a scrubbed preview not counting, and one solve per hunt.
import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { createVistaHunts, type VistaHuntsDeps, type VistaView } from './boot.ts';
import { VISTA_HUNTS_STORAGE_PREFIX } from './model.ts';
import type { VistaCardView } from './ui.ts';

const NOW_MS = Date.UTC(2026, 11, 11, 17, 0);
const { spec } = ringSpecFromName('tavu-mirel', presets.small as never) as { spec: RingSpec };
const ctx = ringContext(spec);

function harness() {
  const data = new Map<string, string>();
  const idle: (() => void)[] = [];
  const state = {
    nowMs: NOW_MS,
    view: null as VistaView | null,
    postcards: [] as string[],
    journal: [] as string[],
    renders: [] as VistaCardView[],
    postcardWorks: true,
  };
  const deps: VistaHuntsDeps = {
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) },
    now: () => state.nowMs,
    readView: () => state.view,
    savePostcard: async (hunt) => {
      if (!state.postcardWorks) throw new Error('no GPU');
      state.postcards.push(hunt.date);
      return true;
    },
    writeJournal: (hunt) => void state.journal.push(hunt.date),
    whenIdle: (work) => {
      idle.push(work);
      return () => {
        const at = idle.indexOf(work);
        if (at >= 0) idle.splice(at, 1);
      };
    },
    render: (view) => void state.renders.push(view),
  };
  const runIdle = (): void => {
    while (idle.length > 0) idle.shift()?.();
  };
  return { deps, state, data, idle, runIdle };
}

/** Lets the game clock run by itself from before the window to the middle of it. */
function runClockTo(
  h: ReturnType<typeof harness>,
  ctl: ReturnType<typeof createVistaHunts>,
  view: VistaView,
  fromS: number,
): void {
  for (let t = fromS; t < view.timeS; t += 0.5) {
    h.state.nowMs += 500;
    ctl.onView({ pose: view.pose, timeS: t });
  }
  h.state.nowMs += 500;
  ctl.onView(view);
}

describe('createVistaHunts', () => {
  it("works out today's hunt first, then the rest of the week, one per idle moment", () => {
    const h = harness();
    const ctl = createVistaHunts(ctx, h.deps);
    expect(ctl.view).toMatchObject({ date: '', clue: '', rows: [] });
    expect(h.idle).toHaveLength(1);
    h.idle.shift()?.();
    expect(ctl.view).toMatchObject({ date: '2026-12-11', today: true, solved: false });
    expect(ctl.view.clue.length).toBeGreaterThan(20);
    expect(ctl.view.plainClue).not.toBe(ctl.view.clue);
    expect(ctl.view.rows).toHaveLength(1);
    h.runIdle();
    expect(ctl.view.rows.map((r) => r.date)).toEqual([
      '2026-12-11',
      '2026-12-10',
      '2026-12-09',
      '2026-12-08',
      '2026-12-07',
      '2026-12-06',
      '2026-12-05',
    ]);
    ctl.select('2026-12-09');
    expect(ctl.view).toMatchObject({ date: '2026-12-09', today: false });
    ctl.select('1999-01-01');
    expect(ctl.view.date).toBe('2026-12-09');
    ctl.stop();
  });

  it('does not count a time-scrubbed photo mode preview, then counts the real thing once', async () => {
    const h = harness();
    const ctl = createVistaHunts(ctx, h.deps);
    h.runIdle();
    const { dailyVistaHunt } = await import('@arcward/sim');
    const hunt = dailyVistaHunt(ctx, NOW_MS);
    const solving: VistaView = { pose: hunt.solution.pose, timeS: hunt.solution.timeS };
    const day = hunt.window.dayLengthS;

    // The player stands at the place half a day early, opens photo mode and scrubs to the hour.
    h.state.view = { pose: hunt.solution.pose, timeS: hunt.solution.timeS - day / 2 };
    ctl.onView(h.state.view);
    ctl.setPhotoMode(true);
    expect(ctl.view.hint).toBe('Right place, wrong time.');
    h.state.nowMs += 500;
    h.state.view = solving;
    ctl.onView(solving);
    expect(ctl.view.hint).toBe('Everything lines up. Take the photo.');
    const preview = await ctl.takePhoto();
    expect(preview?.outcome).toBe('preview');
    expect(ctl.view.solved).toBe(false);
    expect(h.state.postcards).toEqual([]);
    expect(h.data.size).toBe(0);

    // The next day the clock runs into the window by itself.
    const next: VistaView = { pose: solving.pose, timeS: solving.timeS + day };
    h.state.nowMs += 500;
    ctl.onView({ pose: solving.pose, timeS: hunt.window.startTimeS + day - 20 });
    runClockTo(h, ctl, next, hunt.window.startTimeS + day - 20);
    h.state.view = next;
    const solved = await ctl.takePhoto();
    expect(solved?.outcome).toBe('solved');
    expect(ctl.view).toMatchObject({ solved: true, busy: false });
    expect(ctl.view.rows[0]).toMatchObject({ today: true, solved: true });
    expect(h.state.postcards).toEqual([hunt.date]);
    expect(h.state.journal).toEqual([hunt.date]);
    expect([...h.data.keys()]).toEqual([VISTA_HUNTS_STORAGE_PREFIX + hunt.ringKey]);

    // A solved hunt cannot be solved twice: no second postcard, no second journal entry.
    const again = await ctl.takePhoto();
    expect(again?.outcome).toBe('already-solved');
    expect(h.state.postcards).toHaveLength(1);
    expect(h.state.journal).toHaveLength(1);
    ctl.stop();

    // Nor after a reload: the book comes back from storage.
    const reloaded = createVistaHunts(ctx, h.deps);
    h.runIdle();
    expect(reloaded.view.solved).toBe(true);
    h.state.view = next;
    expect((await reloaded.takePhoto())?.outcome).toBe('already-solved');
    expect(h.state.postcards).toHaveLength(1);
    reloaded.stop();
  });

  it('still solves when no picture can be saved, and says so', async () => {
    const h = harness();
    h.state.postcardWorks = false;
    const ctl = createVistaHunts(ctx, h.deps);
    h.runIdle();
    const { dailyVistaHunt } = await import('@arcward/sim');
    const hunt = dailyVistaHunt(ctx, NOW_MS);
    const solving: VistaView = { pose: hunt.solution.pose, timeS: hunt.solution.timeS };
    ctl.onView({ pose: solving.pose, timeS: hunt.window.startTimeS - 20 });
    runClockTo(h, ctl, solving, hunt.window.startTimeS - 20);
    h.state.view = solving;
    expect((await ctl.takePhoto())?.outcome).toBe('solved');
    expect(ctl.view.solved).toBe(true);
    expect(ctl.view.hint).toMatch(/no picture could be saved/);
    expect(h.state.journal).toEqual([hunt.date]);
    ctl.stop();
  });

  it('waits for a camera, and deals a new hunt when the UTC day turns over', async () => {
    const h = harness();
    const ctl = createVistaHunts(ctx, h.deps);
    h.runIdle();
    expect(await ctl.takePhoto()).toBeNull();
    expect(ctl.view.hint).toBe('Waiting for the camera.');
    h.state.nowMs = Date.UTC(2026, 11, 12, 0, 0, 5);
    ctl.onView({
      pose: { pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: { yaw: 0, pitch: 0 } },
      timeS: 1,
    });
    h.runIdle();
    expect(ctl.view).toMatchObject({ date: '2026-12-12', today: true });
    expect(ctl.view.rows.map((r) => r.date)).toContain('2026-12-11');
    expect(ctl.view.rows).toHaveLength(7);
    ctl.stop();
    const before = h.state.renders.length;
    ctl.select('2026-12-11');
    expect(h.state.renders.length).toBe(before);
  });
});
