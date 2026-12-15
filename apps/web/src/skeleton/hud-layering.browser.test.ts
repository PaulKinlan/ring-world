// Real Chromium regression test for the HUD stacking ladder (Closes #4734).
//
// Paul's live report: opening `Presence` under the top-left RING card showed the
// `Autopilot · Off` pill (a `document.body` launcher) painted on top of the open flyout,
// because `#arcward-ui` was pinned at `z-index: 10` while launcher pills used 12..40.
// This mounts the production `#arcward-ui` root + `mountUi` + real launcher modules and
// checks paint order with `document.elementsFromPoint` at 1280×720 and 1440×900.
import type { RingSpec } from '@arcward/core';
import {
  discoverPanels,
  mountUi,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsPanelDetail,
  type UiHandle,
} from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import {
  attachExpeditionJournal,
  EXPEDITION_JOURNAL_CSS,
  type ExpeditionJournalController,
} from '../expedition-journal/boot.ts';
import { EXPEDITION_JOURNAL_FLAG } from '../flags/expedition-journal.ts';
import { FLIGHT_AUTOPILOT_FLAG } from '../flags/flight-autopilot.ts';
import {
  attachFlightAutopilot,
  FLIGHT_AUTOPILOT_CSS,
  type FlightAutopilotController,
} from '../flight-autopilot/boot.ts';
import {
  ensureHudLadderStyle,
  HUD_LADDER_STYLE_ID,
  HUD_Z_DRAWER_OPEN,
  HUD_Z_LAUNCHER,
  HUD_Z_UI_ROOT,
  HUD_Z_UI_ROOT_OPEN,
} from '../hud/z-ladder.ts';
import { LIVE_PRESENCE_CSS } from '../live-presence/boot.ts';
import { RING_MINIMAP_CSS } from '../ring-minimap/boot.ts';
import { SHARED_EDITS_HUD_CSS } from '../shared-edits/boot.ts';

const CIRC_M = 65_536 * 256;
const RADIUS_M = CIRC_M / (Math.PI * 2);

const LAUNCHER_HOSTS = '.aw-fa-host, .aw-ej-host';

function makeSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'amber-reach',
    seed: 77n,
    ringClass: 'small',
    radiusM: RADIUS_M,
    widthM: 80_000,
    circumferenceM: CIRC_M,
    gravityG: 1,
    spinMps: 1_000,
    rotationS: 1_440,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 1_440, phase: 0 } },
    oceanFraction: 0.35,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 1_000,
  } as RingSpec;
}

function makeApp(spec: RingSpec): App {
  const pos = { ts0: 26, s: 44, u: 0, h: 120 };
  return {
    spec,
    address: {
      ring: spec.name,
      overrides: {},
      flags: [FLIGHT_AUTOPILOT_FLAG, EXPEDITION_JOURNAL_FLAG],
    },
    flags: [FLIGHT_AUTOPILOT_FLAG, EXPEDITION_JOURNAL_FLAG],
    sim: { send: () => undefined, on: () => () => undefined },
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
    onRingChange: () => () => undefined,
  } as unknown as App;
}

function zIndexOf(el: Element | null): number {
  return el ? Number(getComputedStyle(el).zIndex) : Number.NaN;
}

function visibleRect(el: Element): DOMRect | null {
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 ? r : null;
}

function dispatchPresence(detail: SkyArchBeaconsPanelDetail): void {
  document.dispatchEvent(new CustomEvent(SKY_ARCH_BEACONS_EVENT, { detail }));
}

let ui: UiHandle | undefined;
let root: HTMLDivElement | undefined;
let releaseLadder: (() => void) | undefined;
let autopilot: FlightAutopilotController | undefined;
let journal: ExpeditionJournalController | undefined;
const extraStyles: HTMLStyleElement[] = [];

afterEach(() => {
  autopilot?.stop();
  autopilot = undefined;
  journal?.stop();
  journal = undefined;
  ui?.destroy();
  ui = undefined;
  root?.remove();
  root = undefined;
  releaseLadder?.();
  releaseLadder = undefined;
  for (const s of extraStyles.splice(0)) s.remove();
  document.body.replaceChildren();
});

function mountProductionUiRoot(spec: RingSpec): HTMLDivElement {
  // Mirrors `flags/ui-onboarding-and-privacy.ts`: no inline z-index, ladder stylesheet instead.
  const el = document.createElement('div');
  el.id = 'arcward-ui';
  el.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  releaseLadder = ensureHudLadderStyle(document);
  document.body.append(el);
  ui = mountUi(
    el,
    {
      presets: [{ id: 'small', name: 'Small' }],
      dev: false,
      initial: {
        ring: {
          name: spec.name,
          ringClass: 'small',
          radiusM: RADIUS_M,
          circumferenceM: CIRC_M,
          widthM: 80_000,
          dayLengthS: 1_440,
          gravityG: 1,
        },
        address: { ring: spec.name, overrides: {}, flags: ['sky-arch-beacons'] },
        dayFraction: 0.38,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
      setTimeScale: () => undefined,
      setTimeOfDay: () => undefined,
      setMode: () => undefined,
    },
    { panels: discoverPanels() },
  );
  return el;
}

function openPresenceFlyout(): HTMLElement {
  dispatchPresence({
    active: true,
    overlayVisible: true,
    visibility: 'stealth',
    filter: 'all',
    totalExplorers: 9,
    beacons: [],
  });
  const toggle = document.querySelector<HTMLButtonElement>('.aw-presence-toggle');
  expect(toggle, 'Presence toggle must render once sky-arch beacons are active').not.toBeNull();
  toggle?.click();
  const flyout = document.querySelector<HTMLElement>('.aw-presence-flyout');
  expect(flyout).not.toBeNull();
  expect(flyout?.hidden).toBe(false);
  return flyout as HTMLElement;
}

/**
 * For every sampled point inside `flyout`, the flyout (or one of its children) must come
 * before any launcher host in `elementsFromPoint` order. Points where the flyout itself is
 * not hit-testable (transparent gaps with `pointer-events: none`) are skipped, but enough
 * points must be checked for the assertion to mean something.
 */
function assertFlyoutPaintsAbove(flyout: HTMLElement, label: string): number {
  const rect = flyout.getBoundingClientRect();
  const points: Array<[number, number]> = [];
  for (const btn of flyout.querySelectorAll<HTMLElement>('button')) {
    const r = visibleRect(btn);
    if (r) points.push([r.left + r.width / 2, r.top + r.height / 2]);
  }
  for (let gx = 1; gx <= 6; gx++) {
    for (let gy = 1; gy <= 6; gy++) {
      points.push([rect.left + (rect.width * gx) / 7, rect.top + (rect.height * gy) / 7]);
    }
  }
  let checked = 0;
  for (const [x, y] of points) {
    const stack = document.elementsFromPoint(x, y);
    const flyoutIdx = stack.findIndex((el) => flyout.contains(el));
    if (flyoutIdx < 0) continue;
    const pillIdx = stack.findIndex((el) => el.closest(LAUNCHER_HOSTS) !== null);
    checked++;
    expect(
      pillIdx < 0 || flyoutIdx < pillIdx,
      `${label}: launcher pill paints above the Presence flyout at (${x.toFixed(0)}, ${y.toFixed(0)})`,
    ).toBe(true);
  }
  return checked;
}

describe('HUD z-index ladder: launcher pills never cover open @arcward/ui flyouts (#4734)', () => {
  for (const [w, h] of [
    [1280, 720],
    [1440, 900],
  ] as const) {
    it(`keeps Presence above Autopilot / Journal pills and elevates #arcward-ui only while open (${w}×${h})`, async () => {
      await page.viewport(w, h);
      const spec = makeSpec();
      root = mountProductionUiRoot(spec);
      const app = makeApp(spec);
      autopilot = attachFlightAutopilot(app, {
        autoStartLoop: false,
        reducedMotion: true,
        sampleHeightM: () => 25,
      });
      journal = attachExpeditionJournal(app, {
        doc: document,
        win: window,
        sampleMs: 10_000,
        now: () => 1_000,
      });

      expect(document.getElementById(HUD_LADDER_STYLE_ID)).not.toBeNull();
      const faHost = document.querySelector('.aw-fa-host');
      const ejHost = document.querySelector('.aw-ej-host');
      expect(faHost).not.toBeNull();
      expect(ejHost).not.toBeNull();

      // Resting rungs: launchers 15 < ui root 30.
      expect(zIndexOf(faHost)).toBe(HUD_Z_LAUNCHER);
      expect(zIndexOf(ejHost)).toBe(HUD_Z_LAUNCHER);
      expect(zIndexOf(root)).toBe(HUD_Z_UI_ROOT);
      expect(zIndexOf(root.querySelector('.aw-ui'))).toBe(HUD_Z_UI_ROOT);

      // Open Presence: the ui root rises above every resting pill and open body drawer.
      const flyout = openPresenceFlyout();
      expect(zIndexOf(root)).toBe(HUD_Z_UI_ROOT_OPEN);
      expect(HUD_Z_UI_ROOT_OPEN).toBeGreaterThan(HUD_Z_DRAWER_OPEN);
      const checked = assertFlyoutPaintsAbove(flyout, `${w}×${h}`);
      expect(checked, 'expected hit-testable flyout points').toBeGreaterThanOrEqual(3);

      // Force the reported geometry: drag the Autopilot pill right over the open flyout and
      // confirm the flyout's own buttons still win the hit test.
      const fr = flyout.getBoundingClientRect();
      (faHost as HTMLElement).style.left = `${Math.round(fr.left)}px`;
      (faHost as HTMLElement).style.top = `${Math.round(fr.top)}px`;
      expect(assertFlyoutPaintsAbove(flyout, `${w}×${h} forced overlap`)).toBeGreaterThanOrEqual(3);

      // Closing drops the root back to its resting rung.
      document.querySelector<HTMLButtonElement>('.aw-presence-toggle')?.click();
      expect(flyout.hidden).toBe(true);
      expect(zIndexOf(root)).toBe(HUD_Z_UI_ROOT);
    });
  }

  it('raises open non-modal body drawers to 50 and drops them back to the 15 rest rung', async () => {
    await page.viewport(1440, 900);
    const cases: ReadonlyArray<{ css: string; host: string; drawer: string }> = [
      { css: LIVE_PRESENCE_CSS, host: 'aw-live-presence', drawer: 'aw-live-presence__drawer' },
      { css: SHARED_EDITS_HUD_CSS, host: 'aw-se-root', drawer: 'aw-se-drawer' },
      { css: RING_MINIMAP_CSS, host: 'aw-rm-root', drawer: 'aw-rm-card' },
    ];
    for (const c of cases) {
      const style = document.createElement('style');
      style.textContent = c.css;
      document.head.append(style);
      extraStyles.push(style);
      const host = document.createElement('div');
      host.className = c.host;
      const drawer = document.createElement('div');
      drawer.className = c.drawer;
      drawer.hidden = true;
      host.append(drawer);
      document.body.append(host);

      expect(zIndexOf(host), `${c.host} at rest`).toBe(HUD_Z_LAUNCHER);
      drawer.hidden = false;
      expect(zIndexOf(host), `${c.host} open`).toBe(HUD_Z_DRAWER_OPEN);
      drawer.hidden = true;
      expect(zIndexOf(host), `${c.host} closed again`).toBe(HUD_Z_LAUNCHER);
    }
    // Pill CSS source of truth uses the shared rest rung.
    expect(FLIGHT_AUTOPILOT_CSS).toContain(`z-index: ${HUD_Z_LAUNCHER};`);
    expect(EXPEDITION_JOURNAL_CSS).toContain(`z-index: ${HUD_Z_LAUNCHER};`);
  });

  it('ref-counts the ladder stylesheet and removes it on the last release', () => {
    const a = ensureHudLadderStyle(document);
    const b = ensureHudLadderStyle(document);
    expect(document.querySelectorAll(`#${HUD_LADDER_STYLE_ID}`)).toHaveLength(1);
    a();
    a();
    expect(document.getElementById(HUD_LADDER_STYLE_ID)).not.toBeNull();
    b();
    expect(document.getElementById(HUD_LADDER_STYLE_ID)).toBeNull();
  });
});
