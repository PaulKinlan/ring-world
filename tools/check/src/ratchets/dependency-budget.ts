// Rule 12 and Design 73. Tighten this set when removing a tool. Review any
// expansion in a dedicated dependencies PR, including same-count swaps.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readWorkspace } from '../workspace.ts';

const ROOT_TOOLS = new Set([
  '@biomejs/biome',
  '@types/node',
  '@vitest/browser',
  '@vitest/browser-playwright',
  '@webgpu/types',
  'playwright',
  'typescript',
  'vite',
  'vitest',
  'wrangler',
]);
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function checkDependencyBudget(root: string): string[] {
  const members = readWorkspace(root);
  const local = new Set(members.map((pkg) => pkg.name));
  const paths = members.map((pkg) => `${pkg.dir}/package.json`);
  if (existsSync(join(root, 'package.json'))) paths.push('package.json');
  const errors: string[] = [];
  for (const path of paths.sort()) {
    const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
    for (const section of SECTIONS) {
      for (const [name, spec] of Object.entries(manifest[section] ?? {})) {
        if (typeof spec === 'string') {
          // Match the actual workspace name, never a scope alone or an alias.
          if (local.has(name) && /^workspace:[*~^]$/.test(spec)) continue;
          if (
            path === 'package.json' &&
            section === 'devDependencies' &&
            ROOT_TOOLS.has(name) &&
            /^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(spec)
          )
            continue;
        }
        errors.push(
          `dependency-budget: ${path} ${section}.${name}` +
            ' — use workspace:* for a member or a platform API. Only approved, exactly pinned root dev tools are allowed (AGENTS.md rule 12).',
        );
      }
    }
  }
  return errors;
}
