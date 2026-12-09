import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import mcpConnectFlag, { MCP_CONNECT_FLAG } from '../flags/mcp-connect.ts';
import { attachMcpConnect, MCP_CONNECT_CSS } from './boot.ts';
import {
  buildExplorerPrompt,
  buildMcpServerConfigJson,
  buildSharedWorldRelativeUrl,
  describeWorldPreset,
  detectWebMcpStatus,
  isSafeRelativeNavigationUrl,
  MCP_CONNECT_HOTKEY_CODE,
  SAFE_AGENT_GUARDRAILS,
  shouldToggleMcpConnectKey,
  WEBMCP_TOOL_NAMES,
} from './model.ts';

describe('mcp-connect pure snippet, URL, prompt & status helpers', () => {
  it('builds valid mcpServers JSON config targeting origin/mcp and falls back safely on bad origins', () => {
    const json = buildMcpServerConfigJson('https://preview.arcward.app/');
    const parsed = JSON.parse(json) as {
      mcpServers: { arcward: { url: string; headers: Record<string, string> } };
    };
    expect(parsed.mcpServers.arcward.url).toBe('https://preview.arcward.app/mcp');
    expect(parsed.mcpServers.arcward.headers['X-Arcward-Agent-Id']).toBe('agent:claude:explorer');

    const fallback = JSON.parse(buildMcpServerConfigJson('javascript:alert(1)')) as {
      mcpServers: { arcward: { url: string } };
    };
    expect(fallback.mcpServers.arcward.url).toBe('https://arcward.app/mcp');
  });

  it('builds canonical /w/<ring> URLs preserving habitat query params and merging WebMCP flags', () => {
    const url = buildSharedWorldRelativeUrl({
      ringName: 'Brightwater!',
      search: '?ends=caps&bands=6&gen=oneill-banded-v1&flags=oneill-cylinder,mcp-connect',
      hash: '#overlook',
      enableWebMcpSuite: true,
    });
    expect(url).toMatch(/^\/w\/brightwater\?/);
    expect(url).toContain('ends=caps');
    expect(url).toContain('bands=6');
    expect(url).toContain('gen=oneill-banded-v1');
    expect(url).toContain('webmcp');
    expect(url).toContain('live-presence');
    expect(url).toContain('explorer-avatars');
    expect(url.endsWith('#overlook')).toBe(true);
    expect(isSafeRelativeNavigationUrl(url)).toBe(true);
    expect(isSafeRelativeNavigationUrl('//evil.example/x')).toBe(false);
    expect(isSafeRelativeNavigationUrl('https://evil.example/x')).toBe(false);
  });

  it('formats O’Neill cylinder and Open Ring presets and builds a pre-filled Explorer prompt', () => {
    const cylSpec = {
      name: 'island-three',
      ringClass: 'orbital',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    } as unknown as RingSpec;
    const summary = describeWorldPreset(cylSpec);
    expect(summary).toContain("O'Neill Cylinder");
    expect(summary).toContain('6-band');
    expect(summary).toContain('oneill-banded-v1');

    const prompt = buildExplorerPrompt({
      origin: 'https://arcward.app',
      ringName: 'island-three',
      worldSummary: summary,
      sharedRelativeUrl: '/w/island-three?flags=webmcp,live-presence,explorer-avatars',
      pos: { ts0: 2, s: 123.6, u: -44.2, h: 18.4 },
    });
    expect(prompt).toContain('https://arcward.app/w/island-three');
    expect(prompt).toContain('https://arcward.app/mcp');
    expect(prompt).toContain('s = 252 m, u = -44 m, h = 18 m');
    expect(prompt).toContain('observe_surroundings');
  });

  it('detects navigator.modelContext availability, active webmcp flag, shared /w/ path, and lists all 7 tools', () => {
    const available = detectWebMcpStatus(
      { modelContext: { registerTool: () => {} } },
      ['webmcp', 'mcp-connect'],
      '/w/amber-reach',
    );
    expect(available.apiAvailable).toBe(true);
    expect(available.flagEnabled).toBe(true);
    expect(available.inSharedWorld).toBe(true);
    expect(available.tools).toEqual(WEBMCP_TOOL_NAMES);
    expect(available.tools).toContain('arcward_observe_surroundings');
    expect(available.tools).toContain('arcward_capture_view');

    const unavailable = detectWebMcpStatus({}, ['mcp-connect'], '/r/amber-reach');
    expect(unavailable.apiAvailable).toBe(false);
    expect(unavailable.flagEnabled).toBe(false);
    expect(unavailable.inSharedWorld).toBe(false);
    expect(SAFE_AGENT_GUARDRAILS.length).toBe(4);
  });
});

describe('mcp-connect Alt+Shift+N hotkey guard, CSS compliance & headless lifecycle', () => {
  const validKey = () => ({
    defaultPrevented: false,
    repeat: false,
    isComposing: false,
    keyCode: 78,
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    code: MCP_CONNECT_HOTKEY_CODE,
    target: null,
  });

  it('accepts Alt+Shift+N and rejects Alt+Shift+M, plain KeyN, repeat, IME, inputs, Clean View, and other modals', () => {
    const cleanDoc = {
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    expect(shouldToggleMcpConnectKey(validKey(), cleanDoc)).toBe(true);
    expect(shouldToggleMcpConnectKey({ ...validKey(), code: 'KeyM' }, cleanDoc)).toBe(false);
    expect(shouldToggleMcpConnectKey({ ...validKey(), altKey: false }, cleanDoc)).toBe(false);
    expect(shouldToggleMcpConnectKey({ ...validKey(), shiftKey: false }, cleanDoc)).toBe(false);
    expect(shouldToggleMcpConnectKey({ ...validKey(), ctrlKey: true }, cleanDoc)).toBe(false);
    expect(shouldToggleMcpConnectKey({ ...validKey(), repeat: true }, cleanDoc)).toBe(false);
    expect(shouldToggleMcpConnectKey({ ...validKey(), isComposing: true }, cleanDoc)).toBe(false);
    expect(shouldToggleMcpConnectKey({ ...validKey(), keyCode: 229 }, cleanDoc)).toBe(false);
    expect(
      shouldToggleMcpConnectKey(
        { ...validKey(), target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget },
        cleanDoc,
      ),
    ).toBe(false);

    const awCleanDoc = {
      ...cleanDoc,
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(shouldToggleMcpConnectKey(validKey(), awCleanDoc)).toBe(false);

    const otherModal = {} as Element;
    const ownDialog = {} as Element;
    expect(
      shouldToggleMcpConnectKey(
        validKey(),
        { ...cleanDoc, querySelectorAll: () => [otherModal] } as unknown as Document,
        ownDialog,
      ),
    ).toBe(false);
    expect(
      shouldToggleMcpConnectKey(
        validKey(),
        { ...cleanDoc, querySelectorAll: () => [ownDialog] } as unknown as Document,
        ownDialog,
      ),
    ).toBe(true);
  });

  it('keeps CSS #5106 compliant, registers valid lazy FeatureFlag, and cleans up capture listeners on stop', () => {
    expect(MCP_CONNECT_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(MCP_CONNECT_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(MCP_CONNECT_CSS).toContain('prefers-reduced-motion: reduce');
    expect(MCP_CONNECT_CSS).toContain('forced-colors: active');

    expect(mcpConnectFlag.name).toBe(MCP_CONNECT_FLAG);
    expect(mcpConnectFlag.task).toBe('mcp-connect');
    const stopFlag = mcpConnectFlag.apply?.({} as unknown as App);
    expect(typeof stopFlag).toBe('function');
    stopFlag?.();

    const captureListeners = new Set<(ev: Event) => void>();
    const exitPointerLock = vi.fn();
    const win = {
      location: { origin: 'https://arcward.app', pathname: '/r/kalo', search: '', hash: '' },
      navigator: {},
      addEventListener(type: string, fn: (ev: Event) => void, capture?: boolean) {
        if (type === 'keydown' && capture) captureListeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void, capture?: boolean) {
        if (type === 'keydown' && capture) captureListeners.delete(fn);
      },
    } as unknown as Window & typeof globalThis;

    const app = {
      spec: { name: 'kalo', ringClass: 'great' },
      flags: ['mcp-connect'],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 50, u: 10, h: 5 }, look: [0, 0] }),
      exitPointerLock,
    } as unknown as App;

    const handle = attachMcpConnect(app, { win, doc: undefined });
    expect(handle.getMcpConfigJson()).toContain('https://arcward.app/mcp');
    expect(handle.getSharedWorldUrl()).toContain('/w/kalo?');
    expect(handle.getExplorerPrompt()).toContain('s = 50 m, u = 10 m');

    handle.open();
    expect(handle.isOpen()).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledOnce();
    handle.stop();
    expect(handle.isOpen()).toBe(false);
    expect(captureListeners.size).toBe(0);
  });
});
