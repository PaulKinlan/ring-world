import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as livePresenceBootBarrel from './boot.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const BARREL_FILE = path.join(DIR, 'boot.ts');
const SUBDIR = path.join(DIR, 'boot');

function collectRelativeImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  const re = /^\s*(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+['"](\.[^'"]+)['"]/gm;
  for (const m of src.matchAll(re)) {
    const spec = m[1];
    if (spec) out.push(path.resolve(path.dirname(filePath), spec));
  }
  return out;
}

describe('live-presence/boot barrel & modular DAG invariants (#7059)', () => {
  it('preserves full public runtime export parity on live-presence/boot.ts', () => {
    const expectedValues: Record<string, string> = {
      BUILDING_ENCLOSURE_EVENT: 'string',
      COEXPLORER_ACTIVITY_EVENTS: 'object',
      CRAFT_FLIGHT_ENVELOPE_EVENT: 'string',
      DIG_SALVAGE_YIELD_EVENT: 'string',
      EXPLORER_AVATARS_EVENT: 'string',
      FAUNA_CALL_EVENT: 'string',
      LIVE_PRESENCE_CSS: 'string',
      LIVE_PRESENCE_EVENT: 'string',
      LIVE_PRESENCE_HOTKEY_CODE: 'string',
      LIVE_PRESENCE_STYLE_ID: 'string',
      SYSTEM_SPACE_RENDER_EVENT: 'string',
      TRANSIT_RELAY_REPAIRED_EVENT: 'string',
      TRANSIT_RIDE_EVENT: 'string',
      attachLivePresence: 'function',
      buildAgentCliJoinCommand: 'function',
      buildSharedWorldInviteUrl: 'function',
      buildWorldModeToggleUrl: 'function',
      classifyPresenceOneillStrip: 'function',
      formatCoExplorerRoster: 'function',
      formatLivePresenceHealth: 'function',
      isSafeRelativeWorldUrl: 'function',
      isStrictCliRingKey: 'function',
      resolvePresenceOptionBPairCount: 'function',
      resolveStrictCliRingKey: 'function',
      shouldToggleLivePresencePill: 'function',
    };

    const barrelObj = livePresenceBootBarrel as Record<string, unknown>;
    expect(Object.keys(barrelObj).sort()).toEqual(Object.keys(expectedValues).sort());
    for (const [key, kind] of Object.entries(expectedValues)) {
      expect(typeof barrelObj[key], key).toBe(kind);
    }
  });

  it('keeps live-presence/boot.ts and every submodule <= 600 LOC with an acyclic import DAG', () => {
    const subfiles = readdirSync(SUBDIR)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => path.join(SUBDIR, f));
    const files = [BARREL_FILE, ...subfiles];
    expect(subfiles.length).toBeGreaterThanOrEqual(3);

    const fileSet = new Set(files);
    const adj = new Map<string, string[]>();

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, path.relative(DIR, file)).toBeLessThanOrEqual(600);
      adj.set(
        file,
        collectRelativeImports(file).filter((d) => fileSet.has(d)),
      );
    }

    const color = new Map<string, number>();
    const dfs = (node: string): void => {
      const c = color.get(node) ?? 0;
      if (c === 1) throw new Error(`Cycle detected involving ${path.relative(DIR, node)}`);
      if (c === 2) return;
      color.set(node, 1);
      for (const next of adj.get(node) ?? []) dfs(next);
      color.set(node, 2);
    };
    for (const file of files) dfs(file);
  });
});
