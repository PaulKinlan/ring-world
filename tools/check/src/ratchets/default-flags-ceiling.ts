// Default-on feature-flag ceiling ratchet (#5445).
// Prevents silent flag sprawl by statically counting unique default-on flags across
// `apps/web/src/flags/*.ts` (`defaults:` / `defaultEnabled: true`), `RENDER_ONLY_DEFAULTS`,
// and `SCENERY_DEFAULT_FLAGS`. Demotion PRs lower `MAX_DEFAULT_ON_FLAGS`.
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stripFlagComments } from '../flag-source.ts';
import { readSnapshotText } from '../snapshot.ts';
import { listTs } from '../workspace.ts';

/**
 * Living-Ring Pillar 4B baseline (`#6449` / `#5375`, extending `#5907`):
 * `60` page flag files (`defaults:` / `defaultEnabled: true`, +1 for `living-ring`
 * `horizon-cues`, +1 for `day-thread`, which makes the finished but switched-off `signal-fires`,
 * `seed-carrying` and `ring-of-the-day` reachable without three defaults of their own, +1 for `arch-flight`, decision
 * 2026-12-22-arch-flight-is-earned, +1 for `ring-pulse`, decision 2026-12-24-ring-of-light-is-on) + `15` `RENDER_ONLY_DEFAULTS` +
 * `1` `SCENERY_DEFAULT_FLAGS` (`arch-optics`) = `76` unique default-on flags.
 */
export const MAX_DEFAULT_ON_FLAGS = 76;

export interface DefaultFlagsOptions {
  /** Override ceiling (primarily for unit tests). */
  readonly maxFlags?: number;
}

function extractPageFlagName(file: string, code: string): string {
  const consts = new Map<string, string>();
  for (const m of code.matchAll(/\bconst\s+([A-Z0-9_]+)\s*=\s*['"]([a-z0-9-]+)['"]/g)) {
    const k = m[1];
    const v = m[2];
    if (k && v) consts.set(k, v);
  }
  const lit = code.match(/\bname\s*:\s*['"]([a-z0-9-]+)['"]/);
  if (lit?.[1]) return lit[1];
  const ident = code.match(/\bname\s*:\s*([A-Z0-9_]+)/);
  if (ident?.[1]) {
    const resolved = consts.get(ident[1]);
    if (resolved) return resolved;
  }
  return basename(file, '.ts');
}

function extractArrayBlock(code: string, exportName: string): string {
  const idx = code.indexOf(exportName);
  if (idx < 0) return '';
  const eq = code.indexOf('=', idx);
  if (eq < 0) return '';
  const open = code.indexOf('[', eq);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code.charCodeAt(i);
    if (ch === 91) depth++;
    else if (ch === 93) {
      depth--;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  return '';
}

/** Verifies default-on feature flag count does not exceed `MAX_DEFAULT_ON_FLAGS`. */
export function checkDefaultFlagsCeiling(
  root: string,
  options: DefaultFlagsOptions = {},
): string[] {
  const maxFlags = options.maxFlags ?? MAX_DEFAULT_ON_FLAGS;
  const flagsDir = join(root, 'apps/web/src/flags');
  const defaultFlagsFile = join(root, 'apps/web/src/skeleton/default-flags.ts');
  const sceneryFile = join(root, 'apps/web/src/skeleton/scenery-defaults.ts');

  if (!existsSync(flagsDir) && !existsSync(defaultFlagsFile) && !existsSync(sceneryFile)) {
    return [];
  }

  const defaults = new Set<string>();
  let pageCount = 0;
  let renderOnlyCount = 0;
  let sceneryCount = 0;

  if (existsSync(flagsDir)) {
    for (const file of listTs(flagsDir)) {
      if (file.endsWith('.test.ts') || file.endsWith('.bench.ts')) continue;
      const source = readSnapshotText(file);
      if (!source.includes('defaults') && !source.includes('defaultEnabled')) continue;
      const code = stripFlagComments(source);
      if (/\bdefaults\s*:\s*\{/.test(code) || /\bdefaultEnabled\s*:\s*true\b/.test(code)) {
        defaults.add(extractPageFlagName(file, code));
        pageCount++;
      }
    }
  }

  if (existsSync(defaultFlagsFile)) {
    const block = extractArrayBlock(readSnapshotText(defaultFlagsFile), 'RENDER_ONLY_DEFAULTS');
    for (const m of block.matchAll(/\bname\s*:\s*['"]([a-z0-9-]+)['"]/g)) {
      if (m[1]) {
        defaults.add(m[1]);
        renderOnlyCount++;
      }
    }
  }

  if (existsSync(sceneryFile)) {
    const block = extractArrayBlock(readSnapshotText(sceneryFile), 'SCENERY_DEFAULT_FLAGS');
    for (const m of block.matchAll(/['"]([a-z0-9-]+)['"]/g)) {
      if (m[1]) {
        defaults.add(m[1]);
        sceneryCount++;
      }
    }
  }

  if (defaults.size <= maxFlags) return [];

  const names = [...defaults].sort();
  return [
    `default-flags-ceiling: found ${defaults.size} default-on flags (max ${maxFlags}; flags/: ${pageCount}, render-only: ${renderOnlyCount}, scenery: ${sceneryCount}): ${names.join(', ')}`,
  ];
}
