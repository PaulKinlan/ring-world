// Unit tests for `?flags=topopolis-sim` and Topopolis Systems Lab UI / boot controller.
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { createTopopolisBiosphereState, stepTopopolisBiosphere } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import topopolisSimFlag, { TOPOPOLIS_SIM_FLAG } from '../flags/topopolis-sim.ts';
import { shouldIgnoreFlightTrialHotkey } from '../flight-trials/boot.ts';
import { attachTopopolisLab, TOPOPOLIS_LAB_OPEN_EVENT } from './boot.ts';
import {
  renderDoubleShellSchematic,
  renderQuadRiverMap,
  renderTrophicSparklines,
  type TopopolisHistorySample,
} from './renderers.ts';
import { TOPOPOLIS_LAB_CSS } from './view.ts';

class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  hidden = false;
  type = '';
  min = '';
  max = '';
  step = '';
  value = '';
  title = '';
  width = 400;
  height = 150;
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly options: FakeElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  appendChild(node: FakeElement): FakeElement {
    node.parentNode = this;
    this.children.push(node);
    if (this.tagName === 'select' && node.tagName === 'option') {
      this.options.push(node);
      if (this.options.length === 1) this.value = node.value;
    }
    return node;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    if (this.parentNode.tagName === 'select') {
      const oIdx = this.parentNode.options.indexOf(this);
      if (oIdx >= 0) this.parentNode.options.splice(oIdx, 1);
    }
    this.parentNode = null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(ev: { type: string } & Record<string, unknown>): boolean {
    const list = this.listeners.get(ev.type) ?? [];
    for (const fn of [...list]) fn(ev);
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click', preventDefault() {} });
  }

  querySelector(selector: string): FakeElement | null {
    const attrMatch = /\[([^=\]]+)\]/.exec(selector);
    const attr = attrMatch?.[1];
    const walk = (root: FakeElement): FakeElement | null => {
      for (const child of root.children) {
        if (attr && child.attrs.has(attr)) return child;
        if (!attr && child.tagName === selector) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }

  getContext(): CanvasRenderingContext2D {
    return makeFakeCanvasCtx();
  }
}

function makeFakeCanvasCtx(): CanvasRenderingContext2D {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
}

function makeFakeDocument() {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  const listeners = new Map<string, Array<(ev: unknown) => void>>();

  const doc = {
    head,
    body,
    documentElement,
    createElement(tag: string) {
      return new FakeElement(tag);
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev: { type: string } & Record<string, unknown>) {
      const list = listeners.get(ev.type) ?? [];
      for (const fn of [...list]) fn(ev);
      return true;
    },
    querySelector: (sel: string) => head.querySelector(sel) ?? body.querySelector(sel),
  };

  return doc as unknown as Document & {
    head: FakeElement;
    body: FakeElement;
    documentElement: FakeElement;
  };
}

function findAllByTag(root: FakeElement, tag: string, out: FakeElement[] = []): FakeElement[] {
  for (const child of root.children) {
    if (child.tagName === tag) out.push(child);
    findAllByTag(child, tag, out);
  }
  return out;
}

function makeMockApp(baseSpec: RingSpec, withUpdateRing = true) {
  let activeSpec = baseSpec;
  const updates: AppRingUpdate[] = [];
  const simSent: unknown[] = [];
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const app = {
    get spec() {
      return activeSpec;
    },
    address: { ring: 'amber-hollow', overrides: {}, flags: [TOPOPOLIS_SIM_FLAG] },
    flags: [TOPOPOLIS_SIM_FLAG],
    sim: {
      send: vi.fn((msg: unknown) => simSent.push(msg)),
    },
    onRingChange: vi.fn((fn: (next: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    }),
    ...(withUpdateRing
      ? {
          updateRing: vi.fn((next: AppRingUpdate) => {
            activeSpec = next.spec;
            updates.push(next);
            for (const fn of ringListeners) fn(next);
          }),
        }
      : {}),
  } as unknown as App;

  return { app, updates, simSent };
}

describe('topopolis-sim flag & Topopolis Systems Lab UI', () => {
  it('registers opt-in lazy FlagMetadata without configure() hook', () => {
    expect(topopolisSimFlag.name).toBe('topopolis-sim');
    expect(topopolisSimFlag.stage).toBe('opt-in');
    expect(topopolisSimFlag.hub?.milestone).toBe('m3-living-ring');
    expect(topopolisSimFlag.configure).toBeUndefined();
    expect(typeof topopolisSimFlag.apply).toBe('function');
  });

  it('enforces canonical HUD z-index ladder (15/50) and Clean View suppression rules', () => {
    expect(TOPOPOLIS_LAB_CSS).toContain('z-index: 15;');
    expect(TOPOPOLIS_LAB_CSS).toContain('z-index: 50;');
    expect(TOPOPOLIS_LAB_CSS).toContain('html.aw-clean .aw-topo-pill');
    expect(TOPOPOLIS_LAB_CSS).toContain('body.aw-clean .aw-topo-pill');
    expect(TOPOPOLIS_LAB_CSS).toContain('.aw-clean .aw-topo-pill');
    expect(TOPOPOLIS_LAB_CSS).toContain('display: none;');
    expect(TOPOPOLIS_LAB_CSS).not.toContain('!important');
  });

  it('mounts 4-tab drawer, drives canvas renderers, mutates scenarios/sliders/time jumps, switches to Topopolis, and cleans up', () => {
    const doc = makeFakeDocument();
    const openRingSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const { app, updates, simSent } = makeMockApp(openRingSpec, true);

    const handle = attachTopopolisLab(app, { document: doc, openOnStart: false });
    expect(handle.view).not.toBeNull();
    if (!handle.view) return;

    expect(doc.head.children.length).toBe(1);
    expect(handle.view.pill.className).toContain('aw-pill');
    expect(handle.view.drawer.getAttribute('data-panel')).toBe('topopolis-lab');
    expect(handle.view.isOpen()).toBe(false);

    // Neither listener should need to win a registration-order race.
    let prevented = false;
    const chord = {
      type: 'keydown',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyT',
      key: 'T',
      target: doc.body,
      preventDefault() {
        prevented = true;
      },
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreFlightTrialHotkey(chord, doc)).toBe(false);
    doc.dispatchEvent(chord);
    expect(prevented).toBe(false);
    expect(handle.view.isOpen()).toBe(false);

    const lab = { ...chord, code: 'PageUp', key: 'PageUp' };
    expect(shouldIgnoreFlightTrialHotkey(lab, doc)).toBe(true);
    doc.dispatchEvent(lab);
    expect(handle.view.pill.title).toContain('Alt+Shift+PgUp');
    expect(prevented).toBe(true);
    expect(handle.view.isOpen()).toBe(true);

    // Editable target must not toggle drawer.
    doc.dispatchEvent({
      ...lab,
      target: { tagName: 'INPUT', isContentEditable: false },
      preventDefault() {},
    } as unknown as Event);
    expect(handle.view.isOpen()).toBe(true);

    // Switch through all 4 tabs cleanly.
    const buttons = findAllByTag(handle.view.drawer as unknown as FakeElement, 'button');
    for (const label of [
      'Double-Shell & Thermal',
      'Biosphere & Drift',
      'Governor & Scenarios',
      'Rivers & Segments',
    ]) {
      const btn = buttons.find((b) => b.textContent === label);
      expect(btn).toBeDefined();
      btn?.click();
    }

    // Trigger +10 yr time jump and scenario button.
    const jump10 = buttons.find((b) => b.textContent === '+10 yr');
    jump10?.click();
    expect(handle.state.simYears).toBeGreaterThanOrEqual(9.9);

    const impellerBtn = buttons.find((b) => b.textContent === 'impeller-outage');
    impellerBtn?.click();
    expect(handle.state.controls.activeScenario).toBe('impeller-outage');

    // Adjust slider.
    const sliders = findAllByTag(handle.view.drawer as unknown as FakeElement, 'input');
    expect(sliders.length).toBe(4);
    if (sliders[0]) {
      sliders[0].value = '1.35';
      sliders[0].dispatchEvent({ type: 'input' });
      expect(handle.state.controls.impellerPowerScale).toBe(1.35);
    }

    // 1-click Switch to Topopolis calls app.updateRing with topopolis-v1 spec.
    const switchBtn = buttons.find((b) => b.textContent === 'Switch to Topopolis');
    expect(switchBtn?.hidden).toBe(false);
    switchBtn?.click();
    expect(updates.length).toBe(1);
    expect(updates[0]?.spec.generator).toBe('topopolis-v1');
    expect(updates[0]?.spec.ends).toBe('caps');
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    expect(switchBtn?.hidden).toBe(true);

    // Custom open event works cleanly.
    handle.view.setOpen(false);
    doc.dispatchEvent({ type: TOPOPOLIS_LAB_OPEN_EVENT, preventDefault() {} } as unknown as Event);
    expect(handle.view.isOpen()).toBe(true);

    // Direct canvas renderer smoke.
    const ctx = makeFakeCanvasCtx();
    const s = createTopopolisBiosphereState(7, 8);
    stepTopopolisBiosphere(s, 6);
    const seg0 = s.segments[0];
    if (!seg0) throw new Error('expected segment 0');
    const hist: TopopolisHistorySample[] = [
      {
        simYears: 0,
        meanDO: 0.8,
        meanTempC: 18,
        toolUseAptitude: 0.25,
        preSteamTechIndex: 0.34,
        clades: seg0.clades,
      },
      {
        simYears: 1,
        meanDO: 0.82,
        meanTempC: 18.2,
        toolUseAptitude: 0.26,
        preSteamTechIndex: 0.35,
        clades: seg0.clades,
      },
    ];
    renderQuadRiverMap(ctx, 400, 150, s, 0);
    renderDoubleShellSchematic(ctx, 400, 150, s, 0);
    renderTrophicSparklines(ctx, 400, 150, hist);
    expect(ctx.fillRect).toHaveBeenCalled();

    // Clean teardown removes style & DOM nodes.
    handle();
    expect(doc.head.children.length).toBe(0);
    expect(doc.body.children.length).toBe(0);

    // Fallback switch via world-lab event when updateRing is absent.
    const fbDoc = makeFakeDocument();
    const fbApp = makeMockApp(openRingSpec, false).app;
    const fbEvents: unknown[] = [];
    fbDoc.addEventListener('arcward:world-lab-apply', (ev) => {
      fbEvents.push((ev as CustomEvent<unknown>).detail);
    });
    const fbHandle = attachTopopolisLab(fbApp, { document: fbDoc });
    const fbBtns = findAllByTag(fbHandle.view?.drawer as unknown as FakeElement, 'button');
    fbBtns.find((b) => b.textContent === 'Switch to Topopolis')?.click();
    expect(fbEvents.length).toBe(1);
    fbHandle();
  });
});
