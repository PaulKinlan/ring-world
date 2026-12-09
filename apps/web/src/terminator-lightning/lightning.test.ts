import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import rimLightningFlag, { RIM_LIGHTNING_FLAG } from '../flags/rim-lightning.ts';
import { attachRimLightning, shouldIgnoreRimLightningKeyEvent } from './boot.ts';
import {
  attachTerminatorLightningRenderBridge,
  type RimLightningSender,
  sanitizeStormCellItem,
  type TerminatorLightningPassTaker,
} from './render-bridge.ts';
import { buildTerminatorStormSample } from './storm.ts';

function makeSpec(seed?: bigint): RingSpec {
  const base = ringSpecFromName('amber-hollow', {}).spec;
  return seed === undefined ? base : { ...base, seed };
}

class FakeEl {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  type = '';
  children: FakeEl[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, Set<(e: unknown) => void>>();
  removed = false;
  classList = {
    classes: new Set<string>(),
    contains: (name: string) => this.classList.classes.has(name),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: FakeEl[]): void {
    this.children.push(...nodes);
  }
  appendChild(node: FakeEl): FakeEl {
    this.children.push(node);
    return node;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, event: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }
  remove(): void {
    this.removed = true;
  }
}

class FakeDoc {
  documentElement = new FakeEl('html');
  head = new FakeEl('head');
  body = new FakeEl('body');
  activeElement: unknown = null;
  cleanSelector = false;
  modalSelector = false;
  ariaModalSelector = false;

  createElement(tag: string): FakeEl {
    return new FakeEl(tag);
  }
  getElementById(id: string): FakeEl | null {
    return [...this.head.children, ...this.body.children].find((e) => e.id === id) ?? null;
  }
  querySelector(selector: string): FakeEl | null {
    if (selector === '.aw-ui.aw-clean' && this.cleanSelector) return new FakeEl('div');
    if (selector === 'dialog[open]' && this.modalSelector) return new FakeEl('dialog');
    if (selector === '[aria-modal="true"]:not([hidden])' && this.ariaModalSelector) {
      return new FakeEl('div');
    }
    if (selector === '.aw-tl-hud') {
      return (
        this.body.children.find((e) => e.className.includes('aw-tl-hud') && !e.removed) ?? null
      );
    }
    return null;
  }
}

describe('Terminator Lightning (?flags=rim-lightning)', () => {
  it('activates along dusk/terminator fronts, clears at bright noon & vacuum, and locks calm state in reducedMotion', () => {
    const spec = makeSpec();
    const pos = { ts0: 0, s: 5_000, u: 0, h: 40 };

    const umbraTimeS = timeForDayFraction(spec, pos.s, 0.0);
    const noonTimeS = timeForDayFraction(spec, pos.s, 0.5);

    const duskSample = buildTerminatorStormSample(spec, pos, umbraTimeS, false);
    const noonSample = buildTerminatorStormSample(spec, pos, noonTimeS, false);
    const vacuumSample = buildTerminatorStormSample(
      { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } },
      pos,
      umbraTimeS,
      false,
    );
    const calmA = buildTerminatorStormSample(spec, pos, umbraTimeS, true);
    const calmB = buildTerminatorStormSample(spec, pos, umbraTimeS + 40, true);

    expect(duskSample.activeCount).toBe(8);
    expect(duskSample.stormActivity).toBeGreaterThan(0.2);
    expect(noonSample.activeCount).toBe(0);
    expect(vacuumSample.activeCount).toBe(0);
    expect(calmA.cells[0]).toEqual(calmB.cells[0]);
  });

  it('delivers storm cells over awaited MessageChannel into attachTerminatorLightningRenderBridge and ignores stale ringKeys', async () => {
    const specA = makeSpec(111n);
    const specB = makeSpec(222n);
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const listeners = new Set<(ev: MessageEvent) => void>();
    const scope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') listeners.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const hooks = attachTerminatorLightningRenderBridge(scope);
    let receivedCells: unknown[] = [];
    let receivedActivity: number | undefined;
    let receivedActive: boolean | undefined;
    let receivedReduced: boolean | undefined;

    const fakePass: TerminatorLightningPassTaker = {
      name: 'terminator-lightning',
      order: 352,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setCells(cells) {
        receivedCells = [...cells];
      },
      setStormActivity(v) {
        receivedActivity = v;
      },
      setActive(v) {
        receivedActive = v;
      },
      setReducedMotion(v) {
        receivedReduced = v;
      },
    };
    hooks.onRing?.(specA);
    hooks.onPasses?.([fakePass as RenderPass], specA);

    const channel = new MessageChannel();
    for (const fn of listeners) {
      fn({ data: { __arcwardRimLightningPort: true, port: channel.port2 } } as MessageEvent);
    }

    channel.port1.postMessage({
      type: 'setRimLightning',
      ringKey: keyB,
      cells: [
        {
          pos: { ts0: 0, s: 12_000, u: 0, h: 400 },
          axisS: 0,
          axisU: 0,
          axisH: 1,
          heightM: 4_200,
          widthM: 280,
          spriteOffsetM: 2_600,
          intensity: 1,
        },
      ],
      stormActivity: 0.9,
      active: true,
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(receivedCells.length).toBe(0);

    channel.port1.postMessage({
      type: 'setRimLightning',
      ringKey: keyA,
      cells: [
        {
          pos: { ts0: 0, s: 14_000, u: 250, h: 450 },
          axisS: 0.04,
          axisU: 0.02,
          axisH: 0.99,
          heightM: 4_500,
          widthM: 320,
          spriteOffsetM: 2_800,
          intensity: 1.2,
        },
      ],
      stormActivity: 0.88,
      active: true,
      reducedMotion: true,
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(receivedCells.length).toBe(1);
    expect(receivedActivity).toBeCloseTo(0.88, 4);
    expect(receivedActive).toBe(true);
    expect(receivedReduced).toBe(true);

    expect(
      sanitizeStormCellItem({
        pos: { ts0: 0, s: 100, u: 0, h: 400 },
        axisS: 0,
        axisU: 0,
        axisH: 0,
        heightM: 4000,
        widthM: 200,
        spriteOffsetM: 2000,
        intensity: 1,
      }),
    ).toBeNull();

    channel.port1.close();
    channel.port2.close();
  });

  it('enforces #5106 hotkey guards (Alt+Shift+E, Clean View, modals, scoped host isolation) and cleans DOM + <style> on stop()', () => {
    expect(rimLightningFlag.name).toBe(RIM_LIGHTNING_FLAG);
    const doc = new FakeDoc();
    const winListeners = new Map<string, Set<(e: unknown) => void>>();
    const win = {
      addEventListener(type: string, fn: (e: unknown) => void) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const sent: unknown[] = [];
    const sender: RimLightningSender = {
      send(key, cells, opts) {
        sent.push({ key, count: cells.length, opts });
      },
      setReducedMotion() {},
      clear() {},
      close() {},
    };

    const app = {
      spec: makeSpec(),
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 } }),
    } as unknown as App;

    const ctrl = attachRimLightning(app, {
      doc: doc as unknown as Document,
      win,
      renderSender: sender,
    });
    expect(ctrl.visible).toBe(true);
    const styleEl = doc.getElementById('aw-rim-lightning-styles');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('.aw-tl-hud[hidden]');
    expect(styleEl?.textContent).toContain('html.aw-clean .aw-tl-hud');
    expect(styleEl?.textContent).not.toContain('html.aw-clean .aw-ui');

    expect(
      shouldIgnoreRimLightningKeyEvent(
        {
          code: 'KeyE',
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);

    for (const fn of winListeners.get('keydown') ?? []) {
      fn({
        code: 'KeyE',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
        keyCode: 69,
        defaultPrevented: false,
        repeat: false,
        preventDefault() {},
      });
    }
    expect(ctrl.visible).toBe(false);

    const host = doc.body.children.find((c) => c.className.includes('aw-tl-hud'));
    const btn = host?.children[1];
    if (!host || !btn) {
      throw new Error('expected rim-lightning HUD host and button');
    }
    expect(host.className.split(/\s+/)).not.toContain('aw-ui');
    expect(host.dataset.panel).toBe('terminator-lightning');

    let spaceStopped = false;
    host.dispatch('keydown', {
      code: 'Space',
      target: btn,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        spaceStopped = true;
      },
    });
    expect(spaceStopped).toBe(true);

    let escStopped = false;
    host.dispatch('keydown', {
      code: 'Escape',
      target: btn,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        escStopped = true;
      },
    });
    expect(escStopped).toBe(false);

    doc.cleanSelector = true;
    expect(
      shouldIgnoreRimLightningKeyEvent(
        {
          code: 'KeyE',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.cleanSelector = false;
    doc.modalSelector = true;
    expect(
      shouldIgnoreRimLightningKeyEvent(
        {
          code: 'KeyE',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.modalSelector = false;
    doc.ariaModalSelector = true;
    expect(
      shouldIgnoreRimLightningKeyEvent(
        {
          code: 'KeyE',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.ariaModalSelector = false;
    expect(
      shouldIgnoreRimLightningKeyEvent(
        {
          code: 'KeyE',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          composedPath() {
            throw new Error('synthetic throwing composedPath');
          },
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(false);

    ctrl.stop();
    expect(host.removed).toBe(true);
    expect(doc.getElementById('aw-rim-lightning-styles')?.removed).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
  });
});
