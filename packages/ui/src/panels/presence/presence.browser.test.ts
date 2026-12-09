import type { ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import type { UiApi, UiState } from '../../types.ts';
import {
  MAX_PRESENCE_MARKERS,
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsActionDetail,
  type SkyArchBeaconsPanelDetail,
  type UiPresenceBeacon,
} from './types.ts';

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2])
  );
}

function parseRgba(css: string): [number, number, number, number] {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(css);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function compositeOverWhite(rgba: [number, number, number, number]): [number, number, number] {
  const a = Math.min(1, Math.max(0, rgba[3]));
  return [rgba[0] * a + 255 * (1 - a), rgba[1] * a + 255 * (1 - a), rgba[2] * a + 255 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const l1 = relativeLuminance(compositeOverWhite(parseRgba(fgCss)));
  const l2 = relativeLuminance(compositeOverWhite(parseRgba(bgCss)));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const CIRC_M = 65_536 * 256;
const RADIUS_M = CIRC_M / (Math.PI * 2);

let activeRoot: HTMLElement | null = null;
let activeHandle: { destroy(): void } | null = null;

afterEach(() => {
  activeHandle?.destroy();
  activeHandle = null;
  activeRoot?.remove();
  activeRoot = null;
});

function mountPresenceUi(viewPose?: Partial<ViewState>): HTMLElement {
  const root = document.createElement('div');
  root.style.position = 'fixed';
  root.style.inset = '0';
  root.style.width = '1280px';
  root.style.height = '720px';
  document.body.append(root);
  activeRoot = root;

  const initial: UiState = {
    ring: {
      name: 'amber-reach',
      ringClass: 'small',
      radiusM: RADIUS_M,
      circumferenceM: CIRC_M,
      widthM: 80_000,
      dayLengthS: 1440,
      gravityG: 1,
    },
    address: { ring: 'amber-reach', overrides: {}, flags: ['sky-arch-beacons'] },
    dayFraction: 0.3,
    timeScale: 1,
    mode: 'walk',
    survey: null,
  };

  const api: UiApi = {
    presets: [{ id: 'small', name: 'Small' }],
    initial,
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    readViewSnapshot(out) {
      out.ts0 = viewPose?.ts0 ?? 0;
      out.s = viewPose?.s ?? 0;
      out.u = viewPose?.u ?? 0;
      out.h = viewPose?.h ?? 2;
      out.yaw = viewPose?.yaw ?? 0;
      out.pitch = viewPose?.pitch ?? 0.3;
      out.fovRad = viewPose?.fovRad ?? 1.2;
      out.tick = 1;
      out.timeS = 10;
      out.mode = 0;
      return true;
    },
  };

  const panel = discoverPanels().find((p) => p.id === 'presence');
  expect(panel).toBeDefined();
  activeHandle = mountUi(root, api, { panels: panel ? [panel] : [] });
  return root;
}

function dispatchPresence(detail: SkyArchBeaconsPanelDetail): void {
  document.dispatchEvent(new CustomEvent(SKY_ARCH_BEACONS_EVENT, { detail }));
}

function makeBeacon(id: string, overrides: Partial<UiPresenceBeacon> = {}): UiPresenceBeacon {
  return {
    id,
    sector: 'tavu-mirel',
    count: 12,
    repPos: { ts0: 25, s: 0, u: 0, h: 0 },
    phiRad: 0.6,
    chordDistanceM: 254_000_000_000,
    isOverheadArch: true,
    primaryActivity: 'rally',
    hasRally: true,
    canJump: true,
    ...overrides,
  };
}

describe('ui/panels/presence (Chromium)', () => {
  it('stays completely dormant with zero mounted DOM until activated via SKY_ARCH_BEACONS_EVENT', () => {
    const root = mountPresenceUi();
    const panelEl = root.querySelector<HTMLElement>('.aw-p-presence');
    expect(panelEl).not.toBeNull();
    expect(panelEl?.hidden).toBe(true);
    expect(panelEl?.childElementCount).toBe(0);
  });

  it('projects overhead-arch beacons, opens beacon card with Jump action, and meets WCAG 2.2 AA contrast', () => {
    // Viewer looks slightly upward (+s, pitch=0.3) so an overhead arch beacon projects inside viewport
    const root = mountPresenceUi({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0.3 });
    const actions: SkyArchBeaconsActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<SkyArchBeaconsActionDetail>).detail);
    };
    document.addEventListener(SKY_ARCH_BEACONS_ACTION_EVENT, onAction);

    try {
      const archTile = Math.floor((CIRC_M / 64) * 0.1); // ~36 deg ahead on overhead arch (elev ~18 deg = 0.31 rad)
      dispatchPresence({
        active: true,
        overlayVisible: true,
        visibility: 'stealth',
        filter: 'all',
        totalExplorers: 12,
        beacons: [
          makeBeacon('arch:tavu-mirel', {
            repPos: { ts0: archTile, s: 0, u: 0, h: 0 },
          }),
        ],
      });

      const beaconBtn = root.querySelector<HTMLButtonElement>(
        '.aw-presence-beacon[data-beacon-id="arch:tavu-mirel"]',
      );
      expect(beaconBtn).not.toBeNull();
      expect(beaconBtn?.hidden).toBe(false);
      expect(beaconBtn?.dataset.arch).toBe('true');
      expect(beaconBtn?.dataset.rally).toBe('true');

      // Focus/click beacon opens card and triggers Jump to Sector
      beaconBtn?.click();
      const card = root.querySelector<HTMLElement>('.aw-presence-card');
      expect(card?.hidden).toBe(false);
      expect(card?.textContent).toContain('12 explorers · tavu-mirel');
      expect(card?.textContent).toContain('2.54 × 10⁸ km');

      const cardTitle = card?.querySelector<HTMLElement>('.aw-presence-card-title');
      expect(cardTitle).not.toBeNull();
      if (card && cardTitle) {
        const ratio = contrastRatio(
          getComputedStyle(cardTitle).color,
          getComputedStyle(card).backgroundColor,
        );
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      }

      card?.querySelector<HTMLButtonElement>('button[data-action="jump"]')?.click();

      // Open privacy/filter popover and click Public + Overhead arch
      root.querySelector<HTMLButtonElement>('.aw-presence-toggle')?.click();
      const popover = root.querySelector<HTMLElement>('.aw-presence-popover');
      expect(popover?.hidden).toBe(false);
      popover?.querySelector<HTMLButtonElement>('button[data-visibility="public"]')?.click();
      popover?.querySelector<HTMLButtonElement>('button[data-filter="arch"]')?.click();

      expect(actions.map((a) => a.type)).toEqual(['jump', 'setVisibility', 'setFilter']);
    } finally {
      document.removeEventListener(SKY_ARCH_BEACONS_ACTION_EVENT, onAction);
    }
  });

  it('meets < 0.20 ms per update budget across 24 projected clusters (10x CI guard)', async () => {
    mountPresenceUi({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0.3 });
    const baseTile = Math.floor((CIRC_M / 64) * 0.08);
    const batch: UiPresenceBeacon[] = Array.from({ length: MAX_PRESENCE_MARKERS }, (_, i) =>
      makeBeacon(`arch:s-${i}`, {
        sector: `sec-${i}`,
        repPos: { ts0: baseTile + i * 50, s: 0, u: (i - 12) * 500, h: 0 },
      }),
    );

    dispatchPresence({
      active: true,
      overlayVisible: true,
      visibility: 'stealth',
      filter: 'all',
      totalExplorers: 24,
      beacons: batch,
    });

    const N = 200;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          dispatchPresence({
            active: true,
            overlayVisible: true,
            visibility: 'stealth',
            filter: 'all',
            totalExplorers: 24,
            beacons: batch,
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawMs = m.ms / N;
    const normMs = m.normalisedMs / N;
    console.log(
      `[sky-arch-beacons-ui] panelUpdate(24): raw=${rawMs.toFixed(4)} ms, norm=${normMs.toFixed(4)} ms (runner ${m.runnerFactor.toFixed(2)}x, budget 0.200 ms)`,
    );
    // Real budget: < 0.20 ms; CI guard at 10x = 2.0 ms per AGENTS.md rule 9.
    expect(normMs).toBeLessThan(2.0);
  });

  it('prepends .aw-presence-layer behind .aw-area with z-index 0, supports Escape dismiss + focus restore, and guards dialog[open]', () => {
    const root = mountPresenceUi({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0.3 });
    const archTile = Math.floor((CIRC_M / 64) * 0.1);
    dispatchPresence({
      active: true,
      overlayVisible: true,
      visibility: 'stealth',
      filter: 'all',
      totalExplorers: 5,
      beacons: [
        makeBeacon('arch:tavu-mirel', {
          repPos: { ts0: archTile, s: 0, u: 0, h: 0 },
        }),
      ],
    });

    const uiRoot = root.querySelector<HTMLElement>('.aw-ui');
    const layer = root.querySelector<HTMLElement>('.aw-presence-layer');
    expect(uiRoot?.firstElementChild).toBe(layer);
    expect(layer ? getComputedStyle(layer).zIndex : '').toBe('0');

    // Open popover, focus inside it, verify Escape closes it and restores focus to toggleBtn.
    const toggle = root.querySelector<HTMLButtonElement>('.aw-presence-toggle');
    const popover = root.querySelector<HTMLElement>('.aw-presence-popover');
    toggle?.click();
    expect(popover?.hidden).toBe(false);
    const visBtn = popover?.querySelector<HTMLButtonElement>('button[data-visibility="public"]');
    visBtn?.focus();
    expect(document.activeElement).toBe(visBtn);

    // An open modal <dialog> must prevent presence from swallowing Escape.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(popover?.hidden).toBe(false);
    } finally {
      dlg.remove();
    }

    // Dispatch on the focused button inside `.aw-ui` (verifying Escape works before `.aw-ui`
    // stops propagation!).
    visBtn?.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(popover?.hidden).toBe(true);
    expect(document.activeElement).toBe(toggle);

    // Open beacon card and verify Escape dismisses it too.
    const beaconBtn = root.querySelector<HTMLButtonElement>(
      '.aw-presence-beacon[data-beacon-id="arch:tavu-mirel"]',
    );
    beaconBtn?.click();
    const card = root.querySelector<HTMLElement>('.aw-presence-card');
    expect(card?.hidden).toBe(false);
    // Regression (#1294): `.aw-ui button.aw-presence-jump` preserves accent CTA and `[hidden]` rules.
    const jumpBtn = card?.querySelector<HTMLButtonElement>('.aw-presence-jump');
    expect(jumpBtn).not.toBeNull();
    expect(jumpBtn?.hidden).toBe(false);
    const jumpStyle = getComputedStyle(jumpBtn as HTMLElement);
    expect(jumpStyle.borderTopColor).toBe('rgb(255, 200, 114)');
    expect(jumpStyle.backgroundColor).toBe('rgba(255, 200, 114, 0.24)');
    dispatchPresence({
      active: true,
      overlayVisible: true,
      visibility: 'stealth',
      filter: 'all',
      totalExplorers: 5,
      beacons: [
        makeBeacon('arch:tavu-mirel', {
          repPos: { ts0: archTile, s: 0, u: 0, h: 0 },
          canJump: false,
        }),
      ],
    });
    expect(jumpBtn?.hidden).toBe(true);
    expect(getComputedStyle(jumpBtn as HTMLElement).display).toBe('none');
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(card?.hidden).toBe(true);
  });
});
