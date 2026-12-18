// Real Chromium browser verification for `?flags=starship-hangar` (#3112):
// collapsible card + native `<dialog>`, `:has()` pill yield, WCAG 2.2 AA contrast (0.0722 blue),
// `@media (forced-colors: active)` CSSOM rules, craft selector & live overdrive telemetry,
// orbital jump bookmarks, capture `Escape` / IME 229 / `<dialog>` `'close'` / backdrop click /
// Clean View focus suppression, and idempotent `stop()`.
import type { MainToSim, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { FLIGHT_OVERDRIVE_EVENT, type FlightOverdriveHudDetail } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { registerCraftBridge } from '../craft/bridge.ts';
import { dockFixtures } from '../starship-docks/berths.ts';
import { attachStarshipHangar } from './boot.ts';
import { STARSHIP_HANGAR_FLAG, type StarshipHangarController } from './types.ts';

function parseRgb(raw: string): [number, number, number] {
  const m = raw.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
  if (!m) throw new Error(`Cannot parse RGB color: ${raw}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function channelLum(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: [number, number, number]): number {
  // Exact WCAG 2.2 relative luminance weights (blue = 0.0722).
  return 0.2126 * channelLum(rgb[0]) + 0.7152 * channelLum(rgb[1]) + 0.0722 * channelLum(rgb[2]);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function makeBrowserApp(spec: RingSpec) {
  const sentSim: MainToSim[] = [];
  const app = {
    spec,
    flags: [STARSHIP_HANGAR_FLAG],
    address: { ring: spec.name, shared: false, overrides: {}, flags: [STARSHIP_HANGAR_FLAG] },
    sim: {
      send: vi.fn((msg: MainToSim) => {
        sentSim.push(msg);
      }),
    },
    render: { send: vi.fn() },
    readLiveView: vi.fn(() => ({
      tick: 1,
      pos: { ts0: 0, s: 256, u: 0, h: 320 },
      look: [0, 0] as const,
    })),
    readCurrentView: vi.fn(() => ({
      pos: { ts0: 0, s: 256, u: 0, h: 320 },
      look: [0, 0] as [number, number],
      timeS: 40,
      mode: 'fly' as const,
    })),
    exitPointerLock: vi.fn(),
  } as unknown as App;
  return { app, sentSim };
}

describe('starship-hangar browser DOM, :has() yield, WCAG AA, forced-colors & guards (#3112)', () => {
  let activeCtrl: StarshipHangarController | null = null;
  const cleanupEls: Element[] = [];

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    while (cleanupEls.length > 0) {
      cleanupEls.pop()?.remove();
    }
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
  });

  it('visits a berth in free flight, departs by personal ship and returns without held input', () => {
    const { app, sentSim } = makeBrowserApp(ringSpecFromName('solaris-deck').spec);
    const releaseAll = vi.fn();
    let changeRing: (() => void) | undefined;
    Object.assign(app, {
      flags: [STARSHIP_HANGAR_FLAG, 'models', 'craft'],
      input: { releaseAll },
      onRingChange(listener: (next: Pick<App, 'spec' | 'address'>) => void) {
        changeRing = () =>
          listener({ spec: ringSpecFromName('next-deck').spec, address: app.address });
        return () => {
          changeRing = undefined;
        };
      },
    });
    const unregister = registerCraftBridge(app, {
      setCraftTier: (tier) => app.sim?.send({ v: 1, type: 'setCraftTier', tier }),
      setCraftReducedMotion: vi.fn(),
    });
    activeCtrl = attachStarshipHangar(app, { initialOpen: true });
    const inspect = () =>
      document.querySelector<HTMLButtonElement>('[data-berth="craft/orbital-shuttle"]')?.click();
    inspect();
    expect(activeCtrl.open).toBe(false);
    expect(sentSim.at(-2)).toMatchObject({ type: 'setCraftTier', tier: 'none' });
    const first = sentSim.at(-1);
    expect(first).toMatchObject({ type: 'teleport' });
    activeCtrl.setOpen(true);
    document.querySelector<HTMLButtonElement>('[data-action="depart"]')?.click();
    expect(activeCtrl.open).toBe(false);
    expect(sentSim.at(-3)).toMatchObject({ type: 'setMode', mode: 'walk' });
    expect(sentSim.at(-2)).toMatchObject({ type: 'teleport' });
    expect(sentSim.at(-2)).not.toEqual(first);
    expect(sentSim.at(-1)).toMatchObject({ type: 'setCraftTier', tier: 'ship' });
    activeCtrl.setOpen(true);
    inspect();
    expect(sentSim.at(-1)).toEqual(first);
    expect(releaseAll.mock.calls.length).toBeGreaterThanOrEqual(3);
    if (first?.type !== 'teleport') throw new Error('Expected inspection teleport');
    expect(dockFixtures(app, first.pos, false)).toHaveLength(6);
    changeRing?.();
    expect(dockFixtures(app, first.pos, false)).toBeUndefined();
    unregister();
  });

  it('mounts non-overlapping collapsible card + native <dialog>, yields via :has(), meets WCAG AA & forced-colors, and enforces all keyboard/dialog/Clean-View guards', async () => {
    const spec = ringSpecFromName('solaris-deck', { ringClass: 'bishop' }).spec;
    const { app, sentSim } = makeBrowserApp(spec);
    const copied: string[] = [];

    activeCtrl = attachStarshipHangar(app, {
      copyText: (txt) => {
        copied.push(txt);
      },
    });

    const host = document.querySelector<HTMLElement>('.aw-hangar-host');
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-hangar-dialog');
    expect(host).not.toBeNull();
    expect(dialog).not.toBeNull();
    expect(dialog?.open).toBe(false);

    // 1. Left-rail non-overlapping dock (`left: 14px; top: 204px`, default collapsed pill clears `.aw-ej-host` at 326px) + :has() yield under .aw-sky-patrol-hud.
    const baseRect = host?.getBoundingClientRect();
    expect(baseRect?.left ?? 0).toBeCloseTo(14, 0);
    expect(baseRect?.top ?? 0).toBeCloseTo(204, 0);
    expect(baseRect?.bottom ?? Number.POSITIVE_INFINITY).toBeLessThan(326);

    const skyPatrolHud = document.createElement('div');
    skyPatrolHud.className = 'aw-sky-patrol-hud';
    document.body.appendChild(skyPatrolHud);
    cleanupEls.push(skyPatrolHud);
    const shiftedRect = host?.getBoundingClientRect();
    expect(shiftedRect?.top ?? 0).toBeCloseTo(224, 0);
    expect(shiftedRect?.bottom ?? Number.POSITIVE_INFINITY).toBeLessThan(326);

    skyPatrolHud.remove();
    expect(host?.getBoundingClientRect().top ?? 0).toBeCloseTo(204, 0);

    // 1b. Bare-`/` top-left rail yield: clears expanded `.aw-p-ring-picker > .aw-body`, `.aw-p-controls-hint`, Tour, Orrery, and `.aw-sky-patrol-hud`.
    const ringPicker = document.createElement('div');
    ringPicker.className = 'aw-panel aw-p-ring-picker';
    const ringBody = document.createElement('div');
    ringBody.className = 'aw-body';
    ringPicker.appendChild(ringBody);
    document.body.appendChild(ringPicker);
    cleanupEls.push(ringPicker);
    expect(host?.getBoundingClientRect().top ?? 0).toBeCloseTo(236, 0);

    const controlsHint = document.createElement('div');
    controlsHint.className = 'aw-panel aw-p-controls-hint';
    document.body.appendChild(controlsHint);
    cleanupEls.push(controlsHint);
    expect(host?.getBoundingClientRect().top ?? 0).toBeCloseTo(344, 0);

    document.body.appendChild(skyPatrolHud);
    expect(host?.getBoundingClientRect().top ?? 0).toBeCloseTo(364, 0);
    skyPatrolHud.remove();

    const tourBar = document.createElement('div');
    tourBar.setAttribute('data-tour', 'bar');
    ringPicker.appendChild(tourBar);
    expect(host?.getBoundingClientRect().top ?? 0).toBeCloseTo(464, 0);
    tourBar.remove();

    const orreryPanel = document.createElement('div');
    orreryPanel.setAttribute('data-orrery', 'panel');
    ringPicker.appendChild(orreryPanel);
    expect(host?.getBoundingClientRect().top ?? 0).toBeCloseTo(462, 0);
    orreryPanel.remove();

    // Collapsing ring picker body returns to compact 204px dock (clears collapsed ring-picker + controls-hint).
    ringBody.hidden = true;
    expect(host?.getBoundingClientRect().top ?? 0).toBeCloseTo(204, 0);
    ringPicker.remove();
    controlsHint.remove();

    // 2. Collapsible card starts collapsed (`~46px` pill) and toggles cleanly.
    const collapseBtn = host?.querySelector<HTMLButtonElement>('.aw-hangar-btn');
    const openBtn = host?.querySelector<HTMLButtonElement>('.aw-hangar-btn-primary');
    const cardBody = host?.querySelector<HTMLElement>('.aw-hangar-card-body');
    expect(activeCtrl.collapsed).toBe(true);
    expect(cardBody?.hidden).toBe(true);
    collapseBtn?.click();
    expect(activeCtrl.collapsed).toBe(false);
    expect(cardBody?.hidden).toBe(false);
    collapseBtn?.click();
    expect(activeCtrl.collapsed).toBe(true);
    expect(cardBody?.hidden).toBe(true);

    // 3. Bare Semicolon and Alt+Shift+H (spin-horizon) do NOT open; Alt+Shift+; opens the native <dialog>.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Semicolon', bubbles: true }));
    expect(activeCtrl.open).toBe(false);
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyH',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(activeCtrl.open).toBe(false);
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Semicolon',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    expect(dialog?.open).toBe(true);

    // 4. WCAG 2.2 AA contrast (>= 4.5:1 with exact 0.0722 blue coefficient).
    const dialogBg = getComputedStyle(dialog as Element).backgroundColor;
    const titleEl = dialog?.querySelector<HTMLElement>('.aw-hangar-dialog-title');
    const subEl = dialog?.querySelector<HTMLElement>('.aw-hangar-dialog-sub');
    const primaryBtn = dialog?.querySelector<HTMLButtonElement>('.aw-hangar-btn-primary');
    const activeCraftBtn = dialog?.querySelector<HTMLButtonElement>(
      'button.aw-hangar-craft-btn[aria-pressed="true"]',
    );
    const searchInput = dialog?.querySelector<HTMLInputElement>('input.aw-hangar-search');
    expect(titleEl).not.toBeNull();
    expect(subEl).not.toBeNull();
    expect(primaryBtn).not.toBeNull();
    expect(activeCraftBtn).not.toBeNull();
    expect(searchInput).not.toBeNull();

    expect(
      contrastRatio(getComputedStyle(titleEl as Element).color, dialogBg),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(getComputedStyle(subEl as Element).color, dialogBg),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        getComputedStyle(primaryBtn as Element).color,
        getComputedStyle(primaryBtn as Element).backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        getComputedStyle(activeCraftBtn as Element).color,
        getComputedStyle(activeCraftBtn as Element).backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        getComputedStyle(searchInput as Element).color,
        getComputedStyle(searchInput as Element).backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    // 5. CSSOM verifies @media (forced-colors: active) rule block is parsed cleanly.
    const styleEl = document.getElementById('aw-starship-hangar-style') as HTMLStyleElement | null;
    expect(styleEl?.sheet).not.toBeNull();
    const rules = Array.from(styleEl?.sheet?.cssRules ?? []);
    const forcedColorsRule = rules.find(
      (r) =>
        typeof CSSMediaRule !== 'undefined' &&
        r instanceof CSSMediaRule &&
        r.conditionText.includes('forced-colors: active'),
    ) as CSSMediaRule | undefined;
    expect(forcedColorsRule).toBeDefined();
    expect(forcedColorsRule?.cssRules.length ?? 0).toBeGreaterThanOrEqual(6);

    // 6. Craft selector & live overdrive telemetry updates DOM & sim channel.
    const suitBtn = dialog?.querySelector<HTMLButtonElement>(
      'button.aw-hangar-craft-btn[data-craft-tier="suit"]',
    );
    suitBtn?.click();
    expect(activeCtrl.selectedTier).toBe('suit');
    expect(suitBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(sentSim.some((m) => m.type === 'setCraftTier' && m.tier === 'suit')).toBe(true);

    const odDetail: FlightOverdriveHudDetail = {
      active: true,
      visible: true,
      tier: 'ship',
      speedMps: 720,
      machRatio: 2.12,
      overdriveTier: 2,
      heat: 0.44,
      energy: 0.68,
      overheated: false,
      ventProgress: 0,
      boostEffective: true,
      shockPulse: 0.7,
      activeManeuver: 'none',
      gLoad: 2.4,
      evadeActive: false,
      canyonSkimming: false,
      comboMultiplier: 2,
      comboScore: 640,
      bestScore: 640,
      comboTimerFrac: 0.7,
      lastComboEvent: null,
      reducedMotion: false,
    };
    window.dispatchEvent(new CustomEvent(FLIGHT_OVERDRIVE_EVENT, { detail: odDetail }));
    expect(host?.textContent).toContain('Mach Cone Active');
    expect(host?.textContent).toContain('Overdrive T2');

    // 7. Jump bookmark & copy /r/ and /w/ links.
    const jumpBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="jump"]');
    const copyRBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-r"]');
    const copyWBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-w"]');
    jumpBtn?.click();
    expect(sentSim.some((m) => m.type === 'teleport')).toBe(true);
    copyRBtn?.click();
    copyWBtn?.click();
    await expect.poll(() => copied.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    expect(copied.some((u) => u.startsWith('/r/'))).toBe(true);
    expect(copied.some((u) => u.startsWith('/w/'))).toBe(true);

    // 8. Capture-phase Escape yields inside input.aw-hangar-search & IME keyCode 229, closes outside.
    searchInput?.focus();
    searchInput?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    searchInput?.blur();

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Process',
        code: 'Escape',
        keyCode: 229,
        cancelable: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', cancelable: true }),
    );
    expect(activeCtrl.open).toBe(false);
    expect(dialog?.open).toBe(false);
    expect(document.activeElement).toBe(openBtn);

    // 9. Native <dialog>.close() async 'close' event resyncs open & aria-expanded,
    // and stale queued 'close' events from a prior close do not clobber a synchronous reopen.
    activeCtrl.setOpen(true);
    expect(activeCtrl.open).toBe(true);
    expect(dialog?.open).toBe(true);
    const ctrlRef = activeCtrl;
    dialog?.close();
    await expect
      .poll(
        () => ({
          dialogOpen: dialog?.open,
          ctrlOpen: ctrlRef.open,
          expanded: openBtn?.getAttribute('aria-expanded'),
        }),
        { timeout: 5_000 },
      )
      .toEqual({ dialogOpen: false, ctrlOpen: false, expanded: 'false' });

    // 10. Backdrop click outside getBoundingClientRect closes; interior click keeps open.
    activeCtrl.setOpen(true);
    const rect = dialog?.getBoundingClientRect();
    expect(rect).toBeDefined();
    dialog?.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        clientX: (rect?.left ?? 0) + 12,
        clientY: (rect?.top ?? 0) + 12,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    dialog?.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        clientX: Math.max(1, (rect?.left ?? 10) - 8),
        clientY: Math.max(1, (rect?.top ?? 10) - 8),
      }),
    );
    expect(activeCtrl.open).toBe(false);

    // 11. Clean View hides host & open dialog via CSS (`body.aw-clean` and `.aw-ui.aw-clean`) and suppresses focus() on close.
    activeCtrl.setOpen(true);
    const hud = document.createElement('div');
    hud.className = 'aw-ui aw-clean';
    document.body.appendChild(hud);
    cleanupEls.push(hud);
    expect(getComputedStyle(host as Element).display).toBe('none');
    expect(getComputedStyle(dialog as Element).display).toBe('none');
    openBtn?.blur();
    activeCtrl.setOpen(false);
    expect(document.activeElement).not.toBe(openBtn);
    hud.remove();

    activeCtrl.setOpen(true);
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(host as Element).display).toBe('none');
    expect(getComputedStyle(dialog as Element).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // 11b. Mobile 390x844 clamp: 0px horizontal overflow, >= 36px touch targets, and dynamic audio-caption max-height yield.
    await page.viewport(390, 844);
    try {
      if (dialog) {
        const mRect = dialog.getBoundingClientRect();
        expect(mRect.left).toBeGreaterThanOrEqual(0);
        expect(mRect.right).toBeLessThanOrEqual(390.5);
        expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
        const filterBtn = dialog.querySelector<HTMLButtonElement>('.aw-hangar-filter-btn');
        expect(filterBtn?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(36);

        const baseMaxH = Number.parseFloat(getComputedStyle(dialog).maxHeight);
        const fakeCaptions = document.createElement('div');
        fakeCaptions.className = 'aw-p-audio-captions';
        document.body.appendChild(fakeCaptions);
        try {
          const yieldedMaxH = Number.parseFloat(getComputedStyle(dialog).maxHeight);
          expect(yieldedMaxH).toBeLessThan(baseMaxH);
        } finally {
          fakeCaptions.remove();
        }
      }
    } finally {
      await page.viewport(1440, 900);
    }
    activeCtrl.setOpen(false);

    // 12. Idempotent stop() removes host, dialog, and injected <style>.
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-hangar-host')).toBeNull();
    expect(document.querySelector('dialog.aw-hangar-dialog')).toBeNull();
    expect(document.getElementById('aw-starship-hangar-style')).toBeNull();
  });
});
