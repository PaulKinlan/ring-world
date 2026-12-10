// HUD z-index ladder, Wave 2 (Refs #4734): the six highest-z toggleable tools (previously 40–44)
// rest at `--aw-z-hud-pill` (15), rise to `--aw-z-hud-popover` (50) only while open, and never
// paint above an open `.aw-ui` flyout layer (#4734 puts `#arcward-ui` / `.aw-ui` at 30 and its
// open flyouts at 60).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { CRAFT_BOOST_GATES_CSS } from '../craft-boost-gates/boot.ts';
import { LANDING_BEACONS_CSS } from '../landing-beacons/boot.ts';
import { EXPLORE_MODES_CSS } from '../living-explore/boot.ts';
import { ONEILL_CYLINDER_CSS } from '../oneill-cylinder/boot.ts';
import { PHOTO_STUDIO_CSS } from '../photo-studio/boot.ts';
import { WEBMCP_CSS } from '../webmcp/boot.ts';

const HUD_PILL_Z = 15;
const HUD_POPOVER_Z = 50;
/** `.aw-ui` root layer that `#4734` commits to; every Wave 2 tool must stay strictly below it at rest. */
const AW_UI_ROOT_Z = 30;

interface ResterSpec {
  readonly name: string;
  readonly className: string;
  readonly tag?: 'div' | 'button';
}

/** Resting launcher/host element of each previously 40–44 tool. */
const HIGH_GROUP: readonly ResterSpec[] = [
  { name: 'oneill-cylinder', className: 'aw-oneill-pill', tag: 'button' },
  { name: 'webmcp', className: 'aw-webmcp-pill' },
  { name: 'photo-studio', className: 'aw-ps-dock' },
  { name: 'living-explore', className: 'aw-explore-modes' },
  { name: 'craft-boost-gates', className: 'aw-cbg-toast' },
  { name: 'landing-beacons', className: 'aw-lb-hud' },
];

const cleanups: Array<() => void> = [];

function mount<T extends HTMLElement>(el: T, parent: HTMLElement = document.body): T {
  parent.append(el);
  cleanups.push(() => el.remove());
  return el;
}

function zOf(el: Element): number {
  return Number(getComputedStyle(el).zIndex);
}

describe('HUD z-index ladder Wave 2 (#4734): previously 40–44 toggleable tools', () => {
  beforeEach(async () => {
    await page.viewport(1280, 720);
    const style = document.createElement('style');
    style.dataset.test = 'hud-layering-wave2';
    style.textContent = [
      ONEILL_CYLINDER_CSS,
      WEBMCP_CSS,
      PHOTO_STUDIO_CSS,
      EXPLORE_MODES_CSS,
      CRAFT_BOOST_GATES_CSS,
      LANDING_BEACONS_CSS,
    ].join('\n');
    mount(style, document.head);
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('rests every launcher/host at --aw-z-hud-pill (15), strictly below the .aw-ui root layer', () => {
    for (const spec of HIGH_GROUP) {
      const el = mount(document.createElement(spec.tag ?? 'div'));
      el.className = spec.className;
      el.textContent = spec.name;
      expect(zOf(el), spec.name).toBe(HUD_PILL_Z);
      expect(zOf(el), spec.name).toBeLessThan(AW_UI_ROOT_Z);
    }
  });

  it('raises open popovers/hosts to --aw-z-hud-popover (50) and drops them back to 15 when closed', () => {
    // O'Neill popover only exists while open, so it sits at the popover layer directly.
    const pop = mount(document.createElement('div'));
    pop.className = 'aw-oneill-popover';
    expect(zOf(pop)).toBe(HUD_POPOVER_Z);

    // Hosts that contain their own aria-expanded toggle rise while expanded.
    for (const className of ['aw-ps-dock', 'aw-explore-modes']) {
      const host = mount(document.createElement('div'));
      host.className = className;
      const toggle = document.createElement('button');
      toggle.setAttribute('aria-expanded', 'false');
      host.append(toggle);
      expect(zOf(host), className).toBe(HUD_PILL_Z);
      toggle.setAttribute('aria-expanded', 'true');
      expect(zOf(host), className).toBe(HUD_POPOVER_Z);
      toggle.setAttribute('aria-expanded', 'false');
      expect(zOf(host), className).toBe(HUD_PILL_Z);
    }
  });

  it('honours --aw-z-hud-pill / --aw-z-hud-popover overrides from the root', () => {
    document.documentElement.style.setProperty('--aw-z-hud-pill', '17');
    document.documentElement.style.setProperty('--aw-z-hud-popover', '52');
    cleanups.push(() => {
      document.documentElement.style.removeProperty('--aw-z-hud-pill');
      document.documentElement.style.removeProperty('--aw-z-hud-popover');
    });
    const pill = mount(document.createElement('div'));
    pill.className = 'aw-webmcp-pill';
    const pop = mount(document.createElement('div'));
    pop.className = 'aw-oneill-popover';
    expect(zOf(pill)).toBe(17);
    expect(zOf(pop)).toBe(52);
  });

  it('never paints a resting high-group launcher above an open .aw-ui flyout (elementsFromPoint)', () => {
    // Stand-in for #4734's `.aw-ui` root layer (30) with an open presence flyout inside it.
    const ui = mount(document.createElement('div'));
    ui.className = 'aw-ui';
    ui.style.cssText = `position:fixed;inset:0;pointer-events:none;z-index:${AW_UI_ROOT_Z}`;
    const flyout = document.createElement('div');
    flyout.className = 'aw-presence-flyout';
    flyout.style.cssText =
      'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:auto;background:rgba(10,13,20,0.9)';
    const flyoutButton = document.createElement('button');
    flyoutButton.textContent = 'All ring';
    flyoutButton.style.cssText = 'position:absolute;left:600px;top:300px;width:120px;height:32px';
    flyout.append(flyoutButton);
    ui.append(flyout);

    const resters: HTMLElement[] = [];
    for (const spec of HIGH_GROUP) {
      const el = mount(document.createElement(spec.tag ?? 'div'));
      el.className = spec.className;
      el.textContent = spec.name;
      resters.push(el);
    }

    // Sample the centre of every resting launcher plus a grid across the viewport.
    const points: Array<readonly [number, number]> = [];
    for (const el of resters) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        points.push([r.left + r.width / 2, r.top + r.height / 2]);
      }
    }
    for (let x = 40; x < innerWidth; x += 160) {
      for (let y = 40; y < innerHeight; y += 120) points.push([x, y]);
    }
    expect(points.length).toBeGreaterThan(HIGH_GROUP.length);

    for (const [x, y] of points) {
      const top = document.elementsFromPoint(x, y)[0];
      expect(top === flyout || flyout.contains(top ?? null), `${x},${y}`).toBe(true);
      for (const el of resters) {
        expect(top === el || el.contains(top ?? null), `${el.className} @ ${x},${y}`).toBe(false);
      }
    }
    const br = flyoutButton.getBoundingClientRect();
    expect(document.elementsFromPoint(br.left + br.width / 2, br.top + br.height / 2)[0]).toBe(
      flyoutButton,
    );
  });
});
