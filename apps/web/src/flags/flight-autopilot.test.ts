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
  };

  const win = new EventTarget();
  return { doc, win, headChildren, bodyChildren };
}

describe('flags/flight-autopilot (#331, #4765)', () => {
  it('mounts resting .aw-fa-host pill without loading flight-autopilot/boot and opens on click or Alt+Shift+=', async () => {
    const flags = allFlags({ './flight-autopilot.ts': flightAutopilotFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(FLIGHT_AUTOPILOT_FLAG);
    expect(flags[0]?.defaultEnabled).toBe(true);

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
    expect(bodyChildren).toHaveLength(1);
    expect(bodyChildren[0]?.className).toBe('aw-fa-host');
    const pill = bodyChildren[0]?.children[0];
    expect(pill?.className).toBe('aw-fa-pill');
    expect(headChildren).toHaveLength(1);
    expect(headChildren[0]?.textContent).toContain('.aw-clean');

    // Click upgrades cleanly and opens autopilot panel.
    pill?.dispatchEvent(new Event('click'));
    await vi.dynamicImportSettled();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(setOpen).toHaveBeenCalledWith(true);
    expect(bodyChildren).toHaveLength(0);
    expect(headChildren).toHaveLength(0);

    stop?.();
    expect(stopCtrl).toHaveBeenCalledTimes(1);
  });

  it('activates on Alt+Shift+= hotkey and cleans up stub DOM on early stop()', async () => {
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
    expect(setOpen).toHaveBeenCalledWith(true);
    expect(headChildren).toHaveLength(0);
    stop2?.();
  });
});
