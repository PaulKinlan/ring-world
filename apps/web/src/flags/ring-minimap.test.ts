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
    dispatchEvent: docBus.dispatchEvent.bind(docBus),
  };

  const win = new EventTarget();
  return { doc, win, headChildren, bodyChildren };
}

describe('flags/ring-minimap (#3377, #4765)', () => {
  it('registers as opt-in and mounts a lightweight resting pill without loading ring-minimap/boot', async () => {
    const flags = allFlags({ './ring-minimap.ts': ringMinimapFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(RING_MINIMAP_FLAG);
    expect(flags[0]?.defaultEnabled).toBeUndefined();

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
    expect(bodyChildren).toHaveLength(0);
    expect(headChildren).toHaveLength(0);

    // arcward:open-ring-minimap upgrades to full controller open on bare `/` without reload.
    const openEv = new CustomEvent('arcward:open-ring-minimap', { cancelable: true });
    expect(doc.dispatchEvent(openEv)).toBe(false);
    await vi.dynamicImportSettled();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith(app, { startOpen: true, mountTrigger: false });

    stop?.();
  });

  it('accepts Tools opens during explicit boot and releases the listener on stop or handoff', async () => {
    const { doc } = createFakeDom();
    vi.stubGlobal('document', doc);
    const attach = vi
      .spyOn(minimapBoot, 'attachRingMinimap')
      .mockReturnValue({ stop: vi.fn() } as unknown as minimapBoot.RingMinimapController);
    const app = { address: { flags: [RING_MINIMAP_FLAG] } } as unknown as App;
    const requestOpen = () =>
      doc.dispatchEvent(new CustomEvent('arcward:open-ring-minimap', { cancelable: true }));

    const cancel = ringMinimapFlag.apply?.(app);
    expect(requestOpen()).toBe(false);
    cancel?.();
    expect(requestOpen()).toBe(true);
    await vi.dynamicImportSettled();
    expect(attach).not.toHaveBeenCalled();

    const stop = ringMinimapFlag.apply?.(app);
    expect(requestOpen()).toBe(false);
    await vi.dynamicImportSettled();
    expect(attach).toHaveBeenCalledExactlyOnceWith(app, { mountTrigger: true, startOpen: true });
    // The mocked controller has no listener, so a stale boot listener would cancel this.
    expect(requestOpen()).toBe(true);
    stop?.();

    const stopTwice = ringMinimapFlag.apply?.(app);
    expect(requestOpen()).toBe(false);
    expect(requestOpen()).toBe(false);
    await vi.dynamicImportSettled();
    expect(attach).toHaveBeenLastCalledWith(app, { mountTrigger: true, startOpen: false });
    stopTwice?.();
  });

  it('activates cleanly on Alt+Shift+5, tears down without loading on early stop(), and honors explicit ?flags=ring-minimap', async () => {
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
    expect(bodyChildren).toHaveLength(0);
    earlyStop?.();
    await vi.dynamicImportSettled();
    expect(bodyChildren).toHaveLength(0);
    expect(headChildren).toHaveLength(0);
    expect(attachSpy).not.toHaveBeenCalled();

    // Alt+Shift+5 loads full minimap controller with mountTrigger: false.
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
    expect(attachSpy).toHaveBeenCalledWith(app, { startOpen: true, mountTrigger: false });
    stop2?.();
    expect(stopCtrl).toHaveBeenCalledTimes(1);

    // Explicit `?flags=ring-minimap` loads boot.ts eagerly with mountTrigger: true.
    const explicitStop = ringMinimapFlag.apply?.({
      address: { ring: 'amber-hollow', overrides: {}, flags: [RING_MINIMAP_FLAG] },
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(2);
    expect(attachSpy).toHaveBeenLastCalledWith(expect.anything(), {
      mountTrigger: true,
      startOpen: false,
    });
    explicitStop?.();
    expect(stopCtrl).toHaveBeenCalledTimes(2);
  });
});
