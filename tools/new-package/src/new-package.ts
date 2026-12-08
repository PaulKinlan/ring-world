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

export function newPackage(o: NewPackageOptions): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(o.name)) throw new Error('name must be kebab-case');
  if (!Number.isInteger(o.layer) || o.layer < 0) throw new Error('layer must be a whole number');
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
      const other = (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name;
      if (other === pkgName) throw new Error(`${pkgName} already exists in ${g}/${entry}`);
    }
  }
  const purpose = o.purpose ?? 'TODO: one sentence on what this package is for.';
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
