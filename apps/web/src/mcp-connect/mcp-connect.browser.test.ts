import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import {
  attachMcpConnect,
  MCP_CONNECT_CSS,
  MCP_CONNECT_DIALOG_CLASS,
  MCP_CONNECT_STYLE_ID,
  MCP_CONNECT_TRIGGER_CLASS,
  type McpConnectHandle,
} from './boot.ts';
import {
  MCP_CONNECT_HOTKEY_CODE,
  MCP_PROMPT_DIRECTORY,
  MCP_RESOURCE_DIRECTORY,
  REMOTE_MCP_TOOL_NAMES,
  WEBMCP_TOOL_NAMES,
} from './model.ts';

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

describe('mcp-connect Chromium', () => {
  let activeHandle: McpConnectHandle | null = null;
  const extras: HTMLElement[] = [];

  afterEach(() => {
    activeHandle?.stop();
    activeHandle = null;
    while (extras.length > 0) extras.pop()?.remove();
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
  });

  it('opens on Alt+Shift+N, copies MCP config, Explorer prompt & v7 Circuit/Party commands, switches to /w/, passes WCAG AA at 1440x900, ignores input focus, closes on Escape/backdrop, and cleans up on stop', async () => {
    await page.viewport(1440, 900);
    const copied: string[] = [];
    const navigated: string[] = [];
    const exitPointerLock = vi.fn();

    const app = {
      spec: {
        name: 'amber-reach',
        ringClass: 'great',
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
      },
      flags: ['mcp-connect', 'webmcp'],
      readLiveView: () => ({
        tick: 10,
        pos: { ts0: 1, s: 42, u: -15, h: 20 },
        look: [0, 0] as const,
      }),
      exitPointerLock,
    } as unknown as App;

    activeHandle = attachMcpConnect(app, {
      fetchFn: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          status: 'ok',
          env: 'prod',
          commit: 'ecdebb60b86525779050b9d293c031ca3094b61f',
          shortCommit: 'ecdebb60',
          branch: 'main',
          builtAt: '2026-12-10T04:42:00Z',
        }),
      })) as unknown as typeof fetch,
      copyText: (text) => {
        copied.push(text);
        return true;
      },
      navigate: (url) => {
        navigated.push(url);
      },
    });

    const trigger = document.querySelector<HTMLButtonElement>(
      `button.${MCP_CONNECT_TRIGGER_CLASS}`,
    );
    const dialog = document.querySelector<HTMLDialogElement>(`dialog.${MCP_CONNECT_DIALOG_CLASS}`);
    expect(trigger).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(dialog?.open).toBe(false);

    // WCAG 2.2 AA contrast, top-center below-compass anchor (`top: 60px`), and 0 px overlap
    // against compass, wider bare-/ Share|Photo|Live|Saved bar (320 px), & PERFORMANCE at 1440x900.
    const compass = document.createElement('section');
    compass.className = 'aw-panel aw-p-compass';
    compass.setAttribute('data-panel', 'compass');
    compass.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:380px;height:40px;';
    document.body.appendChild(compass);
    extras.push(compass);

    const shareSaved = document.createElement('section');
    shareSaved.className = 'aw-panel aw-p-share';
    shareSaved.setAttribute('data-panel', 'share');
    shareSaved.style.cssText = 'position:fixed;top:12px;right:12px;width:320px;height:32px;';
    document.body.appendChild(shareSaved);
    extras.push(shareSaved);

    const perfHud = document.createElement('div');
    perfHud.style.cssText = 'position:fixed;top:56px;right:12px;width:270px;height:220px;';
    document.body.appendChild(perfHud);
    extras.push(perfHud);

    if (trigger) {
      const st = getComputedStyle(trigger);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      expect(st.top).toBe('60px');
      const trRect = trigger.getBoundingClientRect();
      expect(rectsOverlap(trRect, compass.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(trRect, shareSaved.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(trRect, perfHud.getBoundingClientRect())).toBe(false);
    }

    // Focused text input blocks Alt+Shift+N.
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    extras.push(input);
    input.focus();
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: MCP_CONNECT_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog?.open).toBe(false);
    input.blur();

    // Alt+Shift+N opens modal & exits pointer lock.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: MCP_CONNECT_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog?.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledOnce();

    // WCAG 2.2 AA contrast on primary CTA button and code block.
    const copyPromptBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-action="copy-prompt"]',
    );
    expect(copyPromptBtn).toBeTruthy();
    if (copyPromptBtn) {
      const st = getComputedStyle(copyPromptBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    const codeEl = dialog?.querySelector<HTMLElement>('pre.aw-mcpc-code');
    expect(codeEl?.textContent).toContain('/mcp');
    if (codeEl) {
      const st = getComputedStyle(codeEl);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Copy MCP Config & Copy Explorer Prompt buttons work and announce live status.
    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-config"]')?.click();
    await Promise.resolve();
    expect(copied[0]).toContain('"mcpServers"');
    expect(dialog?.querySelector('.aw-mcpc-status')?.textContent).toContain('MCP server JSON');

    copyPromptBtn?.click();
    await Promise.resolve();
    expect(copied[1]).toContain('amber-reach');
    expect(copied[1]).toContain('s = 106 m, u = -15 m');

    // Remote MCP v9 (20 tools), WebMCP v10 (21 tools) & native MCP 2025-03-26 resources (7) / prompts (5) directories are rendered in full.
    const remoteChips = dialog?.querySelectorAll('[data-tool-dir="remote-mcp"] .aw-mcpc-tool');
    const webMcpChips = dialog?.querySelectorAll('[data-tool-dir="webmcp"] .aw-mcpc-tool');
    const resCards = dialog?.querySelectorAll('[data-mcp-dir="resources"] .aw-mcpc-rp-card');
    const promptCards = dialog?.querySelectorAll('[data-mcp-dir="prompts"] .aw-mcpc-rp-card');
    expect(remoteChips?.length).toBe(20);
    expect(remoteChips?.length).toBe(REMOTE_MCP_TOOL_NAMES.length);
    expect(webMcpChips?.length).toBe(21);
    expect(webMcpChips?.length).toBe(WEBMCP_TOOL_NAMES.length);
    expect(dialog?.textContent).toContain('arcward_get_session_capabilities');
    await vi.waitFor(() => {
      expect(dialog?.querySelector('[data-hosted-health]')?.textContent).toContain('ecdebb60');
    });
    expect(resCards?.length).toBe(7);
    expect(resCards?.length).toBe(MCP_RESOURCE_DIRECTORY.length);
    expect(promptCards?.length).toBe(5);
    expect(promptCards?.length).toBe(MCP_PROMPT_DIRECTORY.length);
    expect(dialog?.textContent).toContain('list_world_activity');
    expect(dialog?.textContent).toContain('compare_world_generators');
    expect(dialog?.textContent).toContain('plan_scenic_circuit');
    expect(dialog?.textContent).toContain('find_landmark_vista');
    expect(dialog?.textContent).toContain('plan_orbital_launch');
    expect(dialog?.textContent).toContain('list_active_shared_worlds');
    expect(dialog?.textContent).toContain('arcward_navigate_habitat');
    expect(dialog?.textContent).toContain('arcward_compare_generators');
    expect(dialog?.textContent).toContain('arcward_get_expedition_brief');
    expect(dialog?.textContent).toContain('arcward_plan_scenic_circuit');
    expect(dialog?.textContent).toContain('arcward_find_landmark_vista');
    expect(dialog?.textContent).toContain('arcward_get_terrain_profile');
    expect(dialog?.textContent).toContain('arcward_plan_orbital_launch');
    expect(dialog?.textContent).toContain('arcward_get_transit_and_caves');
    expect(dialog?.textContent).toContain('arcward://world/{ringKey}/activity');
    expect(dialog?.textContent).toContain('arcward://world/{ringKey}/expedition-brief');
    expect(dialog?.textContent).toContain('arcward://world/{ringKey}/terrain-profile');
    expect(dialog?.textContent).toContain('arcward://world/{ringKey}/transit-and-caves');
    expect(dialog?.textContent).toContain('join-live-expedition');
    expect(dialog?.textContent).toContain('plan_multi_agent_expedition');

    // Option B 3L+3W live preview hint banner is visible & passes WCAG 2.2 AA contrast.
    const optionBHint = dialog?.querySelector<HTMLElement>('[data-option-b-hint]');
    expect(optionBHint).toBeTruthy();
    expect(optionBHint?.hidden).toBe(false);
    expect(optionBHint?.textContent).toContain('3L+3W');
    if (optionBHint) {
      const st = getComputedStyle(optionBHint);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // WCAG 2.2 AA contrast on Resources & Prompts directory card URI & text.
    const firstUri = dialog?.querySelector<HTMLElement>(
      '[data-mcp-dir="resources"] .aw-mcpc-rp-uri',
    );
    const firstCard = dialog?.querySelector<HTMLElement>(
      '[data-mcp-dir="resources"] .aw-mcpc-rp-card',
    );
    if (firstUri && firstCard) {
      expect(
        contrastRatio(
          getComputedStyle(firstUri).color,
          getComputedStyle(firstCard).backgroundColor,
        ),
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Standalone tools/mcp-explorer CLI snippets reflect active O'Neill Option B cylinder & copy cleanly.
    const exploreCliCode = dialog?.querySelector<HTMLElement>(
      '[data-cli-snippet="explore"] pre.aw-mcpc-code',
    );
    expect(exploreCliCode?.textContent).toContain('--ring amber-reach');
    expect(exploreCliCode?.textContent).toContain('--generator oneill-banded-v1');
    expect(exploreCliCode?.textContent).toContain('--ends caps --bands 6 --avoid-windows');
    if (exploreCliCode) {
      const st = getComputedStyle(exploreCliCode);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-explore"]')?.click();
    await Promise.resolve();
    expect(copied[2]).toContain('tools/mcp-explorer/src/cli.ts explore');
    expect(copied[2]).toContain('--ends caps --bands 6 --avoid-windows');
    expect(dialog?.querySelector('.aw-mcpc-status')?.textContent).toContain(
      'Autonomous Expedition + Beacon',
    );

    dialog
      ?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-habitat-profile"]')
      ?.click();
    await Promise.resolve();
    expect(copied[3]).toContain('habitat-profile');
    expect(copied[3]).toContain('--ends caps --bands 6');

    dialog
      ?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-resources-read"]')
      ?.click();
    await Promise.resolve();
    expect(copied[4]).toContain('resources --url');
    expect(copied[4]).toContain('arcward://world/amber-reach/profile');

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-prompts-get"]')?.click();
    await Promise.resolve();
    expect(copied[5]).toContain('prompts --url');
    expect(copied[5]).toContain('survey-oneill-cylinder');
    expect(copied[5]).toContain('--bands 6');

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-brief-uri"]')?.click();
    await Promise.resolve();
    expect(copied[6]).toBe('arcward://world/amber-reach/expedition-brief');
    expect(dialog?.querySelector('.aw-mcpc-status')?.textContent).toContain('Expedition Brief URI');

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-brief"]')?.click();
    await Promise.resolve();
    expect(copied[7]).toContain('cli.ts brief --url');
    expect(copied[7]).toContain('--ring amber-reach');

    dialog
      ?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-compare-live"]')
      ?.click();
    await Promise.resolve();
    expect(copied[8]).toContain('cli.ts compare-live --url');
    expect(copied[8]).toContain('--ends caps --bands 6');

    // 1-click Copy Circuit Command & v7 circuit/party CLI snippet cards work cleanly.
    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-circuit-cmd"]')?.click();
    await Promise.resolve();
    expect(copied[9]).toContain('cli.ts circuit --url');
    expect(copied[9]).toContain('--ring amber-reach');
    expect(copied[9]).toContain('--generator oneill-banded-v1');
    expect(copied[9]).toContain('--ends caps --bands 6');
    expect(dialog?.querySelector('.aw-mcpc-status')?.textContent).toContain(
      'Scenic Circuit Planner (MCP v7)',
    );

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-circuit"]')?.click();
    await Promise.resolve();
    expect(copied[10]).toBe(copied[9]);

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-party"]')?.click();
    await Promise.resolve();
    expect(copied[11]).toContain('cli.ts party --url');
    expect(copied[11]).toContain('--ring amber-reach --party-size 3');
    expect(dialog?.querySelectorAll('[data-cli-snippet]').length).toBe(14);

    // v8/v9 1-click Copy Transit & Caves URI + Copy Launch Command + CLI v9 snippets work cleanly.
    dialog
      ?.querySelector<HTMLButtonElement>('button[data-action="copy-transit-caves-uri"]')
      ?.click();
    await Promise.resolve();
    expect(copied[12]).toBe('arcward://world/amber-reach/transit-and-caves');

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-launch-cmd"]')?.click();
    await Promise.resolve();
    expect(copied[13]).toContain('cli.ts launch --url');
    expect(copied[13]).toContain('--ring amber-reach --ends caps --bands 6');

    dialog?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-worlds"]')?.click();
    await Promise.resolve();
    expect(copied[14]).toContain('cli.ts worlds --url');
    expect(copied[14]).toContain('--limit 10');

    dialog
      ?.querySelector<HTMLButtonElement>('button[data-action="copy-cli-transit-caves"]')
      ?.click();
    await Promise.resolve();
    expect(copied[15]).toContain('cli.ts transit-caves --url');
    expect(copied[15]).toContain('--ring amber-reach');

    // Switch to shared world button emits safe /w/ URL with shared-edits, live-presence & WebMCP suite.
    dialog?.querySelector<HTMLButtonElement>('button[data-action="switch-shared"]')?.click();
    expect(navigated[0]).toMatch(/^\/w\/amber-reach\?/);
    expect(navigated[0]).toContain('webmcp');
    expect(navigated[0]).toContain('shared-edits');
    expect(navigated[0]).toContain('live-presence');
    expect(navigated[0]).toContain('explorer-avatars');

    // Capture-phase Escape closes cleanly.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog?.open).toBe(false);

    // Trigger click opens and backdrop click closes.
    trigger?.click();
    expect(dialog?.open).toBe(true);
    dialog?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(dialog?.open).toBe(false);

    // Padding click inside <dialog> rect stays open; native 'close' event syncs aria-expanded & state;
    // Escape respects IME 229, stacked modals, and Clean View focus guard; forced-colors CSSOM complete with zero !important.
    expect(MCP_CONNECT_CSS).not.toContain('!important');
    expect(MCP_CONNECT_CSS).toContain('ButtonFace');
    expect(MCP_CONNECT_CSS).toContain('ButtonText');
    expect(MCP_CONNECT_CSS).toContain('GrayText');
    expect(MCP_CONNECT_CSS).toContain('CanvasText');
    expect(MCP_CONNECT_CSS).toContain('outline: 2px solid Highlight');

    trigger?.focus();
    trigger?.click();
    expect(dialog?.open).toBe(true);
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');

    if (dialog) {
      const rect = dialog.getBoundingClientRect();
      dialog.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          clientX: rect.left + 2,
          clientY: rect.top + 2,
        }),
      );
      expect(dialog.open).toBe(true);

      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true }),
      );
      expect(dialog.open).toBe(true);

      const stacked = document.createElement('dialog');
      stacked.setAttribute('open', '');
      document.body.appendChild(stacked);
      extras.push(stacked);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(dialog.open).toBe(true);
      stacked.remove();

      dialog.close();
      await vi.waitFor(
        () => {
          expect(dialog.open).toBe(false);
          expect(activeHandle?.isOpen()).toBe(false);
          expect(trigger?.getAttribute('aria-expanded')).toBe('false');
        },
        { timeout: 3000 },
      );
    }

    // Clean View skips restoring focus back to hidden trigger pill on close.
    trigger?.focus();
    trigger?.click();
    expect(dialog?.open).toBe(true);
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.documentElement.classList.add('aw-clean');
    activeHandle.close();
    expect(document.activeElement).not.toBe(trigger);
    document.documentElement.classList.remove('aw-clean');

    // Both html.aw-clean and body.aw-clean hide trigger pill cleanly.
    document.documentElement.classList.add('aw-clean');
    if (trigger) {
      expect(getComputedStyle(trigger).display).toBe('none');
    }
    document.documentElement.classList.remove('aw-clean');

    document.body.classList.add('aw-clean');
    if (trigger) {
      expect(getComputedStyle(trigger).display).toBe('none');
    }
    // Clean View also hides an open dialog immediately without waiting for JS teardown.
    if (dialog) {
      dialog.showModal();
      expect(getComputedStyle(dialog).display).toBe('none');
      dialog.close();
    }
    document.body.classList.remove('aw-clean');

    // HUD max-height yields activate cleanly when tool-dock + toast are visible.
    const dock = document.createElement('div');
    dock.className = 'aw-p-tool-dock';
    const toast = document.createElement('div');
    toast.className = 'aw-toast aw-show';
    document.body.append(dock, toast);
    extras.push(dock, toast);
    if (dialog) {
      dialog.showModal();
      const maxH = Number.parseFloat(getComputedStyle(dialog).maxHeight);
      expect(Number.isFinite(maxH) && maxH <= window.innerHeight - 220).toBe(true);
      dialog.close();
    }
    dock.remove();
    toast.remove();

    // stop() removes every injected DOM node and style.
    activeHandle.stop();
    activeHandle = null;
    expect(document.querySelector(`button.${MCP_CONNECT_TRIGGER_CLASS}`)).toBeNull();
    expect(document.querySelector(`dialog.${MCP_CONNECT_DIALOG_CLASS}`)).toBeNull();
    expect(document.getElementById(MCP_CONNECT_STYLE_ID)).toBeNull();
  });
});
