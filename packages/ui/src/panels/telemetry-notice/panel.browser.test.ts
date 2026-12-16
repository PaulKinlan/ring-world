import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mountUi } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import { fakeApi } from '../../testing.ts';
import telemetryNoticePanel, { TELEMETRY_DISMISSED_KEY } from './panel.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('telemetry-notice', () => {
  it('keeps the first disclosure compact and both actions reachable', async () => {
    const { root, panel, ui } = mountFake({
      telemetry: true,
      gpc: false,
      storage: memoryStorage(),
    });
    const notice = panel('telemetry-notice');
    try {
      for (const [width, height] of [
        [768, 432],
        [390, 844],
      ] as const) {
        await page.viewport(width, height);
        root.style.cssText = 'position:fixed;inset:0';
        ui.flush();
        const rect = notice.getBoundingClientRect();
        expect.soft(rect.height).toBeLessThanOrEqual(172);
        expect(rect.bottom).toBeLessThanOrEqual(height);
        expect(notice.textContent).toContain('Telemetry: On');
        for (const action of ['toggle', 'dismiss']) {
          const b = notice.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
          if (!b) throw Error(action);
          const r = b.getBoundingClientRect();
          expect.soft(r.height).toBeGreaterThanOrEqual(44);
          expect(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)).toBe(b);
        }
      }
      notice.style.fontSize = '200%';
      const optOut = notice.querySelector<HTMLButtonElement>('[data-action="toggle"]');
      if (!optOut) throw Error('missing opt out');
      optOut.focus();
      expect(document.activeElement).toBe(optOut);
      expect(notice.scrollWidth).toBeLessThanOrEqual(notice.clientWidth);
      const box = optOut.getBoundingClientRect();
      expect(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)).toBe(optOut);
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it('shows a non-blocking plain-language notice on first run with Got it and Turn off', () => {
    const storage = memoryStorage();
    const consentCalls: boolean[] = [];
    const { panel } = mountFake({
      telemetry: true,
      gpc: false,
      storage,
      setTelemetryConsent: (on) => consentCalls.push(on),
    });
    const el = panel('telemetry-notice');
    const card = el.querySelector<HTMLElement>('.aw-privacy-card');
    const trigger = el.querySelector<HTMLButtonElement>('button.aw-privacy-trigger');
    expect(card?.hidden).toBe(false);
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    expect(el.textContent).toContain('telemetry');
    expect(el.textContent).toContain('reloads');
    // One-click Turn off invokes the host consent callback with false.
    el.querySelector<HTMLButtonElement>('button[data-action="toggle"]')?.click();
    expect(consentCalls).toEqual([false]);
  });

  it('persists Got it dismissal while keeping a Privacy control reachable across reload to opt out', () => {
    const storage = memoryStorage();
    const consentCalls: boolean[] = [];
    const root1 = document.createElement('div');
    document.body.append(root1);
    const ui1 = mountUi(
      root1,
      fakeApi({
        telemetry: true,
        gpc: false,
        storage,
        setTelemetryConsent: (on) => consentCalls.push(on),
      }),
    );
    const el1 = root1.querySelector<HTMLElement>('[data-panel="telemetry-notice"]') as HTMLElement;
    el1.querySelector<HTMLButtonElement>('button[data-action="dismiss"]')?.click();
    expect(storage.getItem(TELEMETRY_DISMISSED_KEY)).toBe('1');
    expect(el1.querySelector<HTMLElement>('.aw-privacy-card')?.hidden).toBe(true);
    const trigger1 = el1.querySelector<HTMLButtonElement>('button.aw-privacy-trigger');
    expect(trigger1?.hidden).toBe(false);
    expect(trigger1?.getAttribute('aria-expanded')).toBe('false');
    ui1.destroy();
    root1.remove();

    // Simulate a full page reload sharing persisted storage.
    const root2 = document.createElement('div');
    document.body.append(root2);
    const ui2 = mountUi(
      root2,
      fakeApi({
        telemetry: true,
        gpc: false,
        storage,
        setTelemetryConsent: (on) => consentCalls.push(on),
      }),
    );
    const el2 = root2.querySelector<HTMLElement>('[data-panel="telemetry-notice"]') as HTMLElement;
    const card2 = el2.querySelector<HTMLElement>('.aw-privacy-card') as HTMLElement;
    const trigger2 = el2.querySelector<HTMLButtonElement>(
      'button.aw-privacy-trigger',
    ) as HTMLButtonElement;
    // Banner stays dismissed on reload, but the persistent Privacy trigger remains reachable.
    expect(card2.hidden).toBe(true);
    expect(trigger2.hidden).toBe(false);
    expect(trigger2.tabIndex).toBeGreaterThanOrEqual(0);

    // Reopen privacy controls after reload, verify Escape closes them, reopen and opt out.
    trigger2.focus();
    trigger2.click();
    expect(card2.hidden).toBe(false);
    expect(trigger2.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(el2.querySelector('[data-action="toggle"]'));
    expect(card2.textContent).toContain('browser crash reporting');
    expect(card2.textContent).toContain('fast and stable');
    expect(trigger2.getClientRects()).toHaveLength(0);
    trigger2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(card2.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger2);
    trigger2.click();
    expect(card2.hidden).toBe(false);
    el2.querySelector<HTMLButtonElement>('button[data-action="toggle"]')?.click();
    expect(consentCalls).toEqual([false]);
    ui2.destroy();
    root2.remove();
  });

  it('respects Global Privacy Control and allows turning telemetry back on when manually opted out', () => {
    const gpcStorage = memoryStorage();
    const { panel: panelGpc } = mountFake({ telemetry: false, gpc: true, storage: gpcStorage });
    const gpcEl = panelGpc('telemetry-notice');
    // Under GPC, does not nag with an open first-run banner.
    expect(gpcEl.querySelector<HTMLElement>('.aw-privacy-card')?.hidden).toBe(true);
    gpcEl.querySelector<HTMLButtonElement>('button.aw-privacy-trigger')?.click();
    expect(gpcEl.textContent).toContain('Global Privacy Control');
    expect(gpcEl.querySelector('button[data-action="toggle"]')).toBeNull();

    // When manually opted out without GPC, reopening Privacy offers Turn on.
    const calls: boolean[] = [];
    const { panel: panelOff } = mountFake({
      telemetry: false,
      gpc: false,
      storage: memoryStorage(),
      setTelemetryConsent: (on) => calls.push(on),
    });
    const offEl = panelOff('telemetry-notice');
    expect(offEl.querySelector<HTMLElement>('.aw-privacy-card')?.hidden).toBe(true);
    offEl.querySelector<HTMLButtonElement>('button.aw-privacy-trigger')?.click();
    const toggle = offEl.querySelector<HTMLButtonElement>('button[data-action="toggle"]');
    expect(toggle?.textContent).toBe('Turn on');
    toggle?.click();
    expect(calls).toEqual([true]);
  });

  it('persists URL telemetry override before reload on default path when cookies are blocked', () => {
    const prevHref = `${location.pathname}${location.search}${location.hash}`;
    const cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => '',
      set: () => {},
    });
    try {
      // Blocked cookies + conflicting ?telemetry=on -> Turn off sets ?telemetry=off before reload.
      history.replaceState(history.state, '', `${location.pathname}?telemetry=on`);
      let searchAtReload = '';
      const { panel } = mountFake({
        telemetry: true,
        gpc: false,
        storage: memoryStorage(),
        reload: () => {
          searchAtReload = location.search;
        },
      });
      panel('telemetry-notice')
        .querySelector<HTMLButtonElement>('button[data-action="toggle"]')
        ?.click();
      expect(new URLSearchParams(searchAtReload).get('telemetry')).toBe('off');

      // Blocked cookies + retained ?telemetry=off -> Turn on drops telemetry param before reload.
      history.replaceState(history.state, '', `${location.pathname}?telemetry=off`);
      let searchAfterOn = 'unchanged';
      const { panel: panel2 } = mountFake({
        telemetry: false,
        gpc: false,
        storage: memoryStorage(),
        reload: () => {
          searchAfterOn = location.search;
        },
      });
      const el2 = panel2('telemetry-notice');
      el2.querySelector<HTMLButtonElement>('button.aw-privacy-trigger')?.click();
      el2.querySelector<HTMLButtonElement>('button[data-action="toggle"]')?.click();
      expect(new URLSearchParams(searchAfterOn).has('telemetry')).toBe(false);
    } finally {
      history.replaceState(history.state, '', prevHref);
      if (cookieDesc) Object.defineProperty(document, 'cookie', cookieDesc);
      else delete (document as { cookie?: string }).cookie;
    }
  });

  it('survives throwing custom storage and replaceState errors and removes keydown listener on destroy', () => {
    const throwingStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    const reload = vi.fn();
    const prevHref = `${location.pathname}${location.search}${location.hash}`;
    const cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    const replaceSpy = vi.spyOn(history, 'replaceState').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => '',
      set: () => {},
    });
    try {
      const { panel } = mountFake({
        telemetry: true,
        gpc: false,
        storage: throwingStorage,
        reload,
      });
      const el = panel('telemetry-notice');
      expect(el.querySelector<HTMLElement>('.aw-privacy-card')?.hidden).toBe(false);
      // Clicking Turn off still calls api.reload() even when both storage.setItem and history.replaceState throw.
      el.querySelector<HTMLButtonElement>('button[data-action="toggle"]')?.click();
      expect(reload).toHaveBeenCalledTimes(1);

      // Even when document.cookie itself throws SecurityError on read, toggling does not throw.
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => {
          throw new DOMException('cookie blocked', 'SecurityError');
        },
        set: () => {},
      });
      const reload2 = vi.fn();
      const { panel: pCookie } = mountFake({
        telemetry: true,
        gpc: false,
        storage: throwingStorage,
        reload: reload2,
      });
      expect(() =>
        pCookie('telemetry-notice')
          .querySelector<HTMLButtonElement>('button[data-action="toggle"]')
          ?.click(),
      ).not.toThrow();
      expect(reload2).toHaveBeenCalledTimes(1);
    } finally {
      replaceSpy.mockRestore();
      history.replaceState(history.state, '', prevHref);
      if (cookieDesc) Object.defineProperty(document, 'cookie', cookieDesc);
      else delete (document as { cookie?: string }).cookie;
    }

    // destroy() removes the el keydown listener so Escape no longer mutates the panel.
    const host = document.createElement('div');
    document.body.append(host);
    try {
      const inst = telemetryNoticePanel.mount({
        el: host,
        api: fakeApi({
          telemetry: true,
          gpc: false,
          storage: memoryStorage(),
        }),
        state: {
          ring: {
            name: 'r',
            ringClass: 'c',
            radiusM: 1e6,
            widthM: 1e4,
            dayLengthS: 86_400,
            gravityG: 1,
          },
          address: { ring: 'r', overrides: {}, flags: [] },
          dayFraction: 0.25,
          timeScale: 1,
          mode: 'walk',
          survey: null,
        },
        toast() {},
        invalidate() {},
        set() {},
      });
      const card = host.querySelector<HTMLElement>('.aw-privacy-card');
      expect(card?.hidden).toBe(false);
      inst.destroy?.();
      host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(card?.hidden).toBe(false);
    } finally {
      host.remove();
    }
  });
});
