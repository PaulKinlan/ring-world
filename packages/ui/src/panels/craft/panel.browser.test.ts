import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import type { UiCraftState } from '../../types.ts';
import { defaultCraftTelemetry } from './format.ts';

function craftSample(over: Partial<UiCraftState> = {}): UiCraftState {
  return {
    ...defaultCraftTelemetry('flycycle', false),
    mounted: true,
    speedMps: 35,
    velS: 35,
    altAglM: 1.8,
    overWater: true,
    energy: 0.8,
    airDensity: 1,
    effectiveG: 0.99,
    ...over,
  };
}

describe('craft panel (#331)', () => {
  it('stays hidden and leaves KeyG inert when setCraftTier is not wired', () => {
    const { panel, ui } = mountFake();
    const section = panel('craft');
    expect(section.hidden).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    ui.flush();
    expect(section.hidden).toBe(true);
  });

  it('switches tiers, blurs buttons on click so Space climbs cleanly, and renders live telemetry', () => {
    const setCraftTierCalls: string[] = [];
    const reducedCalls: boolean[] = [];
    const { panel, ui } = mountFake({
      initial: fakeState({ craft: craftSample() }),
      setCraftTier: (tier) => setCraftTierCalls.push(tier),
      setCraftReducedMotion: (v) => reducedCalls.push(v),
    });
    const section = panel('craft');
    expect(section.hidden).toBe(false);
    expect(section.closest('.aw-area')?.classList.contains('aw-bottom-right')).toBe(true);

    const shipBtn = section.querySelector<HTMLButtonElement>('button[data-craft-tier="ship"]');
    expect(shipBtn).not.toBeNull();
    shipBtn?.focus();
    shipBtn?.click();
    ui.flush();

    expect(setCraftTierCalls).toEqual(['ship']);
    expect(document.activeElement).not.toBe(shipBtn);

    ui.update({
      craft: craftSample({
        tier: 'ship',
        speedMps: 31_316,
        velS: -31_316,
        altAglM: 32_000,
        overWater: false,
        energy: 0.45,
        boostActive: true,
        airDensity: 0,
        effectiveG: 0.01,
        rollRad: 0.09,
        reducedMotion: false,
      }),
    });
    ui.flush();

    const text = section.textContent ?? '';
    expect(text).toContain('km/s');
    expect(text).toContain('-s Anti');
    expect(text).toContain('32.0 km AGL');
    expect(text).toContain('0.00 g · Orbital float');
    expect(text).toContain('Vacuum · Ballistic');
    expect(text).toContain('45% · Boosting');

    const progress = section.querySelector<HTMLElement>('[role="progressbar"]');
    expect(progress?.getAttribute('aria-valuenow')).toBe('45');

    const calmBtn = section.querySelector<HTMLButtonElement>('[data-action="calm-roll"]');
    expect(calmBtn?.getAttribute('aria-pressed')).toBe('false');
    calmBtn?.click();
    ui.flush();
    expect(reducedCalls).toEqual([true]);

    // Tier bar exposes radiogroup/radio semantics with arrow-key movement (#4843).
    const tierRow = section.querySelector<HTMLElement>('.aw-craft-tiers');
    expect(tierRow?.getAttribute('role')).toBe('radiogroup');
    const flyBtn = section.querySelector<HTMLButtonElement>('button[data-craft-tier="flycycle"]');
    expect(shipBtn?.getAttribute('role')).toBe('radio');
    expect(shipBtn?.hasAttribute('aria-pressed')).toBe(false);
    expect(shipBtn?.getAttribute('aria-checked')).toBe('true');
    expect(shipBtn?.tabIndex).toBe(0);
    expect(flyBtn?.tabIndex).toBe(-1);
    shipBtn?.focus();
    shipBtn?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(flyBtn);
    expect(setCraftTierCalls).toEqual(['ship', 'flycycle']);
  });

  it('cycles tiers via KeyG while honoring typing, modifier, dialog, and clean-view guards', () => {
    const calls: string[] = [];
    const { ui, panel } = mountFake({
      initial: fakeState({ craft: defaultCraftTelemetry('none', false) }),
      setCraftTier: (tier) => calls.push(tier),
    });
    ui.flush();

    // Typing input must not cycle tiers.
    const input = document.createElement('input');
    input.type = 'text';
    document.body.append(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    expect(calls).toEqual([]);
    input.remove();

    // Modifier must not cycle tiers.
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyG', ctrlKey: true, bubbles: true }),
    );
    expect(calls).toEqual([]);

    // Open modal dialog blocks hotkey.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    expect(calls).toEqual([]);
    dlg.remove();

    // Clean view (H) blocks hotkey; restoring allows cycling cleanly.
    ui.toggleCleanView?.(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    expect(calls).toEqual([]);
    ui.toggleCleanView?.(false);

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    ui.flush();
    expect(calls).toEqual(['suit', 'flycycle']);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    ui.flush();
    const foot = panel('craft').querySelector<HTMLButtonElement>('[data-craft-tier="none"]');
    expect(foot).toBeTruthy();
    for (const phase of ['climb', 'coast', 'reentry']) {
      document.dispatchEvent(
        new CustomEvent('arcward:chord-drive', { detail: { active: true, phase } }),
      );
      foot?.click();
      expect(calls).toEqual(['suit', 'flycycle', 'ship']);
    }
    document.dispatchEvent(new CustomEvent('arcward:chord-drive', { detail: { active: false } }));
    expect(foot?.disabled).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    ui.flush();
    expect(calls).toEqual(['suit', 'flycycle', 'ship', 'none']);
  });

  it('meets 200% text scaling, touch targets (>=24px), and fast panel render budget', async () => {
    const { root, panel, ui } = mountFake({
      initial: fakeState({ craft: craftSample({ boostActive: true }) }),
      setCraftTier: () => {},
      setCraftReducedMotion: () => {},
    });
    const uiHost = root.querySelector<HTMLElement>('.aw-ui');
    uiHost?.style.setProperty('--aw-scale', '2');
    const section = panel('craft');
    const r = section.getBoundingClientRect();
    expect(r.width).toBeGreaterThan(100);
    expect(section.scrollWidth <= section.clientWidth + 2).toBe(true);

    for (const btn of section.querySelectorAll<HTMLButtonElement>('button')) {
      const br = btn.getBoundingClientRect();
      expect(br.width).toBeGreaterThanOrEqual(24);
      expect(br.height).toBeGreaterThanOrEqual(24);
    }

    // Budget: < 0.2 ms/panel (10x CI threshold = 2.0 ms per AGENTS.md Rule 9).
    const n = 20;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          ui.update({
            craft: craftSample({ speedMps: 30 + i, energy: (i % 10) / 10 }),
          });
          ui.flush();
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawMs = m.ms / n;
    const normMs = m.normalisedMs / n;
    console.info(
      `craft panel render: raw=${rawMs.toFixed(3)} ms, norm=${normMs.toFixed(3)} ms (runner ${m.runnerFactor.toFixed(2)}x, budget 0.200 ms)`,
    );
    expect(normMs).toBeLessThan(2.0);
  });

  it('maintains WCAG AA text contrast (>= 4.5:1) over white and black skies across scrim bounds', () => {
    const { root, panel, ui } = mountFake({
      initial: fakeState({ craft: craftSample({ boostActive: true }) }),
      setCraftTier: () => {},
      setCraftReducedMotion: () => {},
    });
    const parse = (css: string) => {
      const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/.exec(css);
      if (!m) throw new Error(`bad color: ${css}`);
      return {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: m[4] === undefined ? 1 : Number(m[4]),
      };
    };
    const lum = (c: { r: number; g: number; b: number }) => {
      const lin = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    };
    const ratio = (
      a: { r: number; g: number; b: number },
      b: { r: number; g: number; b: number },
    ) => {
      const la = lum(a);
      const lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };

    const section = panel('craft');
    const dimLabel = section.querySelector<HTMLElement>('.aw-craft-k') as HTMLElement;
    const valText = section.querySelector<HTMLElement>('.aw-craft-v') as HTMLElement;
    for (const sceneLuminance of [0, 1]) {
      ui.update({ sceneLuminance });
      ui.flush();
      const panelBg = parse(getComputedStyle(section).backgroundColor);
      for (const backdrop of [
        { r: 255, g: 255, b: 255 },
        { r: 0, g: 0, b: 0 },
      ]) {
        const effBg = {
          r: panelBg.r * panelBg.a + backdrop.r * (1 - panelBg.a),
          g: panelBg.g * panelBg.a + backdrop.g * (1 - panelBg.a),
          b: panelBg.b * panelBg.a + backdrop.b * (1 - panelBg.a),
        };
        expect(ratio(parse(getComputedStyle(valText).color), effBg)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(parse(getComputedStyle(dimLabel).color), effBg)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(root.querySelector('[data-panel="craft"]')).not.toBeNull();
  });

  it('keeps top/bottom corner stacks separated on 1280x720 and collapses flight instruments on Foot (#831)', () => {
    const { root, panel, ui } = mountFake({
      initial: fakeState({ craft: defaultCraftTelemetry('none', false) }),
      setCraftTier: () => {},
      setCraftReducedMotion: () => {},
    });
    ui.flush();

    const section = panel('craft');
    const instruments = section.querySelector<HTMLElement>('.aw-craft-instruments');
    expect(instruments?.hidden).toBe(true);

    const tl = root.querySelector<HTMLElement>('.aw-top-left')?.getBoundingClientRect();
    const bl = root.querySelector<HTMLElement>('.aw-bottom-left')?.getBoundingClientRect();
    const tr = root.querySelector<HTMLElement>('.aw-top-right')?.getBoundingClientRect();
    const br = root.querySelector<HTMLElement>('.aw-bottom-right')?.getBoundingClientRect();
    expect(tl && bl && tr && br).toBeTruthy();
    if (!tl || !bl || !tr || !br) return;
    expect(tl.bottom).toBeLessThan(bl.top - 12);
    expect(tr.bottom).toBeLessThan(br.top - 12);

    ui.update({ craft: craftSample({ tier: 'ship', mounted: true }) });
    ui.flush();
    expect(instruments?.hidden).toBe(false);

    const tlShip = root.querySelector<HTMLElement>('.aw-top-left')?.getBoundingClientRect();
    const blShip = root.querySelector<HTMLElement>('.aw-bottom-left')?.getBoundingClientRect();
    const trShip = root.querySelector<HTMLElement>('.aw-top-right')?.getBoundingClientRect();
    const brShip = root.querySelector<HTMLElement>('.aw-bottom-right')?.getBoundingClientRect();
    expect(tlShip && blShip && trShip && brShip).toBeTruthy();
    if (!tlShip || !blShip || !trShip || !brShip) return;
    expect(tlShip.bottom).toBeLessThan(blShip.top - 12);
    expect(trShip.bottom).toBeLessThan(brShip.top - 12);
  });

  it('includes forced-colors boost meter styling and ignores clicks after destroy (#1040)', () => {
    const tierCalls: string[] = [];
    const { panel, ui } = mountFake({
      initial: fakeState({ craft: craftSample() }),
      setCraftTier: (t) => tierCalls.push(t),
    });
    const section = panel('craft');
    const styleText = section.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('forced-colors: active');
    expect(styleText).toContain('.aw-craft-fill');

    const shipBtn = section.querySelector<HTMLButtonElement>('button[data-craft-tier="ship"]');
    ui.destroy();
    shipBtn?.click();
    expect(tierCalls).toEqual([]);
  });
});
