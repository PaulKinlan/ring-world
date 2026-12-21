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

// Narrow, explicitly ratified member dependency exceptions (exact version pins only).
// Decision 2026-12-19-quickjs-wasm-dep-exception (#7217, #7193, Design 77 §6):
// QuickJS Wasm runtime for the lazy-loaded `?flags=sidekick-build` layout sandbox worker in apps/web.
const APPROVED_MEMBER_DEPS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'apps/web/package.json': {
    '@jitl/quickjs-wasmfile-release-sync': '0.32.0',
    'quickjs-emscripten-core': '0.32.0',
  },
};
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function checkDependencyBudget(root: string): string[] {
  const members = readWorkspace(root);
  const local = new Set(members.map((pkg) => pkg.name));
  const paths = members.map((pkg) => `${pkg.dir}/package.json`);
  if (existsSync(join(root, 'package.json'))) paths.push('package.json');
  const errors: string[] = [];
  for (const path of paths.sort()) {
    const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
    const approvedMemberDeps = Object.hasOwn(APPROVED_MEMBER_DEPS, path)
      ? APPROVED_MEMBER_DEPS[path]
      : undefined;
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
          if (
            section === 'dependencies' &&
            approvedMemberDeps !== undefined &&
            Object.hasOwn(approvedMemberDeps, name) &&
            approvedMemberDeps[name] === spec
          )
            continue;
        }
        errors.push(
          `dependency-budget: ${path} ${section}.${name}` +
            ' — use workspace:* for a member or a platform API. Only approved, exactly pinned root dev tools or ratified member exceptions are allowed (AGENTS.md rule 12).',
        );
      }
    }
  }
  return errors;
}
