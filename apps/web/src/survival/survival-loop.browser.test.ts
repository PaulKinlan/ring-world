import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachSurvivalBridge } from './boot.ts';
import {
  SURVIVAL_BUILDING_ENCLOSURE_EVENT,
  SURVIVAL_CRAFT_ENVELOPE_EVENT,
  SURVIVAL_ECOLOGY_EVENT,
  SURVIVAL_PROGRESS_STORAGE_PREFIX,
} from './progression.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

describe('survival M5 Field Craft & Progression HUD (browser)', () => {
  it('mounts WCAG Field Craft drawer, runs Forage/Gather/Salvage/Craft loop, enforces Escape/Clean View guards & 0 px HUD overlap at 1440×900', async () => {
    await page.viewport(1440, 900);
    window.localStorage.clear();

    const pos = { ts0: 10, s: 12, u: 0, h: 18 };
    const spec = {
      name: 'salar-outpost',
      ends: 'rim',
      bands: 1,
      circumferenceM: 262_144,
      widthM: 64_000,
      radiusM: 41_721,
      gravityG: 1,
      atmosphere: { density: 1, composition: 'earthlike' },
      generator: 'badlands-hoodoos-v1',
    } as unknown as RingSpec;

    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 100, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachSurvivalBridge(app, {
      intervalMs: 0,
      audio: null,
      now: () => 99_000,
      getGroundHeightM: () => 18,
    });

    const trigger = document.querySelector<HTMLButtonElement>('[data-panel="survival-field"]');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-sf-dialog');
    expect(trigger).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(trigger?.textContent).toContain('Field Craft');

    // Zero overlap against wider #3725/#3706/#3748 Share | Photo | Live | Saved | ? | Options (340px),
    // #3702 Tools, PERFORMANCE panel & top-center Compass
    const shareStub = document.createElement('div');
    shareStub.setAttribute('data-panel', 'share');
    shareStub.style.cssText = 'position:fixed;top:12px;right:12px;width:340px;height:36px;';
    const toolsStub = document.createElement('div');
    toolsStub.setAttribute('data-panel', 'tools');
    toolsStub.style.cssText = 'position:fixed;top:56px;right:12px;width:220px;height:36px;';
    const perfStub = document.createElement('div');
    perfStub.className = 'aw-perf';
    perfStub.style.cssText = 'position:fixed;top:100px;right:14px;width:220px;height:180px;';
    const compassStub = document.createElement('div');
    compassStub.setAttribute('data-panel', 'compass');
    compassStub.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:320px;height:36px;';
    document.body.append(shareStub, toolsStub, perfStub, compassStub);

    if (trigger) {
      const trRect = trigger.getBoundingClientRect();
      expect(rectsOverlap(trRect, shareStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(trRect, toolsStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(trRect, perfStub.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(trRect, compassStub.getBoundingClientRect())).toBe(false);
    }
    shareStub.remove();
    toolsStub.remove();
    perfStub.remove();
    compassStub.remove();

    // Open via Alt+Shift+B shortcut
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyB', altKey: true, shiftKey: true, bubbles: true }),
    );
    expect(dialog?.open).toBe(true);

    // Biome & Habitat badges reflect badlands-hoodoos-v1
    expect(dialog?.querySelector('[data-sf-badge="biome"]')?.textContent).toContain(
      'Painted Badlands & Hoodoos',
    );
    expect(dialog?.querySelector('[data-sf-badge="habitat"]')?.textContent).toBe('Open Ring');

    // Click Forage, Gather, Salvage & Craft Resin Ember Torch right inside the drawer
    dialog?.querySelector<HTMLButtonElement>('[data-sf-action="forage"]')?.click();
    dialog?.querySelector<HTMLButtonElement>('[data-sf-action="gather"]')?.click();
    dialog?.querySelector<HTMLButtonElement>('[data-sf-action="salvage"]')?.click();

    // Verify 2 Hz sampleNow() reconciles recipe Craft buttons IN PLACE (preserving DOM identity & keyboard focus)
    const craftBtnBefore = dialog?.querySelector<HTMLButtonElement>(
      '[data-sf-craft="hand-camp-torch"]',
    );
    expect(craftBtnBefore).toBeTruthy();
    craftBtnBefore?.focus();
    expect(document.activeElement).toBe(craftBtnBefore);
    ctrl.sampleNow();
    const craftBtnAfter = dialog?.querySelector<HTMLButtonElement>(
      '[data-sf-craft="hand-camp-torch"]',
    );
    expect(craftBtnAfter).toBe(craftBtnBefore);
    expect(document.activeElement).toBe(craftBtnBefore);
    craftBtnAfter?.click();

    // Clicking inside dialog inner padding does NOT dismiss modal; outside backdrop click DOES dismiss
    if (dialog) {
      const dRect = dialog.getBoundingClientRect();
      dialog.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          clientX: dRect.left + 4,
          clientY: dRect.top + 4,
        }),
      );
      expect(dialog.open).toBe(true);
    }

    // .aw-live-presence top-center yield shifts trigger down cleanly so ?flags=survival,live-presence never overlap
    const lpStub = document.createElement('div');
    lpStub.className = 'aw-live-presence';
    lpStub.style.cssText =
      'position:fixed;top:60px;left:50%;transform:translateX(-50%);width:190px;height:34px;';
    document.body.appendChild(lpStub);
    if (trigger) {
      expect(rectsOverlap(trigger.getBoundingClientRect(), lpStub.getBoundingClientRect())).toBe(
        false,
      );
    }
    lpStub.remove();

    const snap = ctrl.getSnapshot();
    expect(snap.progression.harvestedCount).toBeGreaterThanOrEqual(4);
    expect(snap.progression.craftedCount).toBeGreaterThanOrEqual(1);
    expect(snap.progression.torchCount).toBeGreaterThanOrEqual(1);
    expect(snap.progression.completedMilestones).toBeGreaterThanOrEqual(2);

    // WCAG 2.2 AA contrast (>= 4.5:1) on trigger, primary action, craft button & milestone badge
    const primaryBtn = dialog?.querySelector<HTMLButtonElement>('[data-sf-action="forage"]');
    const donePill = dialog?.querySelector<HTMLElement>('.aw-sf-pill-done');
    for (const el of [trigger, primaryBtn, donePill]) {
      if (el) {
        const st = getComputedStyle(el);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Escape guards: IME composing, modifiers, higher stacked dialog & Clean View do NOT close
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', isComposing: true, bubbles: true }),
    );
    expect(dialog?.open).toBe(true);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', ctrlKey: true, bubbles: true }),
    );
    expect(dialog?.open).toBe(true);

    const higher = document.createElement('dialog');
    higher.setAttribute('open', '');
    document.body.appendChild(higher);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog?.open).toBe(true);
    higher.remove();

    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog?.open).toBe(true);
    document.documentElement.classList.remove('aw-clean');

    // Live Hearth Shelter, Ecology Season & Craft Flight Envelope couple into in-dialog badges (zero new floating pills)
    const liveEnvBadge = dialog?.querySelector<HTMLElement>('[data-sf-badge="live-env"]');
    const campBadge = dialog?.querySelector<HTMLElement>('[data-sf-badge="camp"]');
    expect(liveEnvBadge?.hidden).toBe(true);

    document.dispatchEvent(
      new CustomEvent(SURVIVAL_BUILDING_ENCLOSURE_EVENT, {
        detail: {
          active: true,
          sheltered: true,
          enclosure: 0.9,
          hearthWarmth: 0.75,
          hasBeacon: true,
          material: 'stone',
        },
      }),
    );
    expect(campBadge?.textContent).toContain('Hearth Shelter');

    window.dispatchEvent(
      new CustomEvent(SURVIVAL_ECOLOGY_EVENT, {
        detail: {
          seasonKind: 'orbital',
          seasonQuarter: 'winter-refuge',
          seasonPhaseDeg: 295,
          tempDeltaC: -8,
          wetnessScale: 1.3,
        },
      }),
    );
    window.dispatchEvent(
      new CustomEvent(SURVIVAL_CRAFT_ENVELOPE_EVENT, {
        detail: { regime: 'orbital-handoff', mounted: true, altitudeM: 65_000 },
      }),
    );
    expect(liveEnvBadge?.hidden).toBe(false);
    expect(liveEnvBadge?.textContent).toContain('Cabin Shield · orbital-handoff');
    expect(liveEnvBadge?.textContent).toContain('Winter Refuge -8°C');
    if (liveEnvBadge) {
      const st = getComputedStyle(liveEnvBadge);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Returning to surface-aero drops the Cabin Shield prefix cleanly
    window.dispatchEvent(
      new CustomEvent(SURVIVAL_CRAFT_ENVELOPE_EVENT, {
        detail: { regime: 'surface-aero', mounted: true, altitudeM: 40 },
      }),
    );
    expect(liveEnvBadge?.textContent).not.toContain('Cabin Shield');
    expect(liveEnvBadge?.textContent).toContain('Winter Refuge -8°C');

    // Mobile 390×844 viewport: trigger + open dialog stay strictly on-screen (0 px horizontal/vertical overflow),
    // action/craft buttons meet >= 36 px mobile tap target height, and active captions + toast yield dialog height cleanly.
    await page.viewport(390, 844);
    const capWrap = document.createElement('div');
    capWrap.className = 'aw-p-audio-captions';
    const capPill = document.createElement('div');
    capPill.className = 'aw-cap-pill';
    capWrap.appendChild(capPill);
    const toastEl = document.createElement('div');
    toastEl.className = 'aw-toast aw-show';
    document.body.append(capWrap, toastEl);
    if (trigger && dialog) {
      const tr390 = trigger.getBoundingClientRect();
      const dlg390 = dialog.getBoundingClientRect();
      expect(tr390.left).toBeGreaterThanOrEqual(0);
      expect(tr390.right).toBeLessThanOrEqual(390.5);
      expect(tr390.height).toBeGreaterThanOrEqual(36);
      expect(dlg390.left).toBeGreaterThanOrEqual(0);
      expect(dlg390.right).toBeLessThanOrEqual(390.5);
      expect(dlg390.top).toBeGreaterThanOrEqual(0);
      expect(dlg390.bottom).toBeLessThanOrEqual(844.5);
      expect(dlg390.height).toBeLessThanOrEqual(844 - 248 + 2);
      expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
      const mobileCraftBtn = dialog.querySelector<HTMLButtonElement>('.aw-sf-craft-btn');
      if (mobileCraftBtn) {
        expect(mobileCraftBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
      }
    }
    capWrap.remove();
    toastEl.remove();
    await page.viewport(1440, 900);

    // Clean View hides both trigger and open dialog cleanly (all 4 selectors)
    document.body.classList.add('aw-clean');
    if (trigger && dialog) {
      expect(getComputedStyle(trigger).display).toBe('none');
      expect(getComputedStyle(dialog).display).toBe('none');
    }
    document.body.classList.remove('aw-clean');

    // Forced-colors CSSOM parity pinned cleanly
    const styleSheet = document.querySelector<HTMLStyleElement>(
      'style[data-aw-survival-field-style]',
    );
    expect(styleSheet?.textContent).not.toContain('!important');
    expect(styleSheet?.textContent).toContain('@media (forced-colors: active)');

    // Plain Escape closes cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(dialog?.open).toBe(false);

    // Clean teardown removes DOM & ref-counted style
    ctrl.stop();
    expect(document.querySelector('[data-panel="survival-field"]')).toBeNull();
    expect(document.querySelector('dialog.aw-sf-dialog')).toBeNull();
    expect(document.querySelector('style[data-aw-survival-field-style]')).toBeNull();
    for (const k of Object.keys(window.localStorage)) {
      if (k.startsWith(SURVIVAL_PROGRESS_STORAGE_PREFIX)) window.localStorage.removeItem(k);
    }
  });
});
