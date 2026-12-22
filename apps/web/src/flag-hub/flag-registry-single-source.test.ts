// One source for URL flags and the settings UI (the Flag Hub). Every `?flags=` name the code reads must be registered in one of the two places the Flag Hub is built from: a page flag file under `src/flags/` (`allFlags()`) or a render pass (`PASS_METADATA`, mirrored by `RENDER_PASS_FLAGS`). A name read in code but registered in neither works from a hand-typed link and appears nowhere in the settings UI, so it is hidden, and a rename of one side silently orphans the other.
import { PASS_METADATA } from '@arcward/render';
import * as worldgen from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { allFlags } from '../skeleton/flags.ts';
import { RENDER_PASS_FLAGS } from './render-pass-flags.ts';

/** The raw text of every non-test source file the scan covers, keyed by its path from this file. */
const SOURCES: Record<string, string> = {
  ...import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts', '!../**/*.bench.ts'], {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
  ...import.meta.glob<string>(
    ['../../../../packages/render/src/**/*.ts', '!../../../../packages/render/src/**/*.test.ts'],
    { eager: true, query: '?raw', import: 'default' },
  ),
};

/** `export const X_FLAG = 'name'`: the one form a module uses to name a flag it reads. */
const FLAG_CONSTANT =
  /\b(?:export\s+)?const\s+[A-Z][A-Z0-9_]*_FLAG\s*(?::\s*[\w<>[\]| ]+)?=\s*'([a-z0-9-]+)'/g;
/** Also recognise `const list = Array.isArray(flags) ? flags : []` without treating every list as flags. */
const FLAG_ALIAS = /\bconst\s+(\w+)\s*=\s*Array\.isArray\((\w*[fF]lags)\)\s*\?\s*\2\b/g;
const FLAG_READ =
  /\b(\w+)\??\.(?:includes|has)\(\s*(?:'([a-z0-9-]+)'|(?:\w+\.)?([A-Z][A-Z0-9_]*_FLAG))\s*\)/g;
// Resolve package constants at their use sites, not every flag a package happens to export.
const worldgenExports = new Map(Object.entries(worldgen));

/**
 * Names read in code that are deliberately not settings: each is a URL-only or umbrella switch with its own documented control, never a feature the Flag Hub should list. Keep this empty unless a name truly has no settings surface; the reason goes beside the entry.
 */
const NOT_A_SETTING: Readonly<Record<string, string>> = {
  'tree-of-life':
    'URL override for the amber-hollow reference look; other rings already use the biosphere without this token (#6543)',
  'no-tree-of-life':
    'forces the reference look on any ring; removing tree-of-life instead restores the ring-specific default (#6543)',
  'no-province-mutations':
    'surface A/B comparison within an active biosphere, not an independent province-mutations flag (#6543)',
  'scenery-high-only':
    'worker-only sentinel `startSkeleton` adds itself; a user never sets it (#5008)',
  'compat-level-render':
    'render-only sentinel that starts the renderer at the WebGPU compatibility level (#7359); the page adds it itself when only a compatibility adapter exists, and the setting is the page flag `compat-level` (#7360)',
  'wb-trees-only': 'read only by the trees workbench worker, a developer tool with no page',
  'hiz-cull':
    'staged worker flag (`@arcward/render` `frame/nextgen-hooks.ts`, #5376); follow-up web flag PR removes this entry after #5557/#5560 land',
  'taau-reactive':
    'staged worker flag (`@arcward/render` `frame/nextgen-hooks.ts`, #5376); follow-up web flag PR removes this entry after #5557/#5560 land',
  'froxel-volumetrics':
    'staged worker flag (`@arcward/render` `frame/nextgen-hooks.ts`, #5376); follow-up web flag PR removes this entry after #5557/#5560 land',
  'no-modular-fauna':
    'A/B fallback opt-out switch for modular MorphologyGenome fauna meshes under `?flags=fauna` (`packages/render/src/fauna/modular-atlas.ts`, `apps/web/src/fauna/render-bridge.ts`, `apps/web/src/fauna/boot.ts`, #5675/#5744); kept out of Flag Hub defaults under the #5445 `MAX_DEFAULT_ON_FLAGS` ceiling',
};

function* flagNames(text: string): Generator<string> {
  for (const [, name] of text.matchAll(FLAG_CONSTANT)) if (name) yield name;
  const aliases = new Set(Array.from(text.matchAll(FLAG_ALIAS), (match) => match[1]));
  for (const [, receiver, literal, constant] of text.matchAll(FLAG_READ)) {
    // A worker can retain the validated array as flagList and read it after a lazy import.
    if (!receiver) continue;
    if (!/[fF]lag(?:s|List)$/.test(receiver) && !aliases.has(receiver)) continue;
    const name = constant ? worldgenExports.get(constant) : literal;
    if (typeof name === 'string') yield name;
  }
}

function flagsReadInCode(): Map<string, string[]> {
  const readBy = new Map<string, string[]>();
  for (const [file, text] of Object.entries(SOURCES)) {
    for (const name of flagNames(text)) {
      const files = readBy.get(name) ?? [];
      files.push(file);
      readBy.set(name, files);
    }
  }
  return readBy;
}

describe('URL flags and the Flag Hub share one registry', () => {
  const registered = new Set<string>([
    ...allFlags().map((f) => f.name),
    ...Object.values(PASS_METADATA).flatMap((m) => (m.flag === undefined ? [] : [m.flag])),
    ...RENDER_PASS_FLAGS.map(([, flag]) => flag),
  ]);

  const read = flagsReadInCode();

  it('finds the flag reads it is meant to police', () => {
    // A scan that matched nothing would let every unregistered flag through.
    expect(read.size).toBeGreaterThan(50);
    expect(read.has('cylinder-light-sources') || read.has('weather')).toBe(true);
  });

  it('sees the worker’s worldgen constant and both biosphere opt-outs', () => {
    for (const name of ['tree-of-life', 'no-tree-of-life', 'no-province-mutations']) {
      expect(read.get(name), name).toContain('../integration/ring-biosphere.ts');
    }
  });

  it('resolves named imports through aliases without treating unrelated lists as flags', () => {
    const source = `
      const enabled = Array.isArray(flags) ? flags : [];
      enabled.includes(TREE_OF_LIFE_FLAG);
      enabled.includes('new-setting');
      list.includes('shader-f16');
    `;
    expect([...flagNames(source)]).toEqual(['tree-of-life', 'new-setting']);
  });

  it('lists every flag the code reads in the Flag Hub', () => {
    const hidden: string[] = [];
    for (const [name, files] of read) {
      if (registered.has(name) || Object.hasOwn(NOT_A_SETTING, name)) continue;
      // `no-<flag>` is the standard opt-out of a registered flag, which the Flag Hub writes when it is switched off.
      if (name.startsWith('no-') && registered.has(name.slice(3))) continue;
      hidden.push(`${name} (read in ${[...new Set(files)].join(', ')})`);
    }
    expect(
      hidden,
      'These flag names are read in code but registered neither as a page flag file (apps/web/src/flags/<task>.ts) nor as a render pass flag (PASS_METADATA), so the Flag Hub cannot show them. Register the flag or remove the read.',
    ).toEqual([]);
  });

  it('has no stale exemption', () => {
    for (const name of Object.keys(NOT_A_SETTING)) {
      expect(read.has(name), `${name} is exempt but no longer read`).toBe(true);
      expect(registered.has(name), `${name} is registered, drop its exemption`).toBe(false);
    }
  });
});
