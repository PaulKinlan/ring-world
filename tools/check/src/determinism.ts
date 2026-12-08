// Generation packages must use only exactly specified arithmetic (plan section 3).
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { listTs } from './workspace.ts';

export const DETERMINISTIC_PACKAGES = [
  'packages/core',
  'packages/detmath',
  'packages/rng',
  'packages/noise',
  'packages/ringspec',
  'packages/light',
  'packages/worldgen',
];

const BANNED = [
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'exp',
  'expm1',
  'log',
  'log1p',
  'log2',
  'log10',
  'pow',
  'hypot',
  'cbrt',
  'random',
];
const BANNED_RE = new RegExp(
  `\\bMath\\.(${BANNED.join('|')})\\b|[\\w)\\]]\\s*\\*\\*\\s*[\\w(.]|\\bDate\\.now\\b|\\bnew Date\\b`,
  'g',
);

/** Test files may use Math.* freely (to compare against), so only non-test sources are checked. */
export function checkDeterminism(root: string, dirs = DETERMINISTIC_PACKAGES): string[] {
  const errors: string[] = [];
  for (const dir of dirs) {
    for (const file of listTs(resolve(root, dir, 'src'))) {
      if (file.endsWith('.test.ts') || file.endsWith('.bench.ts')) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith('*') || trimmed.startsWith('/*')) return; // block comments
        const code = line.replace(/\/\/.*$/, '');
        for (const m of code.matchAll(BANNED_RE)) {
          errors.push(
            `${relative(root, file)}:${i + 1}: '${m[0]}' is not deterministic across engines; use @arcward/detmath`,
          );
        }
      });
    }
  }
  return errors;
}
