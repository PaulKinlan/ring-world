// Real Chromium DOM, privacy-consent, retry, form & accessibility test for `?flags=shared-directory`.
import { ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachSharedDirectory, type SharedDirectoryController } from './boot.ts';
import { JOIN_WORLD_FLAGS, SHARED_DIRECTORY_FLAG, SHARED_DIRECTORY_HOTKEY_CODE } from './model.ts';

const active: SharedDirectoryController[] = [];

afterEach(() => {
  while (active.length > 0) active.pop()?.stop();
  document.querySelectorAll('.aw-ui').forEach((el) => {
    el.remove();
  });
});

function makeApp(): App {
  return {
    spec: ringSpecFromSeed(77n, 'small').spec,
    flags: [SHARED_DIRECTORY_FLAG],
    exitPointerLock: vi.fn(),
  } as unknown as App;
}

describe('shared-directory Chromium modal, privacy consent & teardown (?flags=shared-directory)', () => {
  it('enforces /r/ consent before fetching, renders cards + AI badge, handles 503 retry, custom world form, Escape, .aw-clean & stop()', async () => {
    let callCount = 0;
    const fetchFn = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          worlds: [
            {
              ringKey: 'solstice-bay',
              worldOpCount: 24,
              editOpCount: 9,
              regionCount: 3,
              lastActivityMs: 1_700_000_000_000,
              hasAgentActivity: true,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const navigated: string[] = [];
    const ctrl = attachSharedDirectory(makeApp(), {
      doc: document,
      win: window,
      pathname: '/r/private-ring',
      fetchFn,
      nowMs: () => 1_700_000_120_000,
      navigate: (url) => navigated.push(url),
    });
    active.push(ctrl);

    const host = document.querySelector<HTMLElement>('.aw-sd-host[data-panel="shared-directory"]');
    if (!host) throw new Error('expected shared-directory host');
    expect(document.getElementById('aw-shared-directory-styles')).not.toBeNull();
    expect(getComputedStyle(host).top).toBe('60px');
    const hostRect = host.getBoundingClientRect();
    expect(Math.abs((hostRect.left + hostRect.right) / 2 - window.innerWidth / 2)).toBeLessThan(2);
    expect(fetchFn).not.toHaveBeenCalled();

    // Open via Alt+Shift+7 -> still 0 network fetches on /r/ until user clicks Browse Live Worlds!
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: SHARED_DIRECTORY_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(ctrl.open).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();

    const browseBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Browse Live Worlds',
    );
    browseBtn?.click();
    await vi.waitFor(() => expect(ctrl.loadState).toBe('error'));

    // Click Retry -> succeeds and renders card with AI Explorers Active badge & safe Join World href.
    const retryBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Retry',
    );
    retryBtn?.click();
    await vi.waitFor(() => expect(ctrl.loadState).toBe('loaded'));
    expect(host.querySelector('.aw-sd-agent-badge')?.textContent).toBe('AI Explorers Active');
    const joinLink = host.querySelector<HTMLAnchorElement>('.aw-sd-join');
    expect(joinLink?.getAttribute('href')).toBe(`/w/solstice-bay?flags=${JOIN_WORLD_FLAGS}`);
    joinLink?.click();
    expect(navigated).toEqual([`/w/solstice-bay?flags=${JOIN_WORLD_FLAGS}`]);

    // Start a New Shared World form validates and navigates cleanly.
    const input = host.querySelector<HTMLInputElement>('.aw-sd-input');
    const form = host.querySelector<HTMLFormElement>('.aw-sd-form');
    if (!input || !form) throw new Error('expected new-world form');
    input.value = 'Emerald Arch';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(navigated.at(-1)).toBe(`/w/emerald-arch?flags=${JOIN_WORLD_FLAGS}`);

    // Capture-phase Escape closes modal cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(false);

    // Clean View hides host via CSS.
    const clean = document.createElement('div');
    clean.className = 'aw-ui aw-clean';
    document.body.appendChild(clean);
    expect(getComputedStyle(host).display).toBe('none');
    clean.remove();

    // Idempotent stop() removes DOM & ref-counted <style>.
    ctrl.stop();
    expect(document.querySelector('.aw-sd-host')).toBeNull();
    expect(document.getElementById('aw-shared-directory-styles')).toBeNull();
  });
});
