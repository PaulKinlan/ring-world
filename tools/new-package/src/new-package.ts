// Creates a package stub that passes every repository check (plan section 2).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const GROUPS: readonly string[] = ['packages', 'apps', 'tools'];

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    } else if (code === 0x0a || code === 0x0d || code === 0x09) {
      out += ' ';
    }
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

export interface NewPackageOptions {
  root: string;
  name: string; // folder name, kebab-case
  layer: number;
  group?: 'packages' | 'apps' | 'tools';
  purpose?: string;
}

export interface ParsedCliArgs {
  name: string;
  layer: number;
  group: 'packages' | 'apps' | 'tools';
  purpose?: string;
}

/** Parses `pnpm new:package <name> --layer N [--group packages|apps|tools] [--purpose "..."]`. */
export function parseNewPackageArgs(argv: readonly string[]): ParsedCliArgs {
  const safeArgv = Array.isArray(argv) ? argv : [];
  let name: string | undefined;
  let layerRaw: string | undefined;
  let group: 'packages' | 'apps' | 'tools' = 'packages';
  let purpose: string | undefined;

  for (let i = 0; i < safeArgv.length; i++) {
    const arg = safeArgv[i];
    if (typeof arg !== 'string') continue;
    if (arg === '--') continue;
    if (arg === '--layer' || arg === '--group' || arg === '--purpose') {
      const next = safeArgv[i + 1];
      if (typeof next !== 'string' || next.startsWith('--')) {
        throw new Error(`${arg} needs a value`);
      }
      i++;
      if (arg === '--layer') layerRaw = next;
      else if (arg === '--group') {
        if (!GROUPS.includes(next)) {
          throw new Error(`group must be one of ${GROUPS.join(', ')}`);
        }
        group = next as 'packages' | 'apps' | 'tools';
      } else {
        purpose = next;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`unknown option ${arg}`);
    }
    if (name !== undefined) {
      throw new Error(`unexpected argument "${arg}"`);
    }
    name = arg;
  }

  const trimmedLayer = layerRaw?.trim();
  const layer =
    trimmedLayer !== undefined && trimmedLayer !== '' ? Number(trimmedLayer) : Number.NaN;
  if (!name || !Number.isSafeInteger(layer) || layer < 0) {
    throw new Error(
      'usage: pnpm new:package <name> --layer N [--group packages|apps|tools] [--purpose "..."]',
    );
  }
  return purpose === undefined ? { name, layer, group } : { name, layer, group, purpose };
}

export function newPackage(o: NewPackageOptions): string {
  if (!o || typeof o !== 'object' || Array.isArray(o)) {
    throw new Error('options must be an object');
  }
  if (typeof o.root !== 'string' || o.root.trim().length === 0 || o.root.includes('\0')) {
    throw new Error('root must be a non-empty path');
  }
  if (typeof o.name !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(o.name)) {
    throw new Error('name must be kebab-case');
  }
  if (!Number.isSafeInteger(o.layer) || o.layer < 0)
    throw new Error('layer must be a whole number');
  const group = o.group ?? 'packages';
  if (!GROUPS.includes(group)) throw new Error(`group must be one of ${GROUPS.join(', ')}`);
  const dir = join(o.root, group, o.name);
  if (existsSync(dir)) throw new Error(`${relative(o.root, dir)} already exists`);
  const pkgName = `@arcward/${group === 'tools' ? `tool-${o.name}` : o.name}`;
  for (const g of GROUPS) {
    const groupDir = join(o.root, g);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = join(groupDir, entry.name, 'package.json');
      if (!existsSync(manifest)) continue;
      let other: string | undefined;
      try {
        const parsed: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          Object.hasOwn(parsed, 'name') &&
          typeof (parsed as Record<string, unknown>).name === 'string'
        ) {
          other = (parsed as Record<string, unknown>).name as string;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`invalid JSON in ${relative(o.root, manifest)}: ${msg}`, { cause: err });
      }
      if (other === pkgName) throw new Error(`${pkgName} already exists in ${g}/${entry.name}`);
    }
  }
  const rawPurpose =
    typeof o.purpose === 'string' ? o.purpose : 'TODO: one sentence on what this package is for.';
  const purpose =
    stripControlChars(rawPurpose) || 'TODO: one sentence on what this package is for.';
  mkdirSync(join(dir, 'src'), { recursive: true });
  const pkg = {
    name: pkgName,
    version: '0.0.0',
    private: true,
    type: 'module',
    description: purpose,
    exports: { '.': './src/index.ts' },
    arcward: { layer: o.layer },
    scripts: {
      typecheck: 'tsc --noEmit -p tsconfig.json',
      lint: 'biome check .',
      test: 'node ../../tools/check/src/run-vitest.ts run --passWithNoTests',
    },
  };
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  const tsconfig = {
    extends: relative(dir, join(o.root, 'tsconfig.base.json')),
    include: ['src/**/*.ts', 'workbench/**/*.ts', '*.config.ts'],
  };
  writeFileSync(join(dir, 'tsconfig.json'), `${JSON.stringify(tsconfig, null, 2)}\n`);
  writeFileSync(
    join(dir, 'src', 'index.ts'),
    `// ${pkgName}: ${purpose}\n// Public entry point. Other packages may import only from here.\nexport {};\n`,
  );
  writeFileSync(
    join(dir, 'AGENTS.md'),
    `# ${pkgName}\n\n${purpose}\n\n- **Layer:** ${o.layer}. May depend only on packages of a lower layer.\n- **Plan:** \`docs/plan/2026-12-08-implementation-plan.md\`.\n\n## Contract\n\nThe public API is whatever \`src/index.ts\` exports.\n\n## Test in under 30 seconds\n\n\`\`\`\npnpm test ${o.name}\n\`\`\`\n\n## Do not touch\n\nFiles outside this folder.\n`,
  );
  return dir;
}
