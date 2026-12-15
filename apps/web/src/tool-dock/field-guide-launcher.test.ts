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

import { attachToolDock } from './boot.ts';

describe('tool-dock field-guide in-page lazy launcher (#6445)', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    mockState.attachCalls = 0;
    mockState.lastOpts = undefined;
    mockState.setOpenCalls.length = 0;
    mockState.stopCalls = 0;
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
});
