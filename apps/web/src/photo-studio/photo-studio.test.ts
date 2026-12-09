// Deterministic Node unit tests for `?flags=photo-studio` (Photo Studio v2, #3698).
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import photoStudioFlag, { PHOTO_STUDIO_FLAG } from '../flags/photo-studio.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachPhotoStudio } from './boot.ts';
import {
  buildPostcardStamp,
  computeLetterboxCrop,
  describeHabitatPreset,
  formatAltitudeLabel,
  formatGeneratorLabel,
  formatLocalSolarTime,
  formatOneillGravityLabel,
  GOLDEN_SPIRAL_DIVIDERS,
  GOLDEN_SPIRAL_PATH_D,
  HORIZON_CROSSHAIR_LINES,
  HORIZON_CROSSHAIR_RING_R,
  isSharedWorldPath,
  PHOTO_STUDIO_ASPECTS,
  PHOTO_STUDIO_GUIDES,
  PHOTO_STUDIO_LIGHTING_PRESETS,
  RULE_OF_THIRDS_LINES,
  shouldIgnorePhotoStudioHotkey,
} from './model.ts';

function makeFakeApp(
  opts: { ends?: 'rim' | 'caps'; bands?: number; h?: number; generator?: string } = {},
) {
  const { spec: baseSpec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  const spec = {
    ...baseSpec,
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
    ...(opts.generator ? { generator: opts.generator } : {}),
  };
  const sent: unknown[] = [];
  const app = {
    spec,
    address: { ring: 'amber-hollow', overrides: {}, flags: [PHOTO_STUDIO_FLAG] },
    flags: [PHOTO_STUDIO_FLAG],
    sim: {
      send(msg: unknown) {
        sent.push(msg);
      },
    },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 120, u: 0, h: opts.h ?? 42 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 0, h: opts.h ?? 42 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
  } as unknown as App;
  return { app, sent };
}

function makeStubDom(pathname = '/r/amber-hollow') {
  const winListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  const createdNodes: Array<{
    tag: string;
    id: string;
    className: string;
    textContent: string;
    hidden: boolean;
    disabled: boolean;
    style: Record<string, string>;
    dataset: Record<string, string>;
    attrs: Record<string, string>;
  }> = [];
  let triggerFocused = false;
  let hasOpenDialog = false;
  let removedCount = 0;

  const makeEl = (tag: string) => {
    const node = {
      tag,
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      title: '',
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
        if (k === 'hidden') this.hidden = true;
      },
      removeAttribute(k: string) {
        delete this.attrs[k];
        if (k === 'hidden') this.hidden = false;
      },
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      focus() {
        if (this.className === 'aw-ps-trigger') triggerFocused = true;
      },
      addEventListener() {},
      removeEventListener() {},
      remove() {
        removedCount += 1;
      },
    };
    createdNodes.push(node);
    return node;
  };

  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: { classList: { contains: () => false } },
    activeElement: null as unknown,
    querySelector: (sel: string) => {
      if (hasOpenDialog && sel.includes('dialog[open]')) return { tagName: 'DIALOG' };
      return null;
    },
    getElementById: (id: string) => createdNodes.find((n) => n.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    dispatchEvent: () => true,
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    location: { pathname, search: '?flags=photo-studio', hash: '' },
    addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      let map = winListeners.get(type);
      if (!map) {
        map = new Map();
        winListeners.set(type, map);
      }
      map.set(fn, Boolean(capture));
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      const map = winListeners.get(type);
      if (map && map.get(fn) === Boolean(capture)) map.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      for (const fn of winListeners.get('keydown')?.keys() ?? []) fn(ev);
      return ev;
    },
  };

  return {
    doc,
    win,
    createdNodes,
    winListeners,
    setHasOpenDialog(v: boolean) {
      hasOpenDialog = v;
    },
    get triggerFocused() {
      return triggerFocused;
    },
    get removedCount() {
      return removedCount;
    },
  };
}

describe('photo-studio v2 (?flags=photo-studio, #3698)', () => {
  it('stays strictly opt-in off bare `/` defaults and registers cleanly in allFlags()', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(PHOTO_STUDIO_FLAG);
    expect(photoStudioFlag.name).toBe(PHOTO_STUDIO_FLAG);
    expect(allFlags().some((f) => f.name === PHOTO_STUDIO_FLAG)).toBe(true);
    expect(PHOTO_STUDIO_GUIDES.map((g) => g.id)).toEqual([
      'off',
      'thirds',
      'golden-spiral',
      'horizon-crosshair',
    ]);
    expect(PHOTO_STUDIO_ASPECTS.map((a) => a.id)).toEqual(['full', '16:9', '21:9', '1:1']);
    expect(PHOTO_STUDIO_LIGHTING_PRESETS.map((l) => l.id)).toEqual([
      'golden-dawn',
      'high-noon',
      'amber-dusk',
      'twilight',
      'archlight-night',
    ]);
    expect(RULE_OF_THIRDS_LINES.length).toBe(4);
    expect(GOLDEN_SPIRAL_DIVIDERS.length).toBe(5);
    expect(GOLDEN_SPIRAL_PATH_D).toContain('A 1000 1000');
    expect(HORIZON_CROSSHAIR_LINES.length).toBe(8);
    expect(HORIZON_CROSSHAIR_RING_R).toBeGreaterThan(0);
  });

  it('computes exact letterbox & pillarbox crop frames across Full, 16:9, 21:9 Cinema & 1:1 Square', () => {
    expect(computeLetterboxCrop(1280, 720, 'full')).toMatchObject({
      sx: 0,
      sy: 0,
      sw: 1280,
      sh: 720,
      barTopPx: 0,
      barBottomPx: 0,
      barLeftPx: 0,
      barRightPx: 0,
    });

    // 21:9 inside 1280x720 -> letterboxed top/bottom
    const cinema = computeLetterboxCrop(1280, 720, '21:9');
    expect(cinema.sw).toBe(1280);
    expect(cinema.sh).toBe(Math.round(1280 / (21 / 9)));
    expect(cinema.barTopPx + cinema.barBottomPx + cinema.sh).toBe(720);
    expect(cinema.barLeftPx).toBe(0);

    // 1:1 inside 1280x720 -> pillarboxed left/right
    const square = computeLetterboxCrop(1280, 720, '1:1');
    expect(square.sw).toBe(720);
    expect(square.sh).toBe(720);
    expect(square.barLeftPx + square.barRightPx + square.sw).toBe(1280);
    expect(square.barTopPx).toBe(0);

    // 16:9 inside portrait 600x900 -> letterboxed top/bottom
    const portrait = computeLetterboxCrop(600, 900, '16:9');
    expect(portrait.sw).toBe(600);
    expect(portrait.sh).toBe(Math.round(600 / (16 / 9)));
    expect(portrait.barTopPx + portrait.barBottomPx + portrait.sh).toBe(900);
  });

  it('detects shared /w/ paths and formats Clean Postcard Stamp metadata with generator, O’Neill g(h) & local solar time', () => {
    expect(isSharedWorldPath('/r/amber-hollow')).toBe(false);
    expect(isSharedWorldPath('/w')).toBe(true);
    expect(isSharedWorldPath('/w/amber-hollow')).toBe(true);
    expect(formatAltitudeLabel(42.4)).toBe('42 m AGL');
    expect(formatAltitudeLabel(1650)).toBe('1.65 km AGL');
    expect(formatGeneratorLabel('alpine-fjord-v1')).toBe('Alpine Fjord');
    expect(formatGeneratorLabel('terraced-garden-v1')).toBe('Terraced Garden');
    expect(formatLocalSolarTime(0.5)).toBe('12:00 LT');
    expect(formatLocalSolarTime(0.75)).toBe('18:00 LT');

    const { app: ringApp } = makeFakeApp({ ends: 'rim', h: 85, generator: 'alpine-fjord-v1' });
    const ringStamp = buildPostcardStamp(ringApp, '21:9', 0.25);
    expect(ringStamp).toMatchObject({
      worldName: 'Amber Hollow',
      habitatPreset: 'Open Ringworld',
      generatorLabel: 'Alpine Fjord',
      altitudeLabel: '85 m AGL',
      gravityLabel: null,
      localTimeLabel: '06:00 LT',
      captionLine: 'Open Ringworld · Alpine Fjord · 85 m AGL · 06:00 LT',
      filename: 'arcward-amber-hollow-21x9.png',
    });

    const { app: bandedApp } = makeFakeApp({
      ends: 'caps',
      bands: 6,
      h: 1200,
      generator: 'terraced-garden-v1',
    });
    expect(describeHabitatPreset(bandedApp.spec)).toBe("O'Neill Cylinder · 3+3 Windows");
    const bandedStamp = buildPostcardStamp(bandedApp, '1:1', 0.785);
    expect(bandedStamp.altitudeLabel).toBe('1.20 km AGL');
    expect(bandedStamp.generatorLabel).toBe('Terraced Garden');
    expect(bandedStamp.gravityLabel).toBe(formatOneillGravityLabel(bandedApp.spec, 1200));
    expect(bandedStamp.gravityLabel).toMatch(/^\d+\.\d{2} g$/);
    expect(bandedStamp.localTimeLabel).toBe('18:50 LT');
    expect(bandedStamp.captionLine).toContain('Terraced Garden');
    expect(bandedStamp.captionLine).toContain('1.20 km AGL');
    expect(bandedStamp.captionLine).toContain('18:50 LT');

    const { app: contApp } = makeFakeApp({ ends: 'caps', bands: 1 });
    expect(describeHabitatPreset(contApp.spec)).toBe("O'Neill Cylinder · Continuous");
  });

  it('enforces collision-free Alt+Shift+9 hotkey guards, solo /r/ lighting vs /w/ lock, capture-phase Escape & #5106 CSS hygiene', () => {
    const { app, sent } = makeFakeApp();
    const dom = makeStubDom('/r/amber-hollow');
    const ctrl = attachPhotoStudio(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
    });

    expect(ctrl.state.open).toBe(false);
    expect(ctrl.state.sharedWorld).toBe(false);
    expect(ctrl.state.stampEnabled).toBe(false);

    // Horizon Crosshair guide toggles explicit hidden + display="none" SVG hygiene cleanly.
    ctrl.setOpen(true);
    ctrl.setGuide('horizon-crosshair');
    const crosshairSvg = dom.createdNodes.find(
      (n) => n.tag === 'svg' && n.attrs['data-guide-svg'] === 'horizon-crosshair',
    );
    const thirdsSvg = dom.createdNodes.find(
      (n) => n.tag === 'svg' && n.attrs['data-guide-svg'] === 'thirds',
    );
    expect(crosshairSvg?.hidden).toBe(false);
    expect(crosshairSvg?.attrs.display).toBeUndefined();
    expect(thirdsSvg?.hidden).toBe(true);
    expect(thirdsSvg?.attrs.display).toBe('none');
    ctrl.setOpen(false);

    // Keydown listener is registered in capture phase.
    const keydownMap = dom.winListeners.get('keydown');
    expect(Array.from(keydownMap?.values() ?? [])).toEqual([true]);

    // Alt+Shift+9 toggles open cleanly; bare Digit9 and Shift+9 are ignored.
    dom.win.dispatchKey({ code: 'Digit9' });
    expect(ctrl.state.open).toBe(false);
    dom.win.dispatchKey({ code: 'Digit9', shiftKey: true });
    expect(ctrl.state.open).toBe(false);
    dom.win.dispatchKey({ code: 'Digit9', altKey: true, shiftKey: true });
    expect(ctrl.state.open).toBe(true);

    // Escape does NOT close studio while a modal <dialog open> sits above it.
    dom.setHasOpenDialog(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.state.open).toBe(true);

    // Once modal closes, capture-phase Escape closes studio & restores trigger focus.
    dom.setHasOpenDialog(false);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.state.open).toBe(false);
    expect(dom.triggerFocused).toBe(true);

    // Solo /r/ lighting sends setTime to sim cleanly (incl. new Twilight preset).
    expect(ctrl.setLighting('golden-dawn')).toBe(true);
    expect(ctrl.state.lighting).toBe('golden-dawn');
    expect(ctrl.setLighting('twilight')).toBe(true);
    expect(ctrl.state.lighting).toBe('twilight');
    expect(sent.length).toBe(2);
    expect((sent[1] as { type: string }).type).toBe('setTime');

    // Hotkey guard edge cases.
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 57,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'Digit9',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;
    expect(shouldIgnorePhotoStudioHotkey(mkKey(), dom.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnorePhotoStudioHotkey(mkKey({ keyCode: 229 }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnorePhotoStudioHotkey(
        mkKey({ composedPath: () => [{ tagName: 'TEXTAREA' }] }),
        dom.doc as unknown as Document,
      ),
    ).toBe(true);

    // `#5106` CSS hygiene check.
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleNode?.textContent).toContain('pointer-events: none');

    ctrl.stop();
    ctrl.stop();
    expect(dom.winListeners.get('keydown')?.size).toBe(0);
    expect(dom.removedCount).toBeGreaterThanOrEqual(2);

    // Shared /w/ world locks solo lighting presets cleanly (zero sim.send calls).
    const { app: sharedApp, sent: sharedSent } = makeFakeApp();
    const sharedDom = makeStubDom('/w/amber-hollow');
    const sharedCtrl = attachPhotoStudio(sharedApp, {
      doc: sharedDom.doc as unknown as Document,
      win: sharedDom.win as unknown as Window,
    });
    expect(sharedCtrl.state.sharedWorld).toBe(true);
    expect(sharedCtrl.setLighting('amber-dusk')).toBe(false);
    expect(sharedSent.length).toBe(0);
    sharedCtrl.stop();
  });
});

describe('photo-studio capture-phase Escape guards (#2654)', () => {
  it('never hijacks Escape from ARIA modals, IME, repeat, modifiers, editable focus, or Clean View', () => {
    const { app } = makeFakeApp();
    const dom = makeStubDom('/r/amber-hollow');
    let ariaModalOpen = false;
    let htmlClean = false;
    let uiClean = false;

    dom.doc.documentElement.classList.contains = ((cls: string) =>
      cls === 'aw-clean' && htmlClean) as unknown as () => boolean;
    const origQuery = dom.doc.querySelector;
    dom.doc.querySelector = (sel: string) => {
      if (ariaModalOpen && sel.includes('[aria-modal="true"]:not([hidden])')) {
        return { tagName: 'DIV' };
      }
      if (uiClean && sel.includes('.aw-ui.aw-clean')) return { tagName: 'DIV' };
      return origQuery(sel);
    };

    const ctrl = attachPhotoStudio(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
    });

    // Escape ignored while closed.
    const closedEv = dom.win.dispatchKey({ code: 'Escape' });
    expect(closedEv.defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(false);

    // Open studio.
    ctrl.setOpen(true);
    expect(ctrl.state.open).toBe(true);

    // Blocked by ARIA modal without <dialog>.
    ariaModalOpen = true;
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(true);
    ariaModalOpen = false;

    // Blocked by IME composition (isComposing and keyCode === 229), repeat, and modifiers.
    for (const blocked of [
      { code: 'Escape', isComposing: true },
      { code: 'Escape', keyCode: 229 },
      { code: 'Escape', repeat: true },
      { code: 'Escape', ctrlKey: true },
      { code: 'Escape', altKey: true },
      { code: 'Escape', shiftKey: true },
      { code: 'Escape', metaKey: true },
      { code: 'Escape', defaultPrevented: true },
    ]) {
      dom.win.dispatchKey(blocked);
      expect(ctrl.state.open).toBe(true);
    }

    // Blocked by editable target, composedPath()[0], doc.activeElement, and ARIA combobox.
    expect(
      dom.win.dispatchKey({
        code: 'Escape',
        target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget,
      }).defaultPrevented,
    ).toBe(false);
    expect(
      dom.win.dispatchKey({
        code: 'Escape',
        composedPath: () => [{ tagName: 'SELECT' } as unknown as EventTarget],
      }).defaultPrevented,
    ).toBe(false);
    dom.doc.activeElement = { tagName: 'TEXTAREA' };
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    dom.doc.activeElement = {
      tagName: 'DIV',
      getAttribute: (name: string) => (name === 'role' ? 'combobox' : null),
    };
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    dom.doc.activeElement = null;
    expect(ctrl.state.open).toBe(true);

    // Blocked by Clean View (html.aw-clean and .aw-ui.aw-clean) and never focuses hidden trigger.
    htmlClean = true;
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(true);
    expect(dom.triggerFocused).toBe(false);
    htmlClean = false;

    uiClean = true;
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(true);
    expect(dom.triggerFocused).toBe(false);
    uiClean = false;

    // Unblocked Escape closes studio cleanly and restores focus.
    const closeEv = dom.win.dispatchKey({ code: 'Escape' });
    expect(closeEv.defaultPrevented).toBe(true);
    expect(ctrl.state.open).toBe(false);
    expect(dom.triggerFocused).toBe(true);

    ctrl.stop();
  });
});
