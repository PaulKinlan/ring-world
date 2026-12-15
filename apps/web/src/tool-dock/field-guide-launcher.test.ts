import {
  OPTIONS_OPEN_TOOL_EVENT,
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_EVENT,
  type ToolDockDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';

const mockState = vi.hoisted(() => ({
  attachCalls: 0,
  lastOpts: undefined as { mountTrigger?: boolean; startOpen?: boolean } | undefined,
  setOpenCalls: [] as boolean[],
  stopCalls: 0,
  seedAttachCalls: 0,
  seedSetOpenCalls: [] as boolean[],
  seedStopCalls: 0,
  rotdAttachCalls: 0,
  rotdCollapsedCalls: [] as boolean[],
  rotdCalendarCalls: 0,
  rotdStopCalls: 0,
  dayGalleryStopCalls: 0,
}));

vi.mock('../field-guide/boot.ts', () => ({
  attachFieldGuide: (
    _app: App,
    opts?: { readonly mountTrigger?: boolean; readonly startOpen?: boolean },
  ) => {
    mockState.attachCalls++;
    mockState.lastOpts = opts;
    return {
      open: Boolean(opts?.startOpen),
      setOpen(next: boolean) {
        mockState.setOpenCalls.push(next);
      },
      stop() {
        mockState.stopCalls++;
      },
    };
  },
}));

vi.mock('../seed-carrying/boot.ts', () => ({
  attachSeedCarrying: (_app: App, opts?: { readonly startOpen?: boolean }) => {
    mockState.seedAttachCalls++;
    if (opts?.startOpen) mockState.seedSetOpenCalls.push(true);
    return {
      refresh() {},
      setOpen(next = true) {
        mockState.seedSetOpenCalls.push(next);
      },
      stop() {
        mockState.seedStopCalls++;
      },
    };
  },
}));

vi.mock('../ring-of-the-day/boot.ts', () => ({
  attachRingOfTheDay: () => {
    mockState.rotdAttachCalls++;
    return {
      element: {} as HTMLElement,
      refresh() {},
      setCollapsed(next: boolean) {
        mockState.rotdCollapsedCalls.push(next);
      },
      openCalendar() {
        mockState.rotdCalendarCalls++;
        return undefined;
      },
      stop() {
        mockState.rotdStopCalls++;
      },
    };
  },
}));

vi.mock('../day-gallery/boot.ts', () => ({
  attachDayGallery: () => ({
    refresh: async () => null,
    openGallery: async () => undefined,
    stop() {
      mockState.dayGalleryStopCalls++;
    },
  }),
}));

import { attachToolDock } from './boot.ts';

describe('tool-dock field-guide in-page lazy launcher (#6445)', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    mockState.attachCalls = 0;
    mockState.lastOpts = undefined;
    mockState.setOpenCalls.length = 0;
    mockState.stopCalls = 0;
    mockState.seedAttachCalls = 0;
    mockState.seedSetOpenCalls.length = 0;
    mockState.seedStopCalls = 0;
    mockState.rotdAttachCalls = 0;
    mockState.rotdCollapsedCalls.length = 0;
    mockState.rotdCalendarCalls = 0;
    mockState.rotdStopCalls = 0;
    mockState.dayGalleryStopCalls = 0;
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
  });

  it('lazy-loads Field Guide in-place without reload, flips Launch -> Open, re-opens on repeat trigger, and stops cleanly', async () => {
    const docTarget = new EventTarget();
    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: () => null,
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = {
      location: { href: 'https://arcward.app/' },
    } as unknown as Window & typeof globalThis;

    const published: ToolDockDetail[] = [];
    docTarget.addEventListener(TOOL_DOCK_EVENT, (ev) => {
      const detail = (ev as CustomEvent<ToolDockDetail>).detail;
      if (detail.active) published.push(detail);
    });

    const navigate = vi.fn();
    const app = { flags: [], started: Promise.resolve(true) } as unknown as App;
    const detach = attachToolDock(app, { navigate });
    await app.started;
    await Promise.resolve();

    expect(mockState.attachCalls).toBe(0);
    expect(published.at(-1)?.items.find((i) => i.id === 'field-guide')).toMatchObject({
      active: false,
      badge: 'Launch',
    });

    // 1st click in Tools lazy-imports and opens Field Guide immediately with zero page reload.
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'field-guide', flag: 'field-guide', active: false },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));

    expect(navigate).not.toHaveBeenCalled();
    expect(mockState.attachCalls).toBe(1);
    expect(mockState.lastOpts).toEqual({ mountTrigger: false, startOpen: true });
    expect(mockState.setOpenCalls).toEqual([true]);
    expect(published.at(-1)?.items.find((i) => i.id === 'field-guide')).toMatchObject({
      active: true,
      badge: 'Open',
    });

    // 2nd trigger (e.g. via Options arcward:open-tool) re-opens existing controller without re-attaching.
    const openToolEv = new CustomEvent(OPTIONS_OPEN_TOOL_EVENT, {
      cancelable: true,
      detail: { id: 'field-guide', flag: 'field-guide' },
    });
    expect(docTarget.dispatchEvent(openToolEv)).toBe(false);
    await Promise.resolve();

    expect(navigate).not.toHaveBeenCalled();
    expect(mockState.attachCalls).toBe(1);
    expect(mockState.setOpenCalls).toEqual([true, true]);

    detach();
    expect(mockState.stopCalls).toBe(1);
  });

  it('lazy-loads seed-carrying and ring-of-the-day in-place without reload (#6504)', async () => {
    const docTarget = new EventTarget();
    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: () => null,
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = {
      location: { href: 'https://arcward.app/' },
    } as unknown as Window & typeof globalThis;

    const published: ToolDockDetail[] = [];
    docTarget.addEventListener(TOOL_DOCK_EVENT, (ev) => {
      const detail = (ev as CustomEvent<ToolDockDetail>).detail;
      if (detail.active) published.push(detail);
    });

    const navigate = vi.fn();
    const app = { flags: [], started: Promise.resolve(true) } as unknown as App;
    const detach = attachToolDock(app, { navigate });
    await app.started;
    await Promise.resolve();

    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'seed-carrying', flag: 'seed-carrying', active: false },
      }),
    );
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'ring-of-the-day', flag: 'ring-of-the-day', active: false },
      }),
    );
    await vi.dynamicImportSettled();
    await new Promise((r) => setTimeout(r, 0));

    expect(navigate).not.toHaveBeenCalled();
    expect(mockState.seedAttachCalls).toBe(1);
    expect(mockState.rotdAttachCalls).toBe(1);
    expect(mockState.rotdCalendarCalls).toBe(0);
    expect(published.at(-1)?.items.find((i) => i.id === 'seed-carrying')).toMatchObject({
      active: true,
      badge: 'Open',
    });
    expect(published.at(-1)?.items.find((i) => i.id === 'ring-of-the-day')).toMatchObject({
      active: true,
      badge: 'Open',
    });

    // Repeat triggers reopen seed panel and open calendar without duplicate mounts.
    const calendarRequests: unknown[] = [];
    docTarget.addEventListener('arcward:open-ring-of-the-day', (ev) => {
      calendarRequests.push((ev as CustomEvent<unknown>).detail);
      ev.preventDefault();
    });
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'seed-carrying', flag: 'seed-carrying', active: true },
      }),
    );
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'ring-of-the-day', flag: 'ring-of-the-day', active: true },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(mockState.seedAttachCalls).toBe(1);
    expect(mockState.rotdAttachCalls).toBe(1);
    expect(calendarRequests).toEqual([{ openCalendar: true }]);

    detach();
    expect(mockState.seedStopCalls).toBe(1);
    expect(mockState.rotdStopCalls).toBe(1);
    expect(mockState.dayGalleryStopCalls).toBe(1);
  });
});
