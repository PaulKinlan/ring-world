// One Rule-9 cap on every adapter (AGENTS.md rule 9): rejects a second, larger timing limit
// chosen by a software-adapter flag in `*.test.ts`, such as `toBeLessThan(isSoftware ? 50 : 5)`
// or `const capMs = isSw ? 50 : 2.5`. Sizes and frame counts picked by the flag are fine.
// Hardware GPU timestamps go through `assertHardwareGpuTimestampBudget`, which only logs on
// software adapters.
import { join, relative } from 'node:path';
import { stripNonCode } from './determinism.ts';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { GROUPS, listTs } from './workspace.ts';

// Flag names: `isSw*`, `isSoftware*`, `software`, `sw` and a `.software` field such as `tier.software`.
const SW_FLAG_NAME = String.raw`(?:[\w$]+\.)?(?:\bis(?:Sw|Software)[A-Za-z]*|\bsoftware|\bsw)`;
const SW_FLAG_SRC = String.raw`${SW_FLAG_NAME}\s*\?\s*[\d._]+\s*:\s*[\d._]+`;
const SW_LIMIT_RES: readonly RegExp[] = [
  new RegExp(String.raw`toBeLessThan(?:OrEqual)?\(\s*${SW_FLAG_SRC}`),
  new RegExp(
    String.raw`\b[\w$]*(?:cap|Cap|budget|Budget|limit|Limit|ceiling|Ceiling)[\w$]*\s*=\s*${SW_FLAG_SRC}`,
  ),
];
const MAYBE_RE = new RegExp(String.raw`${SW_FLAG_NAME}\s*\?`);

/** Checks one test file's code (comments and strings already blanked). */
export function checkSoftwareTimingLimitsInStripped(rel: string, code: string): string[] {
  const errors: string[] = [];
  const lines = code.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (SW_LIMIT_RES.some((re) => re.test(line))) {
      errors.push(
        `software-timing-limits: ${rel}:${i + 1}: timing limit picked by a software-adapter flag; use one Rule-9 10x cap on every adapter (AGENTS.md rule 9)`,
      );
    }
  }
  return errors;
}

/** Scans every `*.test.ts` under `apps/`, `packages/` and `tools/`. */
export function checkSoftwareTimingLimits(root: string): string[] {
  const errors: string[] = [];
  for (const group of GROUPS) {
    for (const file of listTs(join(root, group))) {
      if (!file.endsWith('.test.ts')) continue;
      if (!MAYBE_RE.test(readSnapshotText(file))) continue;
      const rel = relative(root, file).split('\\').join('/');
      errors.push(
        ...checkSoftwareTimingLimitsInStripped(rel, readSnapshotStrippedCode(file, stripNonCode)),
      );
    }
  }
  return errors;
}
