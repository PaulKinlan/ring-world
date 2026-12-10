// Verifies the local SHA-bound `pnpm check` receipt (invoked by `.githooks/pre-push`).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyCheckReceipt } from './receipt.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ZERO_SHA = /^0+$/;

/** Returns true if every stdin ref update line from git pre-push is a branch deletion. */
export function isDeletionOnlyPush(stdinText: string): boolean {
  const lines = stdinText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  return lines.every((line) => {
    const [, localSha] = line.split(/\s+/);
    return typeof localSha === 'string' && ZERO_SHA.test(localSha);
  });
}

function main() {
  if (process.env.ARCWARD_SKIP_PRE_PUSH === '1') {
    process.exit(0);
  }
  const args = process.argv.slice(2);
  const prePush = args.includes('--pre-push');
  if (prePush && !process.stdin.isTTY) {
    try {
      const stdinText = readFileSync(0, 'utf8');
      if (isDeletionOnlyPush(stdinText)) process.exit(0);
    } catch {
      // Ignore unreadable stdin; continue with HEAD verification.
    }
  }
  const res = verifyCheckReceipt(ROOT, {
    requireClean: true,
    requireOriginMainMerged: true,
  });
  if (res.ok && res.receipt) {
    console.log(
      `[pre-push] verified pnpm check receipt on ${res.receipt.shortSha} (${res.receipt.mode}, browser=${res.receipt.browser}, ${res.receipt.durationSec.toFixed(1)}s)`,
    );
    process.exit(0);
  }
  console.error('[pre-push] blocked push — local pnpm check receipt is missing or stale:');
  for (const reason of res.reasons) {
    console.error(`  - ${reason}`);
  }
  console.error(
    'Run `pnpm check --strict` on a clean commit (or bypass once with `git push --no-verify`).',
  );
  process.exit(1);
}

if (import.meta.main) main();
