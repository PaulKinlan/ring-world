// Gate 3: app boot reaches lazy imports even when the test never imports a flag.
import { posix } from 'node:path';

const BOOT_NAMES = ['startApp', 'startBareRingView', 'attachLazyInput'];
const BOOT_CALL_RE = new RegExp(`(?<![\\w$])(${BOOT_NAMES.join('|')})\\s*(?:\\?\\.)?\\s*\\(`, 'g');

export function mightNeedDynamicImportSettled(rel: string, source: string): boolean {
  return (
    rel.startsWith('apps/web/src/') &&
    rel.endsWith('.test.ts') &&
    !rel.endsWith('.browser.test.ts') &&
    (source.includes('apply') || BOOT_NAMES.some((name) => source.includes(name)))
  );
}

// A direct input test can replace the only lazy module and await the controller's import promise.
function settlesMockedInput(rel: string, source: string, code: string, index: number): boolean {
  const controller = /\bconst\s+(\w+)\s*=\s*$/.exec(code.slice(0, index))?.[1];
  if (!controller) return false;
  // Another test may reuse the same controller name for a different attachment.
  const next = code.indexOf('attachLazyInput', index + 1);
  const scope = code.slice(index, next < 0 ? undefined : next);
  if (!new RegExp(`\\bawait\\s+${controller}\\.ready\\b`).test(scope)) return false;
  for (const mock of code.matchAll(/\bvi\.mock\s*\(/g)) {
    const args = source.slice(mock.index + mock[0].length);
    const spec = /^\s*['"](\.\.?\/[^'"\n]*input-boot\.ts)['"]\s*,/.exec(args)?.[1];
    if (spec && posix.join(posix.dirname(rel), spec) === 'apps/web/src/input-boot.ts') return true;
  }
  return false;
}

export function findBootImport(rel: string, source: string, code: string) {
  for (const call of code.matchAll(BOOT_CALL_RE)) {
    if (call[1] === 'attachLazyInput' && settlesMockedInput(rel, source, code, call.index))
      continue;
    return { index: call.index, name: call[1] };
  }
  return undefined;
}
