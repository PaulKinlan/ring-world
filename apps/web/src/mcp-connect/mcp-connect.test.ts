import { REMOTE_MCP_TOOL_NAMES as CAPABILITIES_REMOTE_MCP_TOOL_NAMES } from '@arcward/capabilities';
import type { RingSpec } from '@arcward/core';
import { listWorldGenerators } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import mcpConnectFlag, { MCP_CONNECT_FLAG } from '../flags/mcp-connect.ts';
import { attachMcpConnect, MCP_CONNECT_CSS } from './boot.ts';
import {
  buildExpeditionBriefUri,
  buildExplorerPrompt,
  buildMcpExplorerCliSnippets,
  buildMcpServerConfigJson,
  buildOptionBPreviewHint,
  buildSharedWorldRelativeUrl,
  buildTerrainProfileUri,
  buildTransitCavesUri,
  describeOptionBBands,
  describeWorldPreset,
  detectWebMcpStatus,
  extractSafeWorldCoordinateTail,
  fetchMcpConnectHealth,
  isKnownBuiltInWorldGenerator,
  isSafeRelativeNavigationUrl,
  MCP_CONNECT_HOTKEY_CODE,
  MCP_PROMPT_DIRECTORY,
  MCP_RESOURCE_DIRECTORY,
  parseMcpConnectHealth,
  REMOTE_MCP_TOOL_NAMES,
  SAFE_AGENT_GUARDRAILS,
  sanitizeOrigin,
  shouldToggleMcpConnectKey,
  WEBMCP_TOOL_NAMES,
} from './model.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('mcp-connect pure snippet, URL, prompt & status helpers', () => {
  it('builds valid mcpServers JSON config targeting origin/mcp and falls back safely on bad origins', () => {
    const json = buildMcpServerConfigJson('https://preview.arcward.app/');
    const parsed = JSON.parse(json) as {
      mcpServers: { arcward: { type: string; url: string; headers: Record<string, string> } };
    };
    expect(parsed.mcpServers.arcward.type).toBe('streamable-http');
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
    expect(url).toContain('shared-edits');
    expect(url).toContain('live-presence');
    expect(url).toContain('explorer-avatars');
    expect(url.endsWith('#overlook')).toBe(true);

    const sharedCoreOnly = buildSharedWorldRelativeUrl({
      ringName: 'Brightwater',
      enableWebMcpSuite: false,
    });
    expect(sharedCoreOnly).toBe('/w/brightwater?flags=shared-edits%2Clive-presence');
    expect(isSafeRelativeNavigationUrl(url)).toBe(true);
    expect(isSafeRelativeNavigationUrl('//evil.example/x')).toBe(false);
    expect(isSafeRelativeNavigationUrl('https://evil.example/x')).toBe(false);
  });

  it('formats O’Neill cylinder (even 6 and odd 3 -> 3L+3W Option B) and Open Ring presets and builds a pre-filled Explorer prompt', () => {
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
    expect(summary).toContain('3L+3W Option B');
    expect(summary).toContain('oneill-banded-v1');

    const oddBands = describeOptionBBands({ ends: 'caps', bands: 3 });
    expect(oddBands.isOptionB).toBe(true);
    expect(oddBands.landStrips).toBe(3);
    expect(oddBands.windowStrips).toBe(3);
    expect(oddBands.totalStrips).toBe(6);
    expect(oddBands.stripLabel).toBe('3L+3W Option B');
    expect(
      describeWorldPreset({
        name: 'island-three',
        ringClass: 'orbital',
        ends: 'caps',
        bands: 3,
        generator: 'oneill-banded-v1',
      }),
    ).toContain('3L+3W Option B');
    expect(buildOptionBPreviewHint(cylSpec)).toContain('3L+3W');
    expect(buildOptionBPreviewHint(cylSpec)).toContain('0.85 * R');
    expect(buildOptionBPreviewHint({ ends: 'rim', bands: 1 })).toBeNull();

    const liveGenCount = listWorldGenerators().length;
    expect(liveGenCount).toBeGreaterThanOrEqual(22);

    const prompt = buildExplorerPrompt({
      origin: 'https://arcward.app',
      ringName: 'island-three',
      worldSummary: summary,
      sharedRelativeUrl: '/w/island-three?flags=webmcp,shared-edits,live-presence,explorer-avatars',
      pos: { ts0: 2, s: 123.6, u: -44.2, h: 18.4 },
      spec: cylSpec,
      worldGeneratorCount: liveGenCount,
    });
    expect(prompt).toContain('https://arcward.app/w/island-three');
    expect(prompt).toContain('shared-edits,live-presence');
    expect(prompt).toContain('https://arcward.app/mcp');
    expect(prompt).toContain('Remote MCP v9: 20 tools');
    expect(prompt).toContain(`${liveGenCount} world generators`);
    expect(prompt).toContain('arcward://world/island-three/transit-and-caves');
    expect(prompt).toContain('Option B 3L+3W');
    expect(prompt).toContain('s = 252 m, u = -44 m, h = 18 m');
    expect(prompt).toContain('observe_surroundings');
    expect(prompt).toContain('plan_orbital_launch');
  });

  it('detects navigator.modelContext availability, active webmcp flag, shared /w/ path, and lists all 20 WebMCP v8 + 20 Remote MCP v9 tools + 7 resources + 5 prompts', () => {
    const available = detectWebMcpStatus(
      { modelContext: { registerTool: () => {} } },
      ['webmcp', 'mcp-connect'],
      '/w/amber-reach',
    );
    expect(available.apiAvailable).toBe(true);
    expect(available.flagEnabled).toBe(true);
    expect(available.inSharedWorld).toBe(true);
    expect(available.tools).toEqual(WEBMCP_TOOL_NAMES);
    expect(WEBMCP_TOOL_NAMES).toEqual([
      'arcward_observe_surroundings',
      'arcward_sample_local_grid',
      'arcward_scout_for',
      'arcward_move_to',
      'arcward_set_locomotion',
      'arcward_capture_view',
      'arcward_probe_reticle',
      'arcward_list_world_generators',
      'arcward_plan_route',
      'arcward_get_environment_telemetry',
      'arcward_preview_world_generator',
      'arcward_get_world_catalog',
      'arcward_navigate_habitat',
      'arcward_compare_generators',
      'arcward_get_expedition_brief',
      'arcward_plan_scenic_circuit',
      'arcward_find_landmark_vista',
      'arcward_get_terrain_profile',
      'arcward_plan_orbital_launch',
      'arcward_get_transit_and_caves',
      'arcward_get_session_capabilities',
    ]);
    expect(available.tools).toContain('arcward_observe_surroundings');
    expect(available.tools).toContain('arcward_capture_view');
    expect(available.tools).toContain('arcward_list_world_generators');
    expect(available.tools).toContain('arcward_plan_route');
    expect(available.tools).toContain('arcward_get_environment_telemetry');
    expect(available.tools).toContain('arcward_preview_world_generator');
    expect(available.tools).toContain('arcward_get_world_catalog');
    expect(available.tools).toContain('arcward_navigate_habitat');
    expect(available.tools).toContain('arcward_compare_generators');
    expect(available.tools).toContain('arcward_get_expedition_brief');
    expect(available.tools).toContain('arcward_plan_scenic_circuit');
    expect(available.tools).toContain('arcward_find_landmark_vista');
    expect(available.tools).toContain('arcward_get_terrain_profile');
    expect(available.tools).toContain('arcward_plan_orbital_launch');
    expect(available.tools).toContain('arcward_get_transit_and_caves');

    expect(REMOTE_MCP_TOOL_NAMES).toBe(CAPABILITIES_REMOTE_MCP_TOOL_NAMES);
    expect(REMOTE_MCP_TOOL_NAMES).toEqual([
      'observe_surroundings',
      'sample_local_grid',
      'move_to',
      'scout_for',
      'place_cairn',
      'place_echo_stone',
      'render_topo_card',
      'list_nearby_landmarks',
      'plan_route',
      'get_shared_world_activity',
      'list_world_generators',
      'submit_shared_edit',
      'preview_world_generator',
      'get_habitat_profile',
      'list_world_activity',
      'compare_world_generators',
      'plan_scenic_circuit',
      'find_landmark_vista',
      'plan_orbital_launch',
      'list_active_shared_worlds',
    ]);

    expect(MCP_RESOURCE_DIRECTORY.map((r) => r.uri)).toEqual([
      'arcward://generators',
      'arcward://guide/navigation',
      'arcward://world/{ringKey}/profile',
      'arcward://world/{ringKey}/activity',
      'arcward://world/{ringKey}/expedition-brief',
      'arcward://world/{ringKey}/terrain-profile',
      'arcward://world/{ringKey}/transit-and-caves',
    ]);
    expect(buildExpeditionBriefUri('Island-Three-Banded!')).toBe(
      'arcward://world/island-three-banded/expedition-brief',
    );
    expect(buildTerrainProfileUri('Island-Three-Banded!')).toBe(
      'arcward://world/island-three-banded/terrain-profile',
    );
    expect(buildTransitCavesUri('Island-Three-Banded!')).toBe(
      'arcward://world/island-three-banded/transit-and-caves',
    );
    expect(MCP_PROMPT_DIRECTORY.map((p) => p.name)).toEqual([
      'explore-ringworld',
      'survey-oneill-cylinder',
      'compare-world-biomes',
      'join-live-expedition',
      'plan_multi_agent_expedition',
    ]);

    const unavailable = detectWebMcpStatus({}, ['mcp-connect'], '/r/amber-reach');
    expect(unavailable.apiAvailable).toBe(false);
    expect(unavailable.flagEnabled).toBe(false);
    expect(unavailable.inSharedWorld).toBe(false);
    expect(SAFE_AGENT_GUARDRAILS.length).toBe(4);
  });

  it('builds habitat-aware tools/mcp-explorer CLI snippets for Open Rings and O’Neill Option B cylinders', () => {
    const openRing = buildMcpExplorerCliSnippets({
      origin: 'https://arcward.app/',
      ringName: 'Amber Reach!',
      spec: { ends: 'rim', bands: 1, generator: 'ring-v1' },
    });
    expect(openRing.map((s) => s.id)).toEqual([
      'explore',
      'habitat-profile',
      'compare-generators',
      'resources-read',
      'prompts-get',
      'brief',
      'compare-live',
      'circuit',
      'party',
      'vista',
      'profile',
      'launch',
      'worlds',
      'transit-caves',
    ]);
    expect(openRing[0]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url https://arcward.app/mcp --ring amberreach --agent explorer --steps 6 --leave-beacon',
    );
    expect(openRing[0]?.command).not.toContain('--generator');
    expect(openRing[0]?.command).not.toContain('--ends caps');
    expect(openRing[0]?.command).not.toContain('--avoid-windows');
    expect(openRing[1]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts habitat-profile --url https://arcward.app/mcp --ring amberreach',
    );
    expect(openRing[2]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts compare-generators --url https://arcward.app/mcp',
    );
    expect(openRing[3]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp --read arcward://world/amberreach/profile',
    );
    expect(openRing[4]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get explore-ringworld --ring amberreach --goal overlook',
    );
    expect(openRing[5]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts brief --url https://arcward.app/mcp --ring amberreach',
    );
    expect(openRing[6]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts compare-live --url https://arcward.app/mcp --ring amberreach',
    );
    expect(openRing[7]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts circuit --url https://arcward.app/mcp --ring amberreach',
    );
    expect(openRing[8]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts party --url https://arcward.app/mcp --ring amberreach --party-size 3',
    );
    expect(openRing[9]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts vista --url https://arcward.app/mcp --ring amberreach --count 3',
    );
    expect(openRing[10]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts profile --url https://arcward.app/mcp --ring amberreach',
    );
    expect(openRing[11]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts launch --url https://arcward.app/mcp --ring amberreach',
    );
    expect(openRing[12]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts worlds --url https://arcward.app/mcp --limit 10',
    );
    expect(openRing[13]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts transit-caves --url https://arcward.app/mcp --ring amberreach',
    );

    const oneillBanded = buildMcpExplorerCliSnippets({
      origin: 'https://preview.arcward.app',
      ringName: 'island-three',
      spec: { ends: 'caps', bands: 6, generator: 'oneill-banded-v1' },
    });
    expect(oneillBanded[0]?.command).toContain('--url https://preview.arcward.app/mcp');
    expect(oneillBanded[0]?.command).toContain('--ring island-three');
    expect(oneillBanded[0]?.command).toContain('--generator oneill-banded-v1');
    expect(oneillBanded[0]?.command).toContain('--ends caps --bands 6 --avoid-windows');
    expect(oneillBanded[1]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts habitat-profile --url https://preview.arcward.app/mcp --ring island-three --ends caps --bands 6',
    );
    expect(oneillBanded[3]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts resources --url https://preview.arcward.app/mcp --read arcward://world/island-three/profile',
    );
    expect(oneillBanded[4]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts prompts --url https://preview.arcward.app/mcp --get survey-oneill-cylinder --ring island-three --bands 6',
    );
    expect(oneillBanded[5]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts brief --url https://preview.arcward.app/mcp --ring island-three',
    );
    expect(oneillBanded[6]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts compare-live --url https://preview.arcward.app/mcp --ring island-three --ends caps --bands 6',
    );
    expect(oneillBanded[7]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts circuit --url https://preview.arcward.app/mcp --ring island-three --generator oneill-banded-v1 --ends caps --bands 6',
    );
    expect(oneillBanded[8]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts party --url https://preview.arcward.app/mcp --ring island-three --party-size 3',
    );
    expect(oneillBanded[9]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts vista --url https://preview.arcward.app/mcp --ring island-three --generator oneill-banded-v1 --ends caps --bands 6 --count 3',
    );
    expect(oneillBanded[10]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts profile --url https://preview.arcward.app/mcp --ring island-three',
    );
    expect(oneillBanded[11]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts launch --url https://preview.arcward.app/mcp --ring island-three --ends caps --bands 6',
    );
    expect(oneillBanded[12]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts worlds --url https://preview.arcward.app/mcp --limit 10',
    );
    expect(oneillBanded[13]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts transit-caves --url https://preview.arcward.app/mcp --ring island-three',
    );

    const hoodoos = buildMcpExplorerCliSnippets({
      origin: 'https://arcward.app',
      ringName: 'red-hoodoos',
      spec: { ends: 'rim', bands: 1, generator: 'badlands-hoodoos-v1' },
    });
    expect(hoodoos[7]?.command).toBe(
      'node tools/mcp-explorer/src/cli.ts circuit --url https://arcward.app/mcp --ring red-hoodoos --generator badlands-hoodoos-v1',
    );

    const oneillSolid = buildMcpExplorerCliSnippets({
      origin: 'javascript:alert(1)',
      ringName: 'rama',
      spec: { ends: 'caps', bands: 1, generator: 'alpine-fjord-v1' },
    });
    expect(oneillSolid[0]?.command).toContain('--url https://arcward.app/mcp');
    expect(oneillSolid[0]?.command).toContain('--generator alpine-fjord-v1');
    expect(oneillSolid[0]?.command).toContain('--ends caps --bands 1');
    expect(oneillSolid[0]?.command).not.toContain('--avoid-windows');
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

  it('keeps CSS #5106 compliant (zero !important, full forced-colors hover/disabled/focus parity), registers valid lazy FeatureFlag, and cleans up capture listeners on stop', () => {
    expect(MCP_CONNECT_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(MCP_CONNECT_CSS).not.toContain('!important');
    expect(MCP_CONNECT_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(MCP_CONNECT_CSS).toContain('body.aw-clean');
    expect(MCP_CONNECT_CSS).toContain('prefers-reduced-motion: reduce');
    expect(MCP_CONNECT_CSS).toContain('forced-colors: active');
    expect(MCP_CONNECT_CSS).toContain(':hover:not(:disabled)');
    expect(MCP_CONNECT_CSS).toContain('GrayText');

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
    const snippets = handle.getCliSnippets();
    expect(snippets.length).toBe(14);
    expect(snippets[0]?.command).toContain('--ring kalo');
    expect(snippets[1]?.id).toBe('habitat-profile');
    expect(snippets[5]?.id).toBe('brief');
    expect(snippets[6]?.id).toBe('compare-live');
    expect(snippets[7]?.id).toBe('circuit');
    expect(snippets[8]?.id).toBe('party');
    expect(snippets[9]?.id).toBe('vista');
    expect(snippets[10]?.id).toBe('profile');
    expect(snippets[11]?.id).toBe('launch');
    expect(snippets[12]?.id).toBe('worlds');
    expect(snippets[13]?.id).toBe('transit-caves');
    expect(snippets[2]?.id).toBe('compare-generators');
    expect(snippets[3]?.id).toBe('resources-read');
    expect(snippets[4]?.id).toBe('prompts-get');

    handle.open();
    expect(handle.isOpen()).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledOnce();
    handle.stop();
    expect(handle.isOpen()).toBe(false);
    expect(captureListeners.size).toBe(0);
  });

  it('v7 normalizes defaulted oneill-banded-v1 & odd bands: 3 to 3L+3W across CLI & prompts, covers >= 24 live generators, and enforces body.aw-clean & forced-colors parity', () => {
    // Defaulted oneill-banded-v1 (omitted bands) & odd bands: 3 both normalize to 3L+3W (6 strips).
    const defaulted = describeOptionBBands({ ends: 'caps', generator: 'oneill-banded-v1' });
    expect(defaulted.isOptionB).toBe(true);
    expect(defaulted.bandPairs).toBe(3);
    expect(defaulted.totalStrips).toBe(6);
    expect(defaulted.stripLabel).toBe('3L+3W Option B');
    expect(buildOptionBPreviewHint({ ends: 'caps', generator: 'oneill-banded-v1' })).toContain(
      '3L+3W (6 alternating Land/Window strips)',
    );

    const defaultedSnips = buildMcpExplorerCliSnippets({
      origin: 'https://arcward.app',
      ringName: 'island-three',
      spec: { ends: 'caps', generator: 'oneill-banded-v1' },
    });
    expect(defaultedSnips.find((s) => s.id === 'explore')?.command).toContain(
      '--generator oneill-banded-v1 --ends caps --bands 6 --avoid-windows',
    );
    expect(defaultedSnips.find((s) => s.id === 'prompts-get')?.command).toContain('--bands 6');

    const oddSnips = buildMcpExplorerCliSnippets({
      origin: 'https://arcward.app',
      ringName: 'island-odd',
      spec: { ends: 'caps', bands: 3, generator: 'oneill-banded-v1' },
    });
    expect(oddSnips.find((s) => s.id === 'explore')?.command).toContain(
      '--ends caps --bands 6 --avoid-windows',
    );

    // Explicit bands: 1 (Option A) remains non-Option-B without --avoid-windows.
    expect(
      describeOptionBBands({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }).isOptionB,
    ).toBe(false);

    // Dynamic >= 24 live generators & live /w/ session context in Explorer Prompt.
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(24);
    const sharedPrompt = buildExplorerPrompt({
      origin: 'https://arcward.app',
      ringName: 'obsidian-ridge',
      worldSummary: 'Open Ring (great)',
      sharedRelativeUrl: '/w/obsidian-ridge?gen=obsidian-steppes-v1&flags=webmcp,live-presence',
      pos: { ts0: 0, s: 120, u: 0, h: 15 },
      spec: { ends: 'rim', generator: 'obsidian-steppes-v1' },
      worldGeneratorCount: liveGens.length,
      inSharedWorld: true,
    });
    expect(sharedPrompt).toContain(`${liveGens.length} world generators`);
    expect(sharedPrompt).toContain('Session Mode: Live Shared /w/ (co-exploration active)');

    // body.aw-clean blocks Alt+Shift+N toggle, and CSS enforces 4-selector Clean View + forced-colors with zero !important.
    const bodyCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;
    expect(
      shouldToggleMcpConnectKey(
        {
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
        },
        bodyCleanDoc,
      ),
    ).toBe(false);

    expect(MCP_CONNECT_CSS).not.toContain('!important');
    expect(MCP_CONNECT_CSS).toContain('.aw-clean button.aw-mcpc-trigger');
    expect(MCP_CONNECT_CSS).toContain('body.aw-clean button.aw-mcpc-trigger');
    expect(MCP_CONNECT_CSS).toContain('color: GrayText;');
    expect(MCP_CONNECT_CSS).toContain('color: CanvasText;');
  });

  it('v8 covers 26/26 built-in WASM generators, signed-coordinate /w/ URLs, strict /health parsing, lazy zero-network-at-boot health load, and WebMCP v10 tool parity', async () => {
    // 1. 26/26 built-in WASM generators (Object.hasOwn prototype-safe + 27+ custom fallback).
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(26);
    for (const g of liveGens) {
      expect(isKnownBuiltInWorldGenerator(g.id)).toBe(true);
    }
    expect(isKnownBuiltInWorldGenerator('bioluminescent-fjords-v1')).toBe(true);
    expect(isKnownBuiltInWorldGenerator('redwood-calderas-v1')).toBe(true);
    expect(isKnownBuiltInWorldGenerator('custom-world-27-v1')).toBe(false);
    expect(isKnownBuiltInWorldGenerator('toString')).toBe(false);
    expect(isKnownBuiltInWorldGenerator('__proto__')).toBe(false);
    expect(WEBMCP_TOOL_NAMES).toContain('arcward_get_session_capabilities');

    // 2. Signed-coordinate `/w/<ring>/<sector>/<x>,<y>` preservation (incl. negative x & x,y) + traversal/`--` rejection.
    expect(extractSafeWorldCoordinateTail('/r/delvor-furraszen/ba-bil/-2.5,1')).toBe(
      '/ba-bil/-2.5,1',
    );
    expect(extractSafeWorldCoordinateTail('/w/kulnon-berosrus/ba-bil/-127.501,-11.763')).toBe(
      '/ba-bil/-127.501,-11.763',
    );
    expect(extractSafeWorldCoordinateTail('/r/amber-hollow/../admin')).toBe('');
    expect(extractSafeWorldCoordinateTail('/r/amber-hollow/--flag-inject')).toBe('');

    const sharedSigned = buildSharedWorldRelativeUrl({
      ringName: 'delvor-furraszen',
      pathname: '/r/delvor-furraszen/ba-bil/-2.5,1',
      search: '?gen=bioluminescent-fjords-v1&t=0.38',
      enableWebMcpSuite: true,
    });
    expect(sharedSigned).toMatch(
      /^\/w\/delvor-furraszen\/ba-bil\/-2\.5,1\?gen=bioluminescent-fjords-v1&t=0\.38&flags=/,
    );

    // 3. Strict hosted `GET /health` parser + non-throwing offline fallback + Explorer prompt build metadata.
    const parsedHealth = parseMcpConnectHealth({
      ok: true,
      status: 'ok',
      env: 'prod',
      commit: 'ecdebb60b86525779050b9d293c031ca3094b61f',
      shortCommit: 'ecdebb60',
      commitUrl:
        'https://github.com/PaulKinlan/ring-world/commit/ecdebb60b86525779050b9d293c031ca3094b61f',
      branch: 'main',
      builtAt: '2026-12-10T04:42:00Z',
    });
    expect(parsedHealth?.shortCommit).toBe('ecdebb60');
    expect(
      parseMcpConnectHealth({ ok: true, status: 'ok', commitUrl: 'javascript:alert(1)' })
        ?.commitUrl,
    ).toBeNull();
    expect(parseMcpConnectHealth({ ok: 'bad' })).toBeNull();

    const offline = await fetchMcpConnectHealth({
      origin: 'https://arcward.app',
      fetchFn: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    expect(offline).toBeNull();

    const promptWithHealth = buildExplorerPrompt({
      origin: 'https://arcward.app',
      ringName: 'delvor-furraszen',
      worldSummary: 'Open Ring (tuned)',
      sharedRelativeUrl: sharedSigned,
      worldGeneratorCount: 26,
      hostedHealth: parsedHealth,
    });
    expect(promptWithHealth).toContain('26 world generators · WASM');
    expect(promptWithHealth).toContain(
      'Hosted Build: ecdebb60 · prod (https://arcward.app/health)',
    );
    expect(promptWithHealth).toContain('arcward_get_session_capabilities');

    // 4. Controller stays 100% network-free at attach time and fetches `/health` lazily ONLY on `open()`.
    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls += 1;
      return {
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
      };
    }) as unknown as typeof fetch;

    const app = {
      spec: {
        name: 'delvor-furraszen',
        ringClass: 'tuned',
        ends: 'rim',
        bands: 1,
        generator: 'bioluminescent-fjords-v1',
      } as RingSpec,
      flags: ['mcp-connect', 'webmcp'],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 120, u: 0, h: 15 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const handle = attachMcpConnect(app, {
      win: {
        location: {
          origin: 'https://arcward.app',
          protocol: 'https:',
          pathname: '/r/delvor-furraszen/ba-bil/-2.5,1',
          search: '?gen=bioluminescent-fjords-v1',
          hash: '',
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      } as unknown as Window & typeof globalThis,
      fetchFn: mockFetch,
    });
    expect(fetchCalls).toBe(0);
    expect(handle.getHostedHealth()).toBeNull();
    expect(handle.getSharedWorldUrl()).toContain('/w/delvor-furraszen/ba-bil/-2.5,1?');

    handle.open();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchCalls).toBe(1);
    expect(handle.getHostedHealth()?.shortCommit).toBe('ecdebb60');
    expect(handle.getExplorerPrompt()).toContain('Hosted Build: ecdebb60 · prod');
    handle.stop();
  });

  it('hardens Option B NaN bands, health prototype/control-char safety, relative URL backslashes, extreme prompt coords & nullish guards (v5)', async () => {
    // 1. Non-finite bands (NaN/Infinity) on ends:'caps' + oneill-banded-v1 defaults cleanly to 3L+3W.
    const nanOptionB = describeOptionBBands({
      ends: 'caps',
      bands: Number.NaN,
      generator: ' ONEILL-BANDED-V1 ',
    });
    expect(nanOptionB.isOptionB).toBe(true);
    expect(nanOptionB.bandPairs).toBe(3);
    expect(nanOptionB.totalStrips).toBe(6);

    // 2. parseMcpConnectHealth rejects prototype-inherited ok/status and strips C0/DEL control bytes.
    expect(parseMcpConnectHealth(Object.create({ ok: true, status: 'ok' }))).toBeNull();
    const cleaned = parseMcpConnectHealth({
      ok: true,
      status: 'ok',
      env: 'prod\n- Injected: evil',
      branch: 'main\u001b[31m',
      shortCommit: 'ecdebb60',
    });
    expect(cleaned?.env).toBe('prod - Injected: evil');
    expect(cleaned?.env).not.toContain('\n');
    expect(
      Array.from(cleaned?.branch ?? '').some((ch) => {
        const code = ch.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      }),
    ).toBe(false);

    // 3. Relative URL safety blocks non-strings, backslashes, and control chars; hash strips CR/LF.
    expect(isSafeRelativeNavigationUrl(null as unknown as string)).toBe(false);
    expect(isSafeRelativeNavigationUrl('/\\evil.example')).toBe(false);
    expect(isSafeRelativeNavigationUrl('/w/amber\n-reach')).toBe(false);
    expect(
      buildSharedWorldRelativeUrl({ ringName: 'amber-reach', hash: '#look=1\n2' }),
    ).not.toContain('\n');

    // 4. Extreme ts0 / non-finite pos never emits s = NaN m or Infinity into AI Explorer prompt.
    const prompt = buildExplorerPrompt({
      origin: 'https://arcward.app',
      ringName: 'amber-reach',
      worldSummary: 'Open Ring',
      sharedRelativeUrl: '/w/amber-reach',
      pos: { ts0: 1e308, s: 10, u: Number.NaN, h: Number.POSITIVE_INFINITY },
    });
    expect(prompt).toContain('Rendezvous Coordinates: s = 0 m, u = 0 m, h = 12 m');
    expect(prompt).not.toContain('NaN');
    expect(prompt).not.toContain('Infinity');

    // 5. buildMcpServerConfigJson guards non-string/overlong agentId; nullish key & non-array flags safe.
    const cfg = JSON.parse(
      buildMcpServerConfigJson('https://arcward.app', `agent:a:${'x'.repeat(80)}`),
    ) as { mcpServers: { arcward: { headers: Record<string, string> } } };
    expect(cfg.mcpServers.arcward.headers['X-Arcward-Agent-Id']).toBe('agent:claude:explorer');
    expect(shouldToggleMcpConnectKey(null as unknown as never)).toBe(false);
    expect(detectWebMcpStatus(undefined, null as unknown as string[], '/w/amber').flagEnabled).toBe(
      false,
    );

    // 6. C1 controls rejected in URLs/health, full composedPath walk & .aw-clean guard, WeakMap ref-counted style, and error body cancel.
    expect(isSafeRelativeNavigationUrl('/w/amber\u0085reach')).toBe(false);
    expect(sanitizeOrigin('http://evil..com')).toBe('https://arcward.app');
    const c1Health = parseMcpConnectHealth({ ok: true, status: 'ok', env: 'prod\u009btest' });
    expect(c1Health?.env).toBe('prod test');
    expect(
      shouldToggleMcpConnectKey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 0,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyN',
          target: null,
          composedPath: () =>
            [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'text' }] as unknown as EventTarget[],
        },
        null,
      ),
    ).toBe(false);
    expect(
      shouldToggleMcpConnectKey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 0,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyN',
          target: null,
        },
        {
          querySelector: (sel: string) => (sel === '.aw-clean' ? ({} as Element) : null),
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(false);

    let cancelled = false;
    const errHealth = await fetchMcpConnectHealth({
      origin: 'https://arcward.app',
      fetchFn: async () =>
        ({
          ok: false,
          status: 503,
          body: {
            cancel: async () => {
              cancelled = true;
            },
          },
        }) as unknown as Response,
    });
    expect(errHealth).toBeNull();
    expect(cancelled).toBe(true);
    expect(MCP_CONNECT_CSS).toContain('100dvw');
  });
});
