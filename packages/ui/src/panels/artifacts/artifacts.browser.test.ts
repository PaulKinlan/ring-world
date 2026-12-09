import { emptyViewState, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import { fakeApi, fakeState } from '../../testing.ts';
import type { UiApi } from '../../types.ts';
import {
  MAX_VISIBLE_ARTIFACT_MARKERS,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  type PhysicalArtifactsActionDetail,
  type PhysicalArtifactsPanelDetail,
  type UiArtifactItem,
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
  const fg = compositeOverWhite(parseRgba(fgCss));
  const bg = compositeOverWhite(parseRgba(bgCss));
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const CIRC_M = 65_536 * 2;
const RADIUS_M = CIRC_M / (Math.PI * 2);

function makeApi(view?: ViewState): UiApi {
  return fakeApi({
    initial: fakeState({
      ring: {
        name: 'amber-reach',
        ringClass: 'ringlet',
        radiusM: RADIUS_M,
        circumferenceM: CIRC_M,
        widthM: 8000,
        dayLengthS: 1440,
        gravityG: 1,
        totalSectors: 2048,
        spectacles: [],
      },
      address: {
        ring: 'amber-reach',
        sector: 'basne-gen',
        x: 0,
        y: 0,
        t: 0.35,
        look: [0, 0],
        overrides: {},
        flags: [],
      },
    }),
    readViewSnapshot: view
      ? (out) => {
          out.ts0 = view.ts0;
          out.s = view.s;
          out.u = view.u;
          out.h = view.h;
          out.yaw = view.yaw;
          out.pitch = view.pitch;
          out.fovRad = view.fovRad;
          return true;
        }
      : undefined,
  });
}

function makeView(s: number): ViewState {
  const v = emptyViewState();
  v.s = s;
  v.h = 2;
  v.fovRad = 1.1;
  return v;
}

function dispatchArtifacts(detail: PhysicalArtifactsPanelDetail): void {
  document.dispatchEvent(new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, { detail }));
}

describe('ui/panels/artifacts (Chromium #194)', () => {
  const roots: HTMLElement[] = [];

  afterEach(() => {
    while (roots.length > 0) roots.pop()?.remove();
  });

  it('stays completely dormant with zero DOM nodes until activated', () => {
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    const ui = mountUi(root, makeApi(), { panels: [artifactsPanel] });
    try {
      const host = root.querySelector('[data-panel="artifacts"]') as HTMLElement;
      expect(host.hidden).toBe(true);
      expect(host.childElementCount).toBe(0);
    } finally {
      ui.destroy();
    }
  });

  it('replays hydration synchronously when panel mounts after PHYSICAL_ARTIFACTS_READY_EVENT listener registers', () => {
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    let replayed = false;
    const onReady = () => {
      replayed = true;
      dispatchArtifacts({
        active: true,
        counts: { bottle: 1, maxBottle: 32, chime: 0, maxChime: 32 },
        artifacts: [],
      });
    };
    document.addEventListener('arcward:physical-artifacts-ready', onReady);
    const ui = mountUi(root, makeApi(), { panels: [artifactsPanel] });
    document.removeEventListener('arcward:physical-artifacts-ready', onReady);
    try {
      expect(replayed).toBe(true);
      const host = root.querySelector('[data-panel="artifacts"]') as HTMLElement;
      expect(host.hidden).toBe(false);
      const markers = [...root.querySelectorAll<HTMLButtonElement>('.aw-artifact-marker')];
      expect(markers).toHaveLength(MAX_VISIBLE_ARTIFACT_MARKERS);
      for (const m of markers) {
        expect(m.hidden).toBe(true);
        expect(getComputedStyle(m).display).toBe('none');
      }
      expect(host.querySelector('.aw-artifact-badge')?.textContent).toBe('1');
    } finally {
      ui.destroy();
    }
  });

  it('supports accessible modal bottle & chime submission, Escape focus restore, WCAG AA contrast, and inspector actions', () => {
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    const view = makeView(100);
    const actions: PhysicalArtifactsActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<PhysicalArtifactsActionDetail>).detail);
    };
    document.addEventListener(PHYSICAL_ARTIFACTS_ACTION_EVENT, onAction);

    const ui = mountUi(root, makeApi(view), { panels: [artifactsPanel] });
    try {
      const bottle: UiArtifactItem = {
        id: 'b-1',
        kind: 'bottle',
        pos: { ts0: 0, s: 140, u: 0, h: 1 },
        label: 'Spinward · Fresh water · 200 m · [Wave]',
        bottleState: 'drifting',
        traveledM: 420,
        originLabel: 'basne-gen',
        distanceM: 40,
        patina: 0.1,
        author: 'local',
      };
      const chime: UiArtifactItem = {
        id: 'c-1',
        kind: 'chime',
        pos: { ts0: 0, s: 120, u: 5, h: 3 },
        label: 'Pentatonic · Brass Chime',
        distanceM: 21,
        patina: 0.4,
        author: 'local',
        audible: true,
      };
      dispatchArtifacts({
        active: true,
        counts: { bottle: 1, maxBottle: 32, chime: 1, maxChime: 32 },
        artifacts: [bottle, chime],
        audibleChimeId: 'c-1',
        muted: false,
        arrivalPreview: { kind: 'chime', label: 'Pentatonic · Brass Chime' },
      });

      const host = root.querySelector('[data-panel="artifacts"]') as HTMLElement;
      expect(host.hidden).toBe(false);
      expect(host.querySelector('.aw-artifact-arrival')?.hasAttribute('hidden')).toBe(false);
      expect(host.querySelector('.aw-artifact-badge')?.textContent).toBe('2');

      // Marker layer mounts on .aw-ui (never clipped inside .aw-panel backdrop-filter containing block).
      const layer = root.querySelector<HTMLElement>('.aw-artifact-markers-layer');
      expect(layer).not.toBeNull();
      expect(layer?.parentElement?.classList.contains('aw-ui')).toBe(true);
      expect(layer ? host.contains(layer) : true).toBe(false);
      const layerRect = layer?.getBoundingClientRect();
      expect(layerRect?.width ?? 0).toBe(window.innerWidth);
      expect(layerRect?.height ?? 0).toBe(window.innerHeight);
      expect(layerRect?.height ?? 0).toBeGreaterThan(host.getBoundingClientRect().height);

      // Clean view hides the detached marker layer too.
      ui.toggleCleanView?.(true);
      expect(layer ? getComputedStyle(layer).display : '').toBe('none');
      ui.toggleCleanView?.(false);

      const openBtn = host.querySelector<HTMLButtonElement>('.aw-artifact-open-btn');
      openBtn?.focus();
      openBtn?.click();

      const dialog = host.querySelector<HTMLDialogElement>('.aw-artifact-dialog');
      expect(dialog?.open).toBe(true);
      expect(dialog?.querySelectorAll('input[type="text"], textarea').length).toBe(0);

      // Verify WCAG 2.2 AA contrast (>= 4.5:1) inside dialog.
      if (dialog) {
        const preview = dialog.querySelector('.aw-artifact-preview') as HTMLElement;
        const pStyle = getComputedStyle(preview);
        expect(contrastRatio(pStyle.color, pStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      // Escape closes modal dialog and restores focus to opener.
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(dialog?.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);

      // Re-open, switch to Hang Wind Chime, pick Lydian + Glass, and submit.
      openBtn?.click();
      const buttons = [
        ...(dialog?.querySelectorAll<HTMLButtonElement>('.aw-artifact-kind-btn') ?? []),
      ];
      buttons[1]?.click();
      const selects = [...(dialog?.querySelectorAll<HTMLSelectElement>('select') ?? [])];
      // Selects: [dir, subj, dist, glyph, scale, material]
      const scaleSel = selects[4];
      const matSel = selects[5];
      if (scaleSel) {
        scaleSel.value = 'lydian';
        scaleSel.dispatchEvent(new Event('change'));
      }
      if (matSel) {
        matSel.value = 'glass';
        matSel.dispatchEvent(new Event('change'));
      }
      dialog?.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
      expect(actions.at(-1)).toEqual({
        type: 'place-chime',
        scale: 'lydian',
        material: 'glass',
      });

      // Inspector opens from projected marker click and emits track/copy/remove actions.
      const markers = [...root.querySelectorAll<HTMLButtonElement>('.aw-artifact-marker')];
      expect(markers[1]?.dataset.audible).toBe('true');
      markers[0]?.click();
      const inspector = host.querySelector<HTMLElement>('.aw-artifact-inspector');
      expect(inspector?.hidden).toBe(false);
      expect(inspector?.textContent).toContain('Drifting bottle');
      expect(inspector?.textContent).toContain('420 m drifted');
      for (const btn of inspector?.querySelectorAll('.aw-artifact-inspector-actions button') ??
        []) {
        (btn as HTMLButtonElement).click();
      }
      expect(actions.slice(-3)).toEqual([
        { type: 'track-waypoint', id: 'b-1' },
        { type: 'copy-permalink', id: 'b-1' },
        { type: 'remove', id: 'b-1' },
      ]);

      // Deactivating hides markersLayer, and destroy() removes it cleanly from .aw-ui.
      dispatchArtifacts({ active: false });
      expect(layer?.hidden).toBe(true);
    } finally {
      document.removeEventListener(PHYSICAL_ARTIFACTS_ACTION_EVENT, onAction);
      ui.destroy();
      expect(root.querySelector('.aw-artifact-markers-layer')).toBeNull();
    }
  });

  it('meets < 0.2 ms panel update budget with 12 projected markers (10x CI guard per AGENTS.md rule 9)', async () => {
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    const view = makeView(1000);
    const items: UiArtifactItem[] = Array.from(
      { length: MAX_VISIBLE_ARTIFACT_MARKERS },
      (_, i) => ({
        id: `item-${i}`,
        kind: i % 2 === 0 ? 'bottle' : 'chime',
        pos: { ts0: 0, s: 1040 + i * 25, u: (i - 6) * 4, h: 2 },
        label: `Artifact ${i}`,
        distanceM: 40 + i * 25,
        patina: i * 0.05,
        author: 'local',
      }),
    );

    const ui = mountUi(root, makeApi(view), { panels: [artifactsPanel] });
    try {
      dispatchArtifacts({
        active: true,
        counts: { bottle: 6, maxBottle: 32, chime: 6, maxChime: 32 },
        artifacts: items,
      });

      const rounds = 200;
      const m = await measureBudget(
        () => {
          for (let i = 0; i < rounds; i++) {
            view.yaw = (i % 60) * 0.01;
            ui.flush();
          }
        },
        { rounds: 5, warmups: 1, pauseMs: 25 },
      );
      const rawMs = m.ms / rounds;
      const normMs = m.normalisedMs / rounds;
      console.log(
        `[physical-artifacts-ui] panelUpdate: raw=${rawMs.toFixed(4)} ms, norm=${normMs.toFixed(4)} ms (runner ${m.runnerFactor.toFixed(2)}x, budget 0.200 ms)`,
      );
      expect(normMs).toBeLessThan(2.0);
    } finally {
      ui.destroy();
    }
  });

  it('projects markers via standalone detail.readView, preserves opaque WCAG pill styling over .aw-ui button, and clears stale composer status (#1023)', async () => {
    const artifactsPanel = discoverPanels().find((p) => p.id === 'artifacts');
    expect(artifactsPanel).toBeDefined();
    if (!artifactsPanel) return;

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    const view = makeView(1000);
    // Mount WITHOUT api.readViewSnapshot (standalone ?flags=physical-artifacts page).
    const ui = mountUi(root, makeApi(undefined), { panels: [artifactsPanel] });
    try {
      dispatchArtifacts({
        active: true,
        counts: { bottle: 1, maxBottle: 32, chime: 0, maxChime: 32 },
        artifacts: [
          {
            id: 'b-standalone',
            kind: 'bottle',
            pos: { ts0: 0, s: 1050, u: 0, h: 2 },
            label: 'Here · Fresh water',
            distanceM: 50,
            patina: 0.1,
            author: 'local',
          },
        ],
        status: { nonce: 1, kind: 'error', text: 'Old error' },
        readView(out) {
          out.ts0 = view.ts0;
          out.s = view.s;
          out.u = view.u;
          out.h = view.h;
          out.yaw = view.yaw;
          out.pitch = view.pitch;
          out.fovRad = view.fovRad;
          return true;
        },
      });

      const marker = root.querySelector<HTMLButtonElement>('.aw-artifact-marker');
      expect(marker).not.toBeNull();
      expect(marker?.hidden).toBe(false);
      expect(marker?.style.transform).toContain('translate3d(');

      // .aw-ui button must NOT override opaque marker background or 999px pill radius.
      const markerStyle = getComputedStyle(marker as HTMLElement);
      const bgAlpha = parseRgba(markerStyle.backgroundColor)[3];
      expect(bgAlpha).toBeGreaterThanOrEqual(0.9);
      expect(contrastRatio(markerStyle.color, markerStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(markerStyle.borderRadius).toBe('999px');

      // Re-opening composer clears stale status text/kind.
      const host = root.querySelector('[data-panel="artifacts"]') as HTMLElement;
      expect(host.querySelector('.aw-artifact-status')?.textContent).toBe('Old error');
      host.querySelector<HTMLButtonElement>('.aw-artifact-open-btn')?.click();
      expect(host.querySelector('.aw-artifact-status')?.textContent).toBe('');
      expect(host.querySelector('.aw-artifact-status')?.getAttribute('data-kind')).toBeNull();

      // Regression (#1407): composer kind/cancel buttons and reduced-motion/forced-colors rules
      // match `.aw-ui button` specificity.
      const kindBtn = host.querySelector<HTMLButtonElement>('.aw-artifact-kind-btn');
      const cancelBtn = host.querySelector<HTMLButtonElement>('.aw-artifact-cancel');
      expect(kindBtn).not.toBeNull();
      expect(cancelBtn).not.toBeNull();
      expect(getComputedStyle(kindBtn as HTMLElement).minHeight).toBe('44px');
      expect(getComputedStyle(cancelBtn as HTMLElement).minHeight).toBe('36px');
      const styleText = host.querySelector('style')?.textContent ?? '';
      expect(styleText).toContain('.aw-ui button.aw-artifact-marker[data-audible="true"]');
      expect(styleText).toContain('.aw-ui button.aw-artifact-kind-btn[aria-pressed="true"]');

      // Closing natively removes aria-modal and clears returnFocusTo so later inactive updates do not steal focus.
      const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-artifact-dialog');
      expect(dialog?.open).toBe(true);
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      dialog?.close();
      await vi.waitFor(
        () => {
          expect(dialog?.hasAttribute('aria-modal')).toBe(false);
        },
        { interval: 5 },
      );
      const extBtn = document.createElement('button');
      extBtn.textContent = 'External';
      root.append(extBtn);
      extBtn.focus();
      expect(document.activeElement).toBe(extBtn);
      dispatchArtifacts({
        active: false,
        counts: { bottle: 0, maxBottle: 32, chime: 0, maxChime: 32 },
        artifacts: [],
      });
      expect(document.activeElement).toBe(extBtn);
    } finally {
      ui.destroy();
    }
  });
});
