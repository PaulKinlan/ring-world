// The hunts controller with stand-ins for the page (#4945): the card's contents, the live hint
// in photo mode, a scrubbed preview not counting, and one solve per hunt.
import type { RingSpec, SimToMain } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import {
  attachPhotoMode,
  PHOTO_BEFORE_COMPOSE_EVENT,
  PHOTO_SAVED_EVENT,
  type PhotoSavedDetail,
} from '../photo-mode/boot.ts';
import { attachVistaHunts, createVistaHunts, type VistaHuntsDeps, type VistaView } from './boot.ts';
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

  it('judges and stages external photos via preparePhoto/commitPhoto without double-solving or counting previews (#5019)', async () => {
    const h = harness();
    const ctl = createVistaHunts(ctx, h.deps);
    h.runIdle();
    const { dailyVistaHunt } = await import('@arcward/sim');
    const hunt = dailyVistaHunt(ctx, NOW_MS);
    const solving: VistaView = { pose: hunt.solution.pose, timeS: hunt.solution.timeS };
    const day = hunt.window.dayLengthS;

    // 1. Scrubbed preview returns 'preview', updates hint, and commitPhoto() stays a no-op.
    ctl.onView({ pose: hunt.solution.pose, timeS: hunt.solution.timeS - day / 2 });
    h.state.nowMs += 500;
    const preview = ctl.preparePhoto(solving);
    expect(preview?.attempt.outcome).toBe('preview');
    expect(ctl.view.solved).toBe(false);
    expect(ctl.commitPhoto()).toBeNull();
    expect(h.data.size).toBe(0);
    expect(h.state.journal).toEqual([]);

    // 2. Natural window solution stages until commitPhoto() runs.
    const next: VistaView = { pose: solving.pose, timeS: solving.timeS + day };
    h.state.nowMs += 500;
    ctl.onView({ pose: solving.pose, timeS: hunt.window.startTimeS + day - 20 });
    runClockTo(h, ctl, next, hunt.window.startTimeS + day - 20);

    const staged = ctl.preparePhoto(next);
    expect(staged?.attempt.outcome).toBe('solved');
    expect(ctl.view.solved).toBe(false);
    expect(h.data.size).toBe(0);

    // A later non-solving preparePhoto() clears the uncommitted staged solve.
    const miss = ctl.preparePhoto({
      pose: { pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: { yaw: 0, pitch: 0 } },
      timeS: next.timeS,
    });
    expect(miss?.attempt.outcome).not.toBe('solved');
    expect(ctl.commitPhoto()).toBeNull();
    expect(ctl.view.solved).toBe(false);

    // Stage again and commit on photo-saved.
    expect(ctl.preparePhoto(next)?.attempt.outcome).toBe('solved');
    const committed = ctl.commitPhoto();
    expect(committed?.outcome).toBe('solved');
    expect(ctl.view.solved).toBe(true);
    expect(h.state.journal).toEqual([hunt.date]);
    expect([...h.data.keys()]).toEqual([VISTA_HUNTS_STORAGE_PREFIX + hunt.ringKey]);

    // Subsequent preparePhoto returns already-solved and never re-commits.
    expect(ctl.preparePhoto(next)?.attempt.outcome).toBe('already-solved');
    expect(ctl.commitPhoto()).toBeNull();
    expect(h.state.journal).toHaveLength(1);
    ctl.stop();
  });

  it('stamps, solves, and journals a hunt when Photo Mode saves a postcard via its hooks (#5019)', async () => {
    const { dailyVistaHunt } = await import('@arcward/sim');
    const hunt = dailyVistaHunt(ctx, NOW_MS);
    const day = hunt.window.dayLengthS;
    const solving: VistaView = { pose: hunt.solution.pose, timeS: hunt.solution.timeS + day };

    let nowMs = NOW_MS;
    let currentView: VistaView = {
      pose: solving.pose,
      timeS: hunt.window.startTimeS + day - 20,
    };
    const simViewListeners = new Set<(m: SimToMain) => void>();
    const storageMap = new Map<string, string>();
    const idleQueue: Array<() => void> = [];
    const stampLabels: string[] = [];
    const journalEvents: unknown[] = [];
    const savedEvents: PhotoSavedDetail[] = [];

    class HookDoc extends EventTarget {
      readonly documentElement = {
        classList: { add: () => {}, remove: () => {}, contains: () => false },
      };
      readonly body = {
        appendChild: () => {},
        classList: { add: () => {}, remove: () => {}, contains: () => false },
      };
      querySelector() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
      createElement(tag: string) {
        if (tag === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext(kind: string) {
              if (kind !== '2d') return null;
              return {
                imageSmoothingEnabled: false,
                imageSmoothingQuality: 'low',
                shadowColor: '',
                shadowBlur: 0,
                fillStyle: '',
                strokeStyle: '',
                lineWidth: 1,
                textAlign: 'left',
                textBaseline: 'alphabetic',
                font: '',
                drawImage: () => {},
                save: () => {},
                restore: () => {},
                translate: () => {},
                rotate: () => {},
                beginPath: () => {},
                arc: () => {},
                fill: () => {},
                stroke: () => {},
                fillText: (text: string) => {
                  stampLabels.push(text);
                },
              };
            },
          };
        }
        return {
          href: '',
          download: '',
          rel: '',
          style: {},
          click: () => {},
          remove: () => {},
        };
      }
    }

    const doc = new HookDoc();
    doc.addEventListener(FIELD_JOURNAL_ACTION_EVENT, (ev) => {
      journalEvents.push((ev as CustomEvent).detail);
    });
    doc.addEventListener(PHOTO_SAVED_EVENT, (ev) => {
      savedEvents.push((ev as CustomEvent<PhotoSavedDetail>).detail);
    });

    const win = Object.assign(new EventTarget(), {
      location: { origin: 'https://arcward.app' },
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => void storageMap.set(k, v),
      },
    });

    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: ['photo-mode', 'vista-hunts'], t: 0.38 },
      flags: ['photo-mode', 'vista-hunts'],
      sim: {
        send: () => {},
        on: (kind: string, cb: (m: SimToMain) => void) => {
          if (kind === 'view') {
            simViewListeners.add(cb);
            return () => simViewListeners.delete(cb);
          }
          return () => {};
        },
      },
      readLiveView: () => ({
        tick: 1,
        pos: currentView.pose.pos,
        look: [currentView.pose.look.yaw, currentView.pose.look.pitch] as const,
      }),
      readCurrentView: () => ({
        pos: currentView.pose.pos,
        look: [currentView.pose.look.yaw, currentView.pose.look.pitch] as const,
        timeS: currentView.timeS,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const capture = {
      requestRaw: async () => {
        throw new Error('unused');
      },
      provider: async () => ({
        source: {} as CanvasImageSource,
        width: 640,
        height: 360,
        via: 'provider' as const,
        nativeScale: 1 as const,
        release() {},
      }),
      dispose() {},
    };

    const vista = attachVistaHunts(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      now: () => nowMs,
      whenIdle: (work) => {
        idleQueue.push(work);
        return () => {};
      },
      capture,
      mountCard: false,
    });
    const photo = attachPhotoMode(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      mountUi: false,
      capture,
      composePostcard: async (_source, width, height) => ({
        blob: new Blob(['png-bytes'], { type: 'image/png' }),
        width,
        height,
      }),
    });

    try {
      while (idleQueue.length > 0) idleQueue.shift()?.();
      expect(vista.controller?.view.solved).toBe(false);

      // Advance the natural clock into today's hunt window.
      const pushView = (v: VistaView) => {
        currentView = v;
        for (const cb of simViewListeners) {
          cb({
            kind: 'view',
            pos: v.pose.pos,
            look: [v.pose.look.yaw, v.pose.look.pitch],
            timeS: v.timeS,
          } as unknown as SimToMain);
        }
      };
      pushView(currentView);
      for (let t = hunt.window.startTimeS + day - 20; t < solving.timeS; t += 0.5) {
        nowMs += 500;
        pushView({ pose: solving.pose, timeS: t });
      }
      nowMs += 500;
      pushView(solving);

      // A cancelled before-compose leaves the hunt open.
      const cancelOnce = (ev: Event) => ev.preventDefault();
      doc.addEventListener(PHOTO_BEFORE_COMPOSE_EVENT, cancelOnce);
      expect(await photo.exportPostcard()).toBe(false);
      doc.removeEventListener(PHOTO_BEFORE_COMPOSE_EVENT, cancelOnce);
      expect(vista.controller?.view.solved).toBe(false);
      expect(savedEvents).toHaveLength(0);
      expect(journalEvents).toHaveLength(0);

      // Pressing Photo Mode's "Save Postcard PNG" stamps, overrides filename, solves, and journals.
      expect(await photo.exportPostcard()).toBe(true);
      expect(stampLabels).toContain('VISTA OF THE DAY');
      expect(stampLabels).toContain(hunt.date);
      expect(savedEvents).toHaveLength(1);
      expect(savedEvents[0]?.filename).toBe(`arcward-vista-tavu-mirel-${hunt.date}.png`);
      expect(vista.controller?.view.solved).toBe(true);
      expect(journalEvents).toHaveLength(1);
      expect(storageMap.has(VISTA_HUNTS_STORAGE_PREFIX + hunt.ringKey)).toBe(true);

      // A second Photo Mode save does not re-stamp, does not override filename, and does not re-log.
      const stampsAfterSolve = stampLabels.length;
      expect(await photo.exportPostcard()).toBe(true);
      expect(stampLabels.length).toBe(stampsAfterSolve);
      expect(savedEvents).toHaveLength(2);
      expect(savedEvents[1]?.filename).toMatch(/^arcward-tavu-mirel-\d{2}-\d{2}\.png$/);
      expect(journalEvents).toHaveLength(1);
    } finally {
      photo.stop();
      vista.stop();
    }
  });

  it('starts tucked on bare / when initialVisible is false and opens on arcward:open-vista-hunts (#5375)', () => {
    class MockEl extends EventTarget {
      className = '';
      id = '';
      textContent = '';
      type = '';
      hidden = false;
      readonly dataset: Record<string, string> = {};
      readonly children: MockEl[] = [];
      readonly attrs = new Map<string, string>();
      readonly tagName: string;
      constructor(tag: string) {
        super();
        this.tagName = tag;
      }
      append(...nodes: MockEl[]): void {
        this.children.push(...nodes);
      }
      appendChild(n: MockEl): MockEl {
        this.children.push(n);
        return n;
      }
      replaceChildren(...nodes: MockEl[]): void {
        this.children.splice(0, this.children.length, ...nodes);
      }
      setAttribute(k: string, v: string): void {
        this.attrs.set(k, v);
      }
      getAttribute(k: string): string | null {
        return this.attrs.get(k) ?? null;
      }
      remove(): void {}
    }
    const head = new MockEl('head');
    const body = new MockEl('body');
    const doc = Object.assign(new EventTarget(), {
      head,
      body,
      createElement: (tag: string) => new MockEl(tag),
      createTextNode: (t: string) => {
        const el = new MockEl('#text');
        el.textContent = t;
        return el;
      },
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      querySelector: () => null,
    });
    const win = Object.assign(new EventTarget(), {
      location: { origin: 'https://arcward.app' },
      localStorage: { getItem: () => null, setItem: () => {} },
    });
    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: [] },
      flags: [],
      sim: { send: () => {}, on: () => () => {} },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const handle = attachVistaHunts(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      whenIdle: () => () => {},
      capture: {
        requestRaw: async () => {
          throw new Error('unused');
        },
        provider: async () => {
          throw new Error('unused');
        },
        dispose() {},
      },
      initialVisible: false,
    });
    const findByClass = (node: MockEl, cls: string): MockEl | undefined => {
      if (node.className.split(/\s+/).includes(cls)) return node;
      for (const ch of node.children) {
        const found = findByClass(ch, cls);
        if (found) return found;
      }
      return undefined;
    };
    const root = findByClass(body, 'aw-vista-hunt');
    expect(root?.hidden).toBe(true);

    const openEv = new Event('arcward:open-vista-hunts', { cancelable: true });
    expect(doc.dispatchEvent(openEv)).toBe(false);
    expect(root?.hidden).toBe(false);

    const closeBtn = root ? findByClass(root, 'aw-vh-close') : undefined;
    expect(closeBtn).toBeDefined();
    closeBtn?.dispatchEvent(new Event('click'));
    expect(root?.hidden).toBe(true);

    handle.stop();
  });

  it('skips boot idle generation while tucked on bare / until activated or preparePhoto runs (#6239)', async () => {
    const { dailyVistaHunt } = await import('@arcward/sim');
    const expected = dailyVistaHunt(ctx, NOW_MS);
    const idleJobs: Array<() => void> = [];

    class TuckedDoc extends EventTarget {
      readonly head = { appendChild: () => {}, querySelector: () => null };
      readonly body = { appendChild: () => {} };
      getElementById = () => null;
      querySelector = () => null;
      createElement() {
        return {
          className: '',
          id: '',
          textContent: '',
          type: '',
          hidden: false,
          dataset: {},
          style: {},
          setAttribute: () => {},
          addEventListener: () => {},
          append: () => {},
          appendChild: () => {},
          replaceChildren: () => {},
          remove: () => {},
        };
      }
      createTextNode = () => ({});
    }

    const doc = new TuckedDoc();
    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: [] },
      flags: [],
      sim: { send: () => {}, on: () => () => {} },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const handle = attachVistaHunts(app, {
      doc: doc as unknown as Document,
      now: () => NOW_MS,
      initialVisible: false,
      whenIdle: (work) => {
        idleJobs.push(work);
        return () => {};
      },
      capture: {
        requestRaw: async () => {
          throw new Error('unused');
        },
        provider: async () => {
          throw new Error('unused');
        },
        dispose() {},
      },
    });

    // Tucked at boot: zero idle jobs queued until opened or Photo Mode prepares a photo.
    expect(idleJobs).toHaveLength(0);

    // External Photo Mode save computes today's hunt synchronously on demand even before card open.
    const detail = {
      pos: expected.solution.pose.pos,
      look: [expected.solution.pose.look.yaw, expected.solution.pose.look.pitch] as const,
      timeS: expected.solution.timeS,
      decorators: [] as unknown[],
    };
    doc.dispatchEvent(new CustomEvent(PHOTO_BEFORE_COMPOSE_EVENT, { detail }));
    expect(handle.controller?.view.date).toBe(expected.date);

    // Opening Vista Hunts card activates idle generation for the rest of the week.
    doc.dispatchEvent(new Event('arcward:open-vista-hunts', { cancelable: true }));
    expect(idleJobs).toHaveLength(1);
    while (idleJobs.length > 0) idleJobs.shift()?.();
    expect(handle.controller?.view.rows).toHaveLength(7);

    handle.stop();
  });

  it('keeps stamp.ts dynamically imported out of boot.ts static graph and stamps on takePhoto solve (#6850)', async () => {
    const { readFileSync } = await import('node:fs');
    const bootSrc = readFileSync(new URL('./boot.ts', import.meta.url), 'utf8');
    expect(bootSrc).not.toMatch(/^\s*import\s+[^;]*from\s+['"]\.\/stamp\.ts['"]/m);
    expect(bootSrc).toContain("import('./stamp.ts')");

    const { dailyVistaHunt } = await import('@arcward/sim');
    const hunt = dailyVistaHunt(ctx, NOW_MS);
    const day = hunt.window.dayLengthS;
    const solving: VistaView = { pose: hunt.solution.pose, timeS: hunt.solution.timeS + day };
    let nowMs = NOW_MS;
    let currentView: VistaView = {
      pose: solving.pose,
      timeS: hunt.window.startTimeS + day - 20,
    };
    const stampLabels: string[] = [];
    const doc = {
      head: { appendChild: () => {} },
      body: { appendChild: () => {} },
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      createElement(tag: string) {
        if (tag === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              imageSmoothingEnabled: false,
              imageSmoothingQuality: 'low',
              shadowColor: '',
              shadowBlur: 0,
              fillStyle: '',
              strokeStyle: '',
              lineWidth: 1,
              textAlign: 'left',
              textBaseline: 'alphabetic',
              font: '',
              drawImage: () => {},
              save: () => {},
              restore: () => {},
              translate: () => {},
              rotate: () => {},
              beginPath: () => {},
              arc: () => {},
              fill: () => {},
              stroke: () => {},
              fillText: (text: string) => void stampLabels.push(text),
            }),
          };
        }
        return { href: '', download: '', rel: '', style: {}, click: () => {}, remove: () => {} };
      },
    } as unknown as Document;

    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: ['vista-hunts'], t: 0.38 },
      flags: ['vista-hunts'],
      sim: { send: () => {}, on: () => () => {} },
      readCurrentView: () => ({
        pos: currentView.pose.pos,
        look: [currentView.pose.look.yaw, currentView.pose.look.pitch] as const,
        timeS: currentView.timeS,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const idleQueue: Array<() => void> = [];
    const handle = attachVistaHunts(app, {
      doc,
      win: Object.assign(new EventTarget(), {
        location: { origin: 'https://arcward.app' },
        localStorage: null,
      }) as unknown as Window,
      now: () => nowMs,
      whenIdle: (work) => {
        idleQueue.push(work);
        return () => {};
      },
      mountCard: false,
      capture: {
        requestRaw: async () => {
          throw new Error('unused');
        },
        provider: async () => ({
          source: {} as CanvasImageSource,
          width: 640,
          height: 360,
          via: 'provider',
          nativeScale: 1,
          release() {},
        }),
        dispose() {},
      },
    });
    while (idleQueue.length > 0) idleQueue.shift()?.();
    handle.controller?.onView(currentView);
    for (let t = hunt.window.startTimeS + day - 20; t < solving.timeS; t += 0.5) {
      nowMs += 500;
      currentView = { pose: solving.pose, timeS: t };
      handle.controller?.onView(currentView);
    }
    nowMs += 500;
    currentView = solving;
    handle.controller?.onView(currentView);
    const attempt = await handle.controller?.takePhoto();
    expect(attempt?.outcome).toBe('solved');
    expect(stampLabels).toContain('VISTA OF THE DAY');
    expect(stampLabels).toContain(hunt.date);
    handle.stop();
  });
});
