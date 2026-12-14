import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App, LiveViewPose } from '../app.ts';
import { attachSharedEdits } from './boot.ts';
import { SHARED_EDITS_OP_EVENT } from './types.ts';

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

function makeFakeApp(): App {
  const live: LiveViewPose = {
    tick: 1,
    pos: { ts0: 0, s: 96, u: 32, h: 8 },
    look: [0, 0],
  };
  return {
    spec: {
      gen: '1',
      name: 'amber-arch',
      seed: 0x42n,
      ringClass: 'bishop',
      radiusM: 41_721,
      widthM: 64_000,
      circumferenceM: 262_144,
      rimWallHeightM: 64_000,
      gravityG: 1,
      spinMps: 1000,
      rotationS: 1000,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 1, 1],
        angularRadiusRad: 0.0046,
      },
      light: {
        kind: 'squares',
        plates: { count: 8, plateRadiusM: 1e6, angularLength: 0.25, periodS: 86_400, phase: 0 },
      },
      oceanFraction: 0.4,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      condition: 'pristine',
    } as RingSpec,
    readLiveView: () => live,
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('shared-edits HUD (browser)', () => {
  it('mounts WCAG pill & drawer, handles Alt+Shift+X, Escape, key isolation, rollback & clean teardown', async () => {
    await page.viewport(1440, 900);
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/edits')) {
        return new Response(
          JSON.stringify({ ok: false, code: 'protected_zone', error: 'spawn protected' }),
          { status: 403 },
        );
      }
      return new Response(JSON.stringify({ snapshot: null, ops: [], nextSeq: 0 }), { status: 200 });
    }) as unknown as typeof fetch;

    const copyText = vi.fn().mockResolvedValue(undefined);
    const ctrl = attachSharedEdits(makeFakeApp(), {
      pathname: '/w/amber-arch',
      origin: 'https://arcward.app',
      fetchFn,
      pollIntervalMs: 0,
      copyText,
    });

    const root = document.querySelector<HTMLElement>('[data-panel="shared-edits"]');
    const pill = root?.querySelector<HTMLButtonElement>('.aw-se-pill');
    const drawer = root?.querySelector<HTMLDivElement>('.aw-se-drawer');
    expect(root).toBeTruthy();
    expect(pill).toBeTruthy();
    expect(drawer?.hidden).toBe(true);

    // Docked centered below COMPASS clear of .aw-bottom-left TIME/Walk panels and bottom-right PRIVACY;
    // yields below O'Neill / first-light top-center bars when visible.
    const styleEl = document.head.querySelector('style[data-aw-shared-edits-style="1"]');
    expect(styleEl?.textContent).toContain('top: 60px;');
    expect(styleEl?.textContent).toContain('left: 50%;');
    expect(styleEl?.textContent).toContain('transform: translateX(-50%);');
    expect(getComputedStyle(root as HTMLElement).top).toBe('60px');

    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    oneillPill.style.position = 'fixed';
    oneillPill.style.top = '64px';
    oneillPill.style.left = '50%';
    oneillPill.style.transform = 'translateX(-50%)';
    oneillPill.style.width = '360px';
    oneillPill.style.height = '36px';
    document.body.appendChild(oneillPill);
    expect(getComputedStyle(root as HTMLElement).top).toBe('108px');
    expect((root as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      oneillPill.getBoundingClientRect().bottom,
    );

    const firstLight = document.createElement('div');
    firstLight.className = 'aw-first-light';
    firstLight.style.position = 'fixed';
    firstLight.style.top = '108px';
    firstLight.style.left = '50%';
    firstLight.style.transform = 'translateX(-50%)';
    firstLight.style.width = '360px';
    firstLight.style.height = '38px';
    document.body.appendChild(firstLight);
    // Double top-center yield (#3088): both `.aw-oneill-pill` AND `.aw-first-light` visible -> `top: 152px`, 0 px overlap.
    expect(getComputedStyle(root as HTMLElement).top).toBe('152px');
    expect((root as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      firstLight.getBoundingClientRect().bottom,
    );

    oneillPill.hidden = true;
    expect(getComputedStyle(root as HTMLElement).top).toBe('108px');
    oneillPill.remove();

    firstLight.hidden = true;
    expect(getComputedStyle(root as HTMLElement).top).toBe('60px');

    // Shared Directory top-center pill (.aw-sd-host, top: 60px) -> Shared Edits yields cleanly to 108px / 152px / 196px.
    const sdHost = document.createElement('div');
    sdHost.className = 'aw-sd-host';
    sdHost.style.position = 'fixed';
    sdHost.style.top = '60px';
    sdHost.style.left = '50%';
    sdHost.style.transform = 'translateX(-50%)';
    sdHost.style.width = '198px';
    sdHost.style.height = '36px';
    document.body.appendChild(sdHost);
    expect(getComputedStyle(root as HTMLElement).top).toBe('108px');
    expect((root as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      sdHost.getBoundingClientRect().bottom,
    );

    // O'Neill + Shared Directory (2 active above) -> Shared Edits yields to 152px, 0 px overlap.
    oneillPill.hidden = false;
    document.body.appendChild(oneillPill);
    sdHost.style.top = '108px';
    expect(getComputedStyle(root as HTMLElement).top).toBe('152px');
    expect((root as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      sdHost.getBoundingClientRect().bottom,
    );

    // O'Neill + First Light + Shared Directory (3 active above) -> Shared Edits yields to 196px, 0 px overlap.
    firstLight.hidden = false;
    sdHost.style.top = '152px';
    expect(getComputedStyle(root as HTMLElement).top).toBe('196px');
    expect((root as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      sdHost.getBoundingClientRect().bottom,
    );

    sdHost.remove();
    oneillPill.remove();
    firstLight.remove();
    expect(getComputedStyle(root as HTMLElement).top).toBe('60px');

    // Alt+Shift+X opens drawer; bare KeyX is ignored
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', bubbles: true }));
    expect(drawer?.hidden).toBe(true);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyX', altKey: true, shiftKey: true, bubbles: true }),
    );
    expect(ctrl.open).toBe(true);
    expect(drawer?.hidden).toBe(false);

    const actions = () =>
      Array.from(
        drawer?.querySelectorAll('.aw-se-actions button:not([hidden])') ?? [],
        (el) => el.textContent,
      );
    expect(actions()).not.toContain('Undo Last');
    expect(actions()).not.toContain('Rollback My Edits');
    expect(actions()).not.toContain('Undo Last Local Edit');
    expect(actions()).not.toContain('Clear My Local Edits');
    expect(drawer?.textContent).toContain('Filters only affect your view');
    expect(drawer?.textContent).toContain('Only moderators can roll back shared edits');

    // WASD inside drawer stops bubbling; Escape closes drawer cleanly
    let leakedW = false;
    const onWinKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyW') leakedW = true;
    };
    window.addEventListener('keydown', onWinKey);
    drawer?.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
    expect(leakedW).toBe(false);
    window.removeEventListener('keydown', onWinKey);

    drawer?.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(false);
    expect(drawer?.hidden).toBe(true);

    // Submitting via CustomEvent triggers 403 protected-zone rollback & shows polite notice
    document.dispatchEvent(
      new CustomEvent(SHARED_EDITS_OP_EVENT, {
        detail: {
          kind: 'dig',
          action: 'carve',
          entityId: 'dig-1',
          payload: { pos: { ts0: 0, s: 96, u: 32, h: 8 }, radiusM: 1.2 },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    const notice = root?.querySelector('.aw-se-notice')?.textContent ?? '';
    expect(notice).toContain('protected 35 m');

    // v2 Attribution filter bar (All / AI Agents / Humans) + badges + WCAG 2.2 AA contrast
    ctrl.setOpen(true);
    ctrl.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'agent-cairn',
      authorId: 'agent:claude:scout',
      authorKind: 'agent',
      payload: {
        pos: { ts0: 0, s: 120, u: 10, h: 8 },
        partKind: 'beacon-mount',
        material: 'stone',
        yawDeg: 0,
      },
    });
    ctrl.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'human-wall',
      authorId: 'explorer-paul',
      authorKind: 'human',
      payload: {
        pos: { ts0: 0, s: 140, u: 10, h: 8 },
        partKind: 'wall',
        material: 'timber',
        yawDeg: 0,
      },
    });
    const filterAll = drawer?.querySelector<HTMLButtonElement>('button[data-filter="all"]');
    const filterAgent = drawer?.querySelector<HTMLButtonElement>('button[data-filter="agent"]');
    const filterHuman = drawer?.querySelector<HTMLButtonElement>('button[data-filter="human"]');
    const filterCount = drawer?.querySelector<HTMLElement>('[data-se-filter-count]');
    expect(filterAll?.getAttribute('aria-pressed')).toBe('true');
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(2);
    expect(filterCount?.textContent).toContain('1 AI · 1 Explorer');

    filterAgent?.click();
    expect(ctrl.getFilter()).toBe('agent');
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(1);
    const agentBadge = drawer?.querySelector<HTMLElement>('.aw-se-author-badge--agent');
    expect(agentBadge?.textContent).toBe('AI Agent');
    if (agentBadge) {
      const st = getComputedStyle(agentBadge);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    filterHuman?.click();
    expect(ctrl.getFilter()).toBe('human');
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(1);
    const humanBadge = drawer?.querySelector<HTMLElement>('.aw-se-author-badge--human');
    expect(humanBadge?.textContent).toBe('Explorer');
    if (humanBadge) {
      const st = getComputedStyle(humanBadge);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    if (filterHuman) {
      const st = getComputedStyle(filterHuman);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // v3 Category filter chips (`All | Pins | Notes | Routes`), searchbox + empty/clear & 1-click Copy Summary
    filterAll?.click();
    ctrl.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'route-ridge-path',
      authorId: 'explorer-paul',
      authorKind: 'human',
      payload: { pos: { ts0: 0, s: 160, u: 12, h: 8 }, radiusM: 1.5, strength: 1 },
    });

    const catPins = drawer?.querySelector<HTMLButtonElement>('button[data-category="pins"]');
    const catNotes = drawer?.querySelector<HTMLButtonElement>('button[data-category="notes"]');
    const catRoutes = drawer?.querySelector<HTMLButtonElement>('button[data-category="routes"]');
    const catAll = drawer?.querySelector<HTMLButtonElement>('button[data-category="all"]');
    const searchInput = drawer?.querySelector<HTMLInputElement>('input.aw-se-search');
    const searchClear = drawer?.querySelector<HTMLButtonElement>(
      'button[data-action="clear-search"]',
    );
    const emptyMsg = drawer?.querySelector<HTMLElement>('[data-se-empty="true"]');
    expect(searchInput?.getAttribute('role')).toBe('searchbox');
    expect(emptyMsg?.hidden).toBe(true);
    expect(searchClear?.hidden).toBe(true);

    catPins?.click();
    expect(ctrl.getCategoryFilter()).toBe('pins');
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(1);
    catNotes?.click();
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(1);
    catRoutes?.click();
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(1);
    catAll?.click();
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(3);

    if (searchInput) {
      const sSt = getComputedStyle(searchInput);
      expect(contrastRatio(sSt.color, sSt.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      searchInput.value = 'cairn';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(searchClear?.hidden).toBe(false);
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(1);

    if (searchInput) {
      searchInput.value = 'zzz-missing';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(emptyMsg?.hidden).toBe(false);
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(0);

    searchClear?.click();
    expect(searchInput?.value).toBe('');
    expect(emptyMsg?.hidden).toBe(true);
    expect(drawer?.querySelectorAll('.aw-se-feed-item').length).toBe(3);

    const copyBtn = drawer?.querySelector<HTMLButtonElement>('button[data-action="copy-summary"]');
    const copyStatus = drawer?.querySelector<HTMLElement>('[data-se-copy-status]');
    expect(copyBtn).not.toBeNull();
    expect(copyStatus?.getAttribute('aria-live')).toBe('polite');
    if (copyBtn) {
      const cSt = getComputedStyle(copyBtn);
      expect(contrastRatio(cSt.color, cSt.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      copyBtn.click();
    }
    await vi.waitFor(() => {
      expect(copyText).toHaveBeenCalledTimes(1);
      expect(copyStatus?.textContent).toContain('Copied shared edits summary.');
    });
    expect(copyText.mock.calls[0]?.[0]).toContain('1 Pins · 1 Notes · 1 Routes');

    // Live /w/ region-handoff & rollback telemetry surfaces cleanly inside .aw-se-drawer with WCAG 2.2 AA contrast
    const syncStatusEl = drawer?.querySelector<HTMLElement>('[data-se-sync-status="1"]');
    expect(syncStatusEl?.hidden).toBe(true);
    document.dispatchEvent(
      new CustomEvent('arcward:shared-world-sync', {
        bubbles: true,
        detail: {
          active: true,
          sharedMode: true,
          ringKey: 'amber-hollow',
          region: { rs: 3, ru: -1 },
          activeRegions: [
            { rs: 2, ru: -1 },
            { rs: 3, ru: -1 },
          ],
          handoffCount: 1,
          retryCount: 0,
          rejectedCount: 0,
          evictedCount: 0,
          online: true,
          lastError: null,
        },
      }),
    );
    expect(syncStatusEl?.hidden).toBe(false);
    expect(syncStatusEl?.textContent).toContain('Region (3, -1)');
    expect(syncStatusEl?.textContent).toContain('2 active');
    expect(syncStatusEl?.textContent).toContain('1 handoff');
    expect(drawer?.querySelector('.aw-se-notice')?.textContent).toContain(
      'Region handoff #1 -> region (3, -1)',
    );
    if (syncStatusEl) {
      const syncSt = getComputedStyle(syncStatusEl);
      expect(contrastRatio(syncSt.color, syncSt.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    document.dispatchEvent(
      new CustomEvent('arcward:shared-world-sync', {
        bubbles: true,
        detail: {
          active: true,
          sharedMode: true,
          ringKey: 'amber-hollow',
          region: { rs: 3, ru: -1 },
          activeRegions: [
            { rs: 2, ru: -1 },
            { rs: 3, ru: -1 },
          ],
          handoffCount: 1,
          retryCount: 1,
          rejectedCount: 1,
          evictedCount: 1,
          online: true,
          lastError: null,
        },
      }),
    );
    expect(syncStatusEl?.getAttribute('data-sync-alert')).toBe('1');
    expect(syncStatusEl?.textContent).toContain('1 rollback');
    expect(syncStatusEl?.textContent).not.toContain('2 rollbacks');
    expect(drawer?.querySelector('.aw-se-notice')?.textContent).toContain(
      'Sync rolled back 1 optimistic edit',
    );
    if (syncStatusEl) {
      const alertSt = getComputedStyle(syncStatusEl);
      expect(contrastRatio(alertSt.color, alertSt.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Forced Colors Mode CSSOM covers (0,2,0) :hover:not(:disabled)/:disabled/:focus-visible, ButtonFace/Highlight/GrayText.
    const seStyle = document.querySelector<HTMLStyleElement>('style[data-aw-shared-edits-style]');
    expect(seStyle?.sheet).not.toBeNull();
    const fcRule = Array.from(seStyle?.sheet?.cssRules ?? []).find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(fcRule).toBeDefined();
    const fcCss = (fcRule?.cssText ?? '').toLowerCase();
    expect(fcCss).toContain('.aw-se-pill:hover');
    expect(fcCss).toContain('.aw-se-btn:hover');
    expect(fcCss).toContain('.aw-se-copy-btn:hover');
    expect(fcCss).toContain('.aw-se-filter-btn:hover');
    expect(fcCss).toContain('.aw-se-btn:disabled');
    expect(fcCss).toContain(':focus-visible');
    expect(fcCss).toContain('buttonface');
    expect(fcCss).toContain('buttontext');
    expect(fcCss).toContain('highlight');
    expect(fcCss).toContain('graytext');
    expect(fcCss).not.toContain('!important');

    // Clean teardown removes root & ref-counted <style>
    ctrl.client.setRing('solo', 262_144, false);
    expect(actions()).toContain('Undo Last Local Edit');
    expect(actions()).toContain('Clear My Local Edits');
    ctrl.client.setRing('shared', 262_144, true);
    expect(actions()).not.toContain('Undo Last Local Edit');
    expect(actions()).not.toContain('Clear My Local Edits');
    ctrl.stop();
    expect(document.querySelector('[data-panel="shared-edits"]')).toBeNull();
    expect(document.querySelector('style[data-aw-shared-edits-style]')).toBeNull();

    // O'Neill Option B cylinder blocks placement on glass Window Strip (even 6 & odd 3) and announces via aria-live
    const cylApp = makeFakeApp();
    (cylApp.spec as { ends?: 'caps'; bands?: number; circumferenceM: number }).ends = 'caps';
    (cylApp.spec as { ends?: 'caps'; bands?: number; circumferenceM: number }).bands = 3;
    (cylApp.spec as { ends?: 'caps'; bands?: number; circumferenceM: number }).circumferenceM =
      20_480;
    const cylCtrl = attachSharedEdits(cylApp, {
      pathname: '/r/island-three',
      pollIntervalMs: 0,
    });
    const winBlock = cylCtrl.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'blocked-cairn',
      payload: {
        pos: { ts0: 0, s: 4_500, u: 0, h: 5 },
        partKind: 'beacon-mount',
        material: 'stone',
        yawDeg: 0,
      },
    });
    expect(winBlock.ok).toBe(false);
    expect(document.querySelector('.aw-se-notice')?.textContent).toContain('Window Strip 1/3');
    cylCtrl.stop();

    // Live-Presence (.aw-live-presence) & defaulted oneill-banded-v1 (omitted bands) checks
    const livePresence = document.createElement('div');
    livePresence.className = 'aw-live-presence';
    livePresence.style.position = 'fixed';
    livePresence.style.top = '60px';
    livePresence.style.left = '50%';
    livePresence.style.transform = 'translateX(-50%)';
    livePresence.style.width = '180px';
    livePresence.style.height = '36px';
    document.body.appendChild(livePresence);

    const bandedApp = makeFakeApp();
    (
      bandedApp.spec as {
        ends?: 'caps';
        bands?: number;
        generator?: string;
        circumferenceM: number;
      }
    ).ends = 'caps';
    (bandedApp.spec as { bands?: number }).bands = undefined;
    (bandedApp.spec as { generator?: string }).generator = ' ONEILL-BANDED-V1 ';
    (bandedApp.spec as { circumferenceM: number }).circumferenceM = 20_480;

    const liveCtrl = attachSharedEdits(bandedApp, {
      pathname: '/w/island-three-banded',
      pollIntervalMs: 0,
    });
    const liveRoot = document.querySelector<HTMLElement>('[data-panel="shared-edits"]');
    expect(liveRoot).toBeTruthy();
    expect(getComputedStyle(liveRoot as HTMLElement).top).toBe('108px');
    expect((liveRoot as HTMLElement).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      livePresence.getBoundingClientRect().bottom,
    );
    const defaultedWinBlock = liveCtrl.submitEdit({
      kind: 'dig',
      action: 'carve',
      entityId: 'blocked-default-band',
      payload: { pos: { ts0: 0, s: 4_500, u: 0, h: 5 }, radiusM: 1.0 },
    });
    expect(defaultedWinBlock.ok).toBe(false);
    expect(document.querySelector('.aw-se-notice')?.textContent).toContain('Window Strip 1/3');
    liveCtrl.stop();
    livePresence.remove();
  });
});
