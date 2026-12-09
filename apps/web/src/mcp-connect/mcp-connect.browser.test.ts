import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachMcpConnect,
  MCP_CONNECT_DIALOG_CLASS,
  MCP_CONNECT_STYLE_ID,
  MCP_CONNECT_TRIGGER_CLASS,
  type McpConnectHandle,
} from './boot.ts';
import { MCP_CONNECT_HOTKEY_CODE, REMOTE_MCP_TOOL_NAMES, WEBMCP_TOOL_NAMES } from './model.ts';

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

describe('mcp-connect Chromium', () => {
  let activeHandle: McpConnectHandle | null = null;
  const extras: HTMLElement[] = [];

  afterEach(() => {
    activeHandle?.stop();
    activeHandle = null;
    while (extras.length > 0) extras.pop()?.remove();
    document.documentElement.classList.remove('aw-clean');
  });

  it('opens on Alt+Shift+N, copies MCP config & Explorer prompt, switches to /w/, passes WCAG AA, ignores input focus, closes on Escape/backdrop, and cleans up on stop', async () => {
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

    // WCAG 2.2 AA contrast on trigger pill.
    if (trigger) {
      const st = getComputedStyle(trigger);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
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

    // Remote MCP v4 (14 tools) & WebMCP v3 (11 tools) directories are rendered in full.
    const remoteChips = dialog?.querySelectorAll('[data-tool-dir="remote-mcp"] .aw-mcpc-tool');
    const webMcpChips = dialog?.querySelectorAll('[data-tool-dir="webmcp"] .aw-mcpc-tool');
    expect(remoteChips?.length).toBe(REMOTE_MCP_TOOL_NAMES.length);
    expect(webMcpChips?.length).toBe(WEBMCP_TOOL_NAMES.length);
    expect(dialog?.textContent).toContain('get_habitat_profile');
    expect(dialog?.textContent).toContain('arcward_preview_world_generator');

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

    // Switch to shared world button emits safe /w/ URL with WebMCP suite.
    dialog?.querySelector<HTMLButtonElement>('button[data-action="switch-shared"]')?.click();
    expect(navigated[0]).toMatch(/^\/w\/amber-reach\?/);
    expect(navigated[0]).toContain('webmcp');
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

    // Clean View hides trigger pill cleanly.
    document.documentElement.classList.add('aw-clean');
    if (trigger) {
      expect(getComputedStyle(trigger).display).toBe('none');
    }
    document.documentElement.classList.remove('aw-clean');

    // stop() removes every injected DOM node and style.
    activeHandle.stop();
    activeHandle = null;
    expect(document.querySelector(`button.${MCP_CONNECT_TRIGGER_CLASS}`)).toBeNull();
    expect(document.querySelector(`dialog.${MCP_CONNECT_DIALOG_CLASS}`)).toBeNull();
    expect(document.getElementById(MCP_CONNECT_STYLE_ID)).toBeNull();
  });
});
