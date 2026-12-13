import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import * as autopilotBoot from '../flight-autopilot/boot.ts';
import { allFlags } from '../skeleton/flags.ts';
import flightAutopilotFlag, { FLIGHT_AUTOPILOT_FLAG } from './flight-autopilot.ts';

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
    append(...nodes: FakeEl[]): void;
    setAttribute(k: string, v: string): void;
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
      append(...nodes: FakeEl[]) {
        for (const n of nodes) el.appendChild(n);
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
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

describe('flags/flight-autopilot (#331, #4765)', () => {
  it('mounts resting .aw-fa-host pill without loading flight-autopilot/boot and opens on click or Alt+Shift+=', async () => {
    const flags = allFlags({ './flight-autopilot.ts': flightAutopilotFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(FLIGHT_AUTOPILOT_FLAG);
    expect(flags[0]?.defaultEnabled).toBeUndefined();

    const { doc, win, headChildren, bodyChildren } = createFakeDom();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);

    const setOpen = vi.fn();
    const stopCtrl = vi.fn();
    const attachSpy = vi.spyOn(autopilotBoot, 'attachFlightAutopilot').mockReturnValue({
      setOpen,
      stop: stopCtrl,
    } as unknown as autopilotBoot.FlightAutopilotController);

    const app = { onRingChange: () => () => {} } as unknown as App;
    const stop = flightAutopilotFlag.apply?.(app);
    expect(typeof stop).toBe('function');
    await vi.dynamicImportSettled();

    expect(attachSpy).not.toHaveBeenCalled();
    expect(bodyChildren).toHaveLength(0);
    expect(headChildren).toHaveLength(0);

    // arcward:open-flight-autopilot upgrades cleanly without reload and opens autopilot panel.
    const openEv = new CustomEvent('arcward:open-flight-autopilot', { cancelable: true });
    expect(doc.dispatchEvent(openEv)).toBe(false);
    await vi.dynamicImportSettled();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith(app, { mountTrigger: false });
    expect(setOpen).toHaveBeenCalledWith(true);

    stop?.();
    expect(stopCtrl).toHaveBeenCalledTimes(1);
  });

  it('mounts resting pill when explicit ?flags=flight-autopilot is set and wakes on Alt+Shift+=', async () => {
    const { doc, win, headChildren, bodyChildren } = createFakeDom();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);

    const setOpen = vi.fn();
    const attachSpy = vi.spyOn(autopilotBoot, 'attachFlightAutopilot').mockReturnValue({
      setOpen,
      stop: vi.fn(),
    } as unknown as autopilotBoot.FlightAutopilotController);

    const app = { onRingChange: () => () => {} } as unknown as App;

    const earlyStop = flightAutopilotFlag.apply?.(app);
    await vi.dynamicImportSettled();
    earlyStop?.();
    await vi.dynamicImportSettled();
    expect(attachSpy).not.toHaveBeenCalled();
    expect(bodyChildren).toHaveLength(0);

    const stop2 = flightAutopilotFlag.apply?.(app);
    await vi.dynamicImportSettled();
    const ev = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'Equal',
      altKey: true,
      shiftKey: true,
    });
    win.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await vi.dynamicImportSettled();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith(app, { mountTrigger: false });
    expect(setOpen).toHaveBeenCalledWith(true);
    expect(headChildren).toHaveLength(0);
    stop2?.();

    attachSpy.mockClear();
    const explicitStop = flightAutopilotFlag.apply?.({
      address: { ring: 'amber-hollow', overrides: {}, flags: [FLIGHT_AUTOPILOT_FLAG] },
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy.mock.calls[0]?.[1]).toEqual({ mountTrigger: true });
    explicitStop?.();
  });
});
