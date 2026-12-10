import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import * as minimapBoot from '../ring-minimap/boot.ts';
import { allFlags } from '../skeleton/flags.ts';
import ringMinimapFlag, { RING_MINIMAP_FLAG } from './ring-minimap.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createFakeDom() {
  interface FakeEl {
    tagName: string;
    id: string;
    className: string;
    textContent: string;
    disabled?: boolean;
    dataset: Record<string, string>;
    parentList: FakeEl[] | null;
    appendChild(child: FakeEl): FakeEl;
    setAttribute(k: string, v: string): void;
    getAttribute(k: string): string | null;
    addEventListener: EventTarget['addEventListener'];
    removeEventListener: EventTarget['removeEventListener'];
    dispatchEvent: EventTarget['dispatchEvent'];
    remove(): void;
    children: FakeEl[];
  }
  const byId = new Map<string, FakeEl>();
  const headChildren: FakeEl[] = [];
  const bodyChildren: FakeEl[] = [];

  function makeEl(tagName: string): FakeEl {
    const bus = new EventTarget();
    const attrs = new Map<string, string>();
    const children: FakeEl[] = [];
    const el: FakeEl = {
      tagName: tagName.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      dataset: {} as Record<string, string>,
      parentList: null,
      appendChild(child: FakeEl): FakeEl {
        children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
      dispatchEvent: bus.dispatchEvent.bind(bus),
      remove() {
        if (el.id) byId.delete(el.id);
        const list = el.parentList;
        if (list) {
          const idx = list.indexOf(el);
          if (idx >= 0) list.splice(idx, 1);
        }
      },
      children,
    };
    return el;
  }

  const docBus = new EventTarget();
  const doc = {
    head: {
      appendChild(el: FakeEl): FakeEl {
        el.parentList = headChildren;
        headChildren.push(el);
        if (el.id) byId.set(el.id, el);
        return el;
      },
    },
    body: {
      appendChild(el: FakeEl): FakeEl {
        el.parentList = bodyChildren;
        bodyChildren.push(el);
        return el;
      },
    },
    createElement: makeEl,
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: () => null,
    addEventListener: docBus.addEventListener.bind(docBus),
    removeEventListener: docBus.removeEventListener.bind(docBus),
  };

  const win = new EventTarget();
  return { doc, win, headChildren, bodyChildren };
}

describe('flags/ring-minimap (#3377, #4765)', () => {
  it('registers with defaultEnabled: true and mounts a lightweight resting pill without loading ring-minimap/boot', async () => {
    const flags = allFlags({ './ring-minimap.ts': ringMinimapFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(RING_MINIMAP_FLAG);
    expect(flags[0]?.defaultEnabled).toBe(true);

    const { doc, win, headChildren, bodyChildren } = createFakeDom();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);

    const attachSpy = vi
      .spyOn(minimapBoot, 'attachRingMinimap')
      .mockReturnValue({ stop: vi.fn() } as unknown as minimapBoot.RingMinimapController);

    const app = {
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const stop = ringMinimapFlag.apply?.(app);
    expect(typeof stop).toBe('function');
    await vi.dynamicImportSettled();

    expect(attachSpy).not.toHaveBeenCalled();
    expect(bodyChildren).toHaveLength(1);
    expect(bodyChildren[0]?.className).toBe('aw-rm-root');
    const trigger = bodyChildren[0]?.children[0];
    expect(trigger?.className).toBe('aw-rm-trigger');
    expect(headChildren).toHaveLength(1);
    expect(headChildren[0]?.textContent).toContain('.aw-clean');

    // Clicking the resting pill removes stub DOM/style and upgrades to full controller open.
    trigger?.dispatchEvent(new Event('click'));
    await vi.dynamicImportSettled();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith(app, { startOpen: true });
    expect(bodyChildren).toHaveLength(0);
    expect(headChildren).toHaveLength(0);

    stop?.();
  });

  it('activates cleanly on Alt+Shift+5 and cleans up stub DOM on stop() without loading', async () => {
    const { doc, win, headChildren, bodyChildren } = createFakeDom();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);

    const stopCtrl = vi.fn();
    const attachSpy = vi
      .spyOn(minimapBoot, 'attachRingMinimap')
      .mockReturnValue({ stop: stopCtrl } as unknown as minimapBoot.RingMinimapController);

    const app = { onRingChange: () => () => {} } as unknown as App;

    // Early stop tears down stub without dynamic import.
    const earlyStop = ringMinimapFlag.apply?.(app);
    await vi.dynamicImportSettled();
    expect(bodyChildren).toHaveLength(1);
    earlyStop?.();
    await vi.dynamicImportSettled();
    expect(bodyChildren).toHaveLength(0);
    expect(headChildren).toHaveLength(0);
    expect(attachSpy).not.toHaveBeenCalled();

    // Alt+Shift+5 loads full minimap controller.
    const stop2 = ringMinimapFlag.apply?.(app);
    await vi.dynamicImportSettled();
    const ev = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'Digit5',
      altKey: true,
      shiftKey: true,
    });
    win.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await vi.dynamicImportSettled();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    stop2?.();
    expect(stopCtrl).toHaveBeenCalledTimes(1);

    // Explicit `?flags=ring-minimap` loads boot.ts eagerly.
    const explicitStop = ringMinimapFlag.apply?.({
      address: { ring: 'amber-hollow', overrides: {}, flags: [RING_MINIMAP_FLAG] },
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(2);
    explicitStop?.();
    expect(stopCtrl).toHaveBeenCalledTimes(2);
  });
});
