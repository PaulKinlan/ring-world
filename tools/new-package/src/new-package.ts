// Creates a package stub that passes every repository check (plan section 2).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const GROUPS: readonly string[] = ['packages', 'apps', 'tools'];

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
  let name: string | undefined;
  let layerRaw: string | undefined;
  let group: 'packages' | 'apps' | 'tools' = 'packages';
  let purpose: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') continue;
    if (arg === '--layer' || arg === '--group' || arg === '--purpose') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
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
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(o.name)) throw new Error('name must be kebab-case');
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
    for (const entry of readdirSync(groupDir)) {
      const manifest = join(groupDir, entry, 'package.json');
      if (!existsSync(manifest)) continue;
      let other: string | undefined;
      try {
        other = (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`invalid JSON in ${relative(o.root, manifest)}: ${msg}`, { cause: err });
      }
      if (other === pkgName) throw new Error(`${pkgName} already exists in ${g}/${entry}`);
    }
  }
  const rawPurpose = o.purpose ?? 'TODO: one sentence on what this package is for.';
  const purpose =
    rawPurpose.replace(/[\r\n]+/g, ' ').trim() || 'TODO: one sentence on what this package is for.';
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
      test: 'vitest run --passWithNoTests',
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
