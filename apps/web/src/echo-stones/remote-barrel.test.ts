import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as remote from './remote.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REMOTE_DIR = path.join(HERE, 'remote');
const SUBMODULES = [
  'types.ts',
  'validators.ts',
  'parsers.ts',
  'audio-ops.ts',
  'stone-ops.ts',
] as const;

describe('echo-stones/remote barrel split invariants', () => {
  it('re-exports every runtime symbol expected by callers', () => {
    expect(remote.ECHO_STONES_ENDPOINT_PREFIX).toBe('/_/w/');
    expect(remote.ECHO_STONE_REGION_EDGE_M).toBe(2048);
    expect(remote.ECHO_STONE_MAX_REGION_COORD).toBe(1_000_000_000);
    expect(remote.ECHO_STONE_BORDER_MARGIN_M).toBe(64);
    expect(remote.ECHO_STONE_MAX_AUDIO_BYTES).toBe(131_072);
    expect(remote.ECHO_STONE_MAX_TRANSCRIPT_LEN).toBe(280);
    expect(remote.ECHO_STONE_MAX_REASON_LEN).toBe(120);
    expect(remote.ECHO_STONE_DEFAULT_POLL_MS).toBe(60_000);
    expect(remote.ECHO_STONE_MAX_POLL_MS).toBe(3_600_000);
    expect(remote.ECHO_STONE_DEFAULT_LIMIT).toBe(200);
    expect(remote.ECHO_STONE_MAX_LIMIT).toBe(500);
    expect(remote.ECHO_STONE_MAX_CACHED_STONES).toBeGreaterThan(0);
    expect(remote.DEFAULT_ECHO_AUTHOR_ID).toBe('explorer-local');
    expect(remote.DEFAULT_ECHO_REPORT_REASON).toBe('inappropriate');
    expect(remote.ECHO_STONE_AUDIO_CONTENT_TYPES).toEqual(['audio/ogg', 'audio/webm']);

    const exportedFns: readonly (readonly [string, unknown])[] = [
      ['isSharedWorldPathname', remote.isSharedWorldPathname],
      ['detectSharedEchoWorld', remote.detectSharedEchoWorld],
      ['isValidEchoAudioKey', remote.isValidEchoAudioKey],
      ['isValidEchoObjectId', remote.isValidEchoObjectId],
      ['isValidEchoRingKey', remote.isValidEchoRingKey],
      ['sanitizeEchoTextField', remote.sanitizeEchoTextField],
      ['regionForEchoPos', remote.regionForEchoPos],
      ['regionsNearEchoPos', remote.regionsNearEchoPos],
      ['validateClientEchoAudio', remote.validateClientEchoAudio],
      ['parseRemoteEchoStoneRecord', remote.parseRemoteEchoStoneRecord],
      ['parseRegionEchoStonesResponse', remote.parseRegionEchoStonesResponse],
      ['createSharedEchoStonesClient', remote.createSharedEchoStonesClient],
    ];
    for (const [name, value] of exportedFns) {
      expect(typeof value, `${name} should be exported`).toBe('function');
    }
  });

  it('keeps remote.ts and all remote/*.ts submodules at <= 600 LOC with an acyclic import graph', () => {
    const barrelLoc = fs.readFileSync(path.join(HERE, 'remote.ts'), 'utf8').split('\n').length;
    expect(barrelLoc).toBeLessThanOrEqual(600);

    const edges = new Map<string, string[]>();
    for (const file of SUBMODULES) {
      const fullPath = path.join(REMOTE_DIR, file);
      const src = fs.readFileSync(fullPath, 'utf8');
      expect(src.split('\n').length).toBeLessThanOrEqual(600);

      const deps: string[] = [];
      for (const match of src.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
        const target = match[1];
        if (target) deps.push(target);
      }
      edges.set(file, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (node: string): void => {
      expect(visiting.has(node)).toBe(false);
      if (visited.has(node)) return;
      visiting.add(node);
      for (const dep of edges.get(node) ?? []) {
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const file of SUBMODULES) visit(file);
  });
});
