// Real Chromium layout & zero-overlap verification for `?flags=ringworld-flight` (#3050).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import { attachRingworldFlight } from './boot.ts';
import { RINGWORLD_FLIGHT_FLAG } from './compose.ts';
import { RINGWORLD_FLIGHT_ENVELOPE_EVENT } from './envelope.ts';
import {
  RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS,
  RINGWORLD_FLIGHT_STYLE_ID,
} from './tools-dock.ts';

interface BoxEntry {
  readonly name: string;
  readonly el: HTMLElement;
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function assertZeroPairwiseOverlaps(boxes: readonly BoxEntry[]): void {
  const visible = boxes
    .map((entry) => ({ name: entry.name, rect: entry.el.getBoundingClientRect() }))
    .filter((entry) => entry.rect.width > 0 && entry.rect.height > 0);

  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      const a = visible[i];
      const b = visible[j];
      if (!a || !b) continue;
      expect(
        rectsOverlap(a.rect, b.rect),
        `HUD overlap detected between ${a.name} (${Math.round(a.rect.left)},${Math.round(a.rect.top)}..${Math.round(a.rect.right)},${Math.round(a.rect.bottom)}) and ${b.name} (${Math.round(b.rect.left)},${Math.round(b.rect.top)}..${Math.round(b.rect.right)},${Math.round(b.rect.bottom)})`,
      ).toBe(false);
    }
  }
}

function makeFakeApp(): App {
  const { spec } = ringSpecFromName('amber-reach', { ringClass: 'tuned' });
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [RINGWORLD_FLIGHT_FLAG] },
    flags: [RINGWORLD_FLIGHT_FLAG],
  } as unknown as App;
}

describe('?flags=ringworld-flight HUD layout & zero-overlap verification (#3050)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) fn();
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    document.body.replaceChildren();
    document.getElementById('aw-rf-test-fixture-style')?.remove();
    document.getElementById(RINGWORLD_FLIGHT_STYLE_ID)?.remove();
  });

  it('keeps 0 pairwise HUD overlaps across bare corners, Autopilot, Soaring HUD, captions, and toast', async () => {
    await page.viewport(1440, 900);
    // Mirror exact bare `/` + flight-autopilot + soaring-hud fixed coordinates.
    const fixtureStyle = document.createElement('style');
    fixtureStyle.id = 'aw-rf-test-fixture-style';
    fixtureStyle.textContent = `
      .aw-ui { position: fixed; inset: 0; pointer-events: none; }
      .aw-top-left { position: fixed; top: 12px; left: 12px; width: 228px; height: 270px; }
      .aw-p-compass { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); width: 320px; height: 42px; }
      .aw-top-right { position: fixed; top: 12px; right: 12px; width: 224px; height: 340px; }
      .aw-bottom-left { position: fixed; bottom: 12px; left: 12px; width: 170px; height: 40px; }
      .aw-bottom-right { position: fixed; bottom: 12px; right: 12px; width: 170px; height: 84px; }
      .aw-fa-host { position: fixed; left: 14px; top: 374px; width: 156px; height: 38px; }
      .aw-sh-root { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); width: 240px; height: 34px; }
      .aw-p-audio-captions { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); width: 320px; display: flex; flex-direction: column; align-items: center; gap: 6px; }
      .aw-p-audio-captions:empty { display: none; }
      .aw-cap-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; width: 100%; }
      .aw-cap-pill { height: 34px; }
      .aw-cap-toggle { height: 36px; width: 120px; }
      .aw-toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); width: 240px; height: 34px; display: none; }
      .aw-toast.aw-show { display: block; }
      .aw-ui:has(.aw-p-audio-captions:not([hidden]):not(:empty)) .aw-toast { bottom: 64px; }
      .aw-ui:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])) .aw-toast { bottom: 116px; }
      .aw-ui:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])) .aw-toast { bottom: 152px; }
    `;
    document.head.appendChild(fixtureStyle);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';

    const topLeft = document.createElement('div');
    topLeft.className = 'aw-top-left';
    const compass = document.createElement('div');
    compass.className = 'aw-p-compass';
    const topRight = document.createElement('div');
    topRight.className = 'aw-top-right';
    const bottomLeft = document.createElement('div');
    bottomLeft.className = 'aw-bottom-left';
    const bottomRight = document.createElement('div');
    bottomRight.className = 'aw-bottom-right';
    const captions = document.createElement('div');
    captions.className = 'aw-p-audio-captions';
    const capList = document.createElement('ul');
    capList.className = 'aw-cap-list';
    const capToggle = document.createElement('button');
    capToggle.type = 'button';
    capToggle.className = 'aw-cap-toggle';
    capToggle.textContent = 'Captions';
    const toast = document.createElement('div');
    toast.className = 'aw-toast';
    toast.textContent = 'Boost ready';

    uiRoot.append(topLeft, compass, topRight, bottomLeft, bottomRight, captions, toast);

    const autopilot = document.createElement('div');
    autopilot.className = 'aw-fa-host';
    const soaring = document.createElement('div');
    soaring.className = 'aw-sh-root';

    document.body.append(uiRoot, autopilot, soaring);

    const ctrl = attachRingworldFlight(makeFakeApp(), {
      search: '?ring=amber-reach&flags=ringworld-flight',
      pathname: '/',
      registeredFlags: [],
      yieldFrame: async () => {},
    });
    cleanups.push(() => ctrl.stop());
    await ctrl.applied;

    expect(ctrl.hud).toBeDefined();
    expect(document.getElementById(RINGWORLD_FLIGHT_STYLE_ID)).not.toBeNull();

    if (!ctrl.hud) throw new Error('expected ringworld-flight HUD to mount');
    const dock = ctrl.hud.dock;
    const baseBoxes: BoxEntry[] = [
      { name: 'RING (top-left)', el: topLeft },
      { name: 'COMPASS (top-center)', el: compass },
      { name: 'PERFORMANCE+Craft (top-right)', el: topRight },
      { name: 'Controls (bottom-left)', el: bottomLeft },
      { name: 'Walk/Fly+PRIVACY (bottom-right)', el: bottomRight },
      { name: 'Autopilot (.aw-fa-host)', el: autopilot },
      { name: 'Flight Tools (.aw-rf-dock)', el: dock },
      { name: 'Soaring HUD (.aw-sh-root)', el: soaring },
      { name: 'Audio Captions', el: captions },
      { name: 'Toast', el: toast },
    ];

    const cap1 = document.createElement('li');
    cap1.className = 'aw-cap-pill';
    cap1.textContent = '[Wind] High ridge thermal';
    const cap2 = document.createElement('li');
    cap2.className = 'aw-cap-pill';
    cap2.textContent = '[Craft] Mach 1.1 cone';

    // 1. Calm boot (no captions, no toast): 0 overlaps & Flight Tools sits cleanly below Autopilot.
    assertZeroPairwiseOverlaps(baseBoxes);
    const faRect = autopilot.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    expect(dockRect.top).toBeGreaterThanOrEqual(faRect.bottom + 4);

    // 2. Active toast only: Soaring HUD shifts cleanly above toast (68 px).
    toast.classList.add('aw-show');
    assertZeroPairwiseOverlaps(baseBoxes);
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toast.getBoundingClientRect().top - 4,
    );
    toast.classList.remove('aw-show');

    // 3. Bare captions toggle (0 live pills) + with toast (64 px / 112 px).
    captions.append(capList, capToggle);
    assertZeroPairwiseOverlaps(baseBoxes);
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      captions.getBoundingClientRect().top - 4,
    );
    toast.classList.add('aw-show');
    assertZeroPairwiseOverlaps(baseBoxes);
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toast.getBoundingClientRect().top - 4,
    );
    toast.classList.remove('aw-show');

    // 4. 1 live caption pill + toggle + with toast (116 px / 162 px).
    capList.append(cap1);
    assertZeroPairwiseOverlaps(baseBoxes);
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      captions.getBoundingClientRect().top - 4,
    );
    toast.classList.add('aw-show');
    assertZeroPairwiseOverlaps(baseBoxes);
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toast.getBoundingClientRect().top - 4,
    );
    toast.classList.remove('aw-show');

    // 5. 2 live caption pills + toggle + with toast (152 px / 198 px).
    capList.append(cap2);
    assertZeroPairwiseOverlaps(baseBoxes);
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      captions.getBoundingClientRect().top - 4,
    );
    toast.classList.add('aw-show');
    assertZeroPairwiseOverlaps(baseBoxes);
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toast.getBoundingClientRect().top - 4,
    );
    expect(soaring.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      captions.getBoundingClientRect().top - 4,
    );
  });

  it('opens Flight Tools dialog with all 13 optional overlays, closes on Escape, respects Clean View, and cleans up', async () => {
    const ctrl = attachRingworldFlight(makeFakeApp(), {
      search: '?ring=amber-reach&flags=ringworld-flight,flight-deck',
      pathname: '/',
      registeredFlags: [],
      yieldFrame: async () => {},
    });
    cleanups.push(() => ctrl.stop());
    await ctrl.applied;

    const hud = ctrl.hud;
    if (!hud) throw new Error('expected ringworld-flight HUD to mount');
    expect(hud.isOpen()).toBe(false);
    expect(hud.toggleButton.textContent).toContain('+1');

    hud.toggleButton.click();
    expect(hud.isOpen()).toBe(true);
    expect(hud.toggleButton.getAttribute('aria-expanded')).toBe('true');

    const links = Array.from(hud.dialog.querySelectorAll<HTMLAnchorElement>('.aw-rf-tool-toggle'));
    expect(links).toHaveLength(RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS.length);

    const flightDeckLink = links.find((a) => a.dataset.flag === 'flight-deck');
    expect(flightDeckLink?.dataset.active).toBe('true');
    expect(flightDeckLink?.getAttribute('href')).toBe('/?ring=amber-reach&flags=ringworld-flight');

    const rimScannerLink = links.find((a) => a.dataset.flag === 'rim-scanner');
    expect(rimScannerLink?.dataset.active).toBe('false');
    expect(rimScannerLink?.getAttribute('href')).toBe(
      '/?ring=amber-reach&flags=ringworld-flight,flight-deck,rim-scanner',
    );

    // Capture-phase Escape closes the dialog.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(hud.isOpen()).toBe(false);
    expect(hud.toggleButton.getAttribute('aria-expanded')).toBe('false');

    // Clean View hides the collapsed Flight Tools pill via both html.aw-clean & body.aw-clean.
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(hud.dock).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');
    expect(getComputedStyle(hud.dock).display).not.toBe('none');

    document.body.classList.add('aw-clean');
    expect(getComputedStyle(hud.dock).display).toBe('none');
    document.body.classList.remove('aw-clean');
    expect(getComputedStyle(hud.dock).display).not.toBe('none');

    // Idempotent teardown removes dock, dialog, and ref-counted stylesheet.
    ctrl.stop();
    ctrl.stop();
    expect(document.querySelector('.aw-rf-dock')).toBeNull();
    expect(document.querySelector('.aw-rf-dialog')).toBeNull();
    expect(document.getElementById(RINGWORLD_FLIGHT_STYLE_ID)).toBeNull();
  });

  it('bridges passive WeakSet-deduplicated arcward:craft-flight-envelope telemetry, resets on ring change, and guards IME/modal Escape without adding floating pills', async () => {
    const { spec: openSpec } = ringSpecFromName('amber-reach', { ringClass: 'tuned' });
    const oneillSpec: RingSpec = {
      ...openSpec,
      name: 'island-three-banded',
      ringClass: 'oneill',
      radiusM: 3_259,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    let currentSpec: RingSpec = openSpec;
    const ringListeners = new Set<(u: AppRingUpdate) => void>();
    const app = {
      get spec() {
        return currentSpec;
      },
      address: { ring: 'amber-reach', overrides: {}, flags: [RINGWORLD_FLIGHT_FLAG] },
      flags: [RINGWORLD_FLIGHT_FLAG],
      onRingChange: (fn: (u: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachRingworldFlight(app, {
      search: '?ring=amber-reach&flags=ringworld-flight',
      pathname: '/',
      registeredFlags: [],
      yieldFrame: async () => {},
    });
    cleanups.push(() => ctrl.stop());
    await ctrl.applied;

    const hud = ctrl.hud;
    if (!hud) throw new Error('expected ringworld-flight HUD to mount');
    hud.open();

    const badge = hud.dialog.querySelector<HTMLElement>('[data-rf-envelope-badge="true"]');
    const meta = hud.dialog.querySelector<HTMLElement>('[data-rf-envelope-meta="true"]');
    const advisory = hud.dialog.querySelector<HTMLElement>('[data-rf-envelope-advisory="true"]');
    expect(badge?.dataset.state).toBe('idle');

    // Bubbling document -> window event updates card once cleanly (Orbital Handoff)
    document.dispatchEvent(
      new CustomEvent(RINGWORLD_FLIGHT_ENVELOPE_EVENT, {
        bubbles: true,
        detail: {
          regime: 'orbital-handoff',
          altitudeM: 50_100,
          aeroAuthority: 0,
          rcsAuthority: 1,
          localGravityG: 0.96,
          orbitalHandoffReady: true,
          isOneillCylinder: false,
          ceilingExceeded: false,
          overOptionBWindow: false,
          landingSafe: true,
          landingWarning: null,
        },
      }),
    );
    expect(hud.envelope?.regime).toBe('orbital-handoff');
    expect(badge?.dataset.state).toBe('handoff');
    expect(badge?.textContent).toBe('Orbital Handoff');
    expect(meta?.textContent).toContain('RCS 100%');

    // Ring change switches to O'Neill Option B cylinder and clears stale envelope telemetry
    currentSpec = oneillSpec;
    for (const fn of ringListeners) {
      fn({
        spec: oneillSpec,
        address: { ring: oneillSpec.name, overrides: {}, flags: [RINGWORLD_FLIGHT_FLAG] },
      } as unknown as AppRingUpdate);
    }
    expect(hud.envelope).toBeNull();
    expect(badge?.dataset.state).toBe('idle');
    expect(meta?.textContent).toContain('Option B · 3L+3W');
    expect(advisory?.textContent).toContain('Land Strips');

    // Option B glass bay warning highlights inside drawer with zero extra floating pills
    document.dispatchEvent(
      new CustomEvent(RINGWORLD_FLIGHT_ENVELOPE_EVENT, {
        bubbles: true,
        detail: {
          regime: 'surface-aero',
          altitudeM: 180,
          aeroAuthority: 1,
          rcsAuthority: 0,
          localGravityG: 0.94,
          orbitalHandoffReady: false,
          isOneillCylinder: true,
          ceilingExceeded: false,
          overOptionBWindow: true,
          landingSafe: false,
          landingWarning: "Over O'Neill Option B glass bay — shift 410 m spinward to Land Strip.",
        },
      }),
    );
    expect(badge?.dataset.state).toBe('warn');
    expect(advisory?.dataset.warn).toBe('true');
    expect(advisory?.textContent).toContain('glass bay');
    expect(document.querySelectorAll('.aw-rf-dock')).toHaveLength(1);

    // Another open modal dialog on top prevents Flight Tools from stealing Escape
    const otherDialog = document.createElement('dialog');
    otherDialog.setAttribute('open', '');
    document.body.appendChild(otherDialog);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
      expect(hud.isOpen()).toBe(true);
    } finally {
      otherDialog.remove();
    }

    // IME composing Escape is ignored
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, cancelable: true }),
    );
    expect(hud.isOpen()).toBe(true);

    // Clean View (`body.aw-clean`) hides BOTH dock pill and open Flight Tools dialog cleanly.
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(hud.dock).display).toBe('none');
    expect(getComputedStyle(hud.dialog).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // Rapid close -> reopen survives queued async <dialog> 'close' event keeping aria-expanded="true".
    hud.close();
    hud.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hud.isOpen()).toBe(true);
    expect(hud.toggleButton.getAttribute('aria-expanded')).toBe('true');

    // Clean stop detaches ring & envelope listeners cleanly
    ctrl.stop();
    expect(ringListeners.size).toBe(0);
  });
});
