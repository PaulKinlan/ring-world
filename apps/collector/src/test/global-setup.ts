// Vitest global setup for `@arcward/collector` (#5184, #5691).
// Creates a single ephemeral temp directory shared across all worker test processes in this run
// for lazy single-flight D1 migration seeding (`src/test/d1-template.ts`), and removes it on exit
// or termination signals (`SIGINT`/`SIGTERM`). Pure unit tests pay ~0.1 ms total.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerEphemeralTempDir } from './d1-template.ts';

export const D1_TEMPLATE_ROOT_ENV = 'ARCWARD_COLLECTOR_D1_TEMPLATE_ROOT';

export default function setup(): () => void {
  const root = mkdtempSync(join(tmpdir(), 'arcward-collector-d1-'));
  const cleanup = registerEphemeralTempDir(root);
  process.env[D1_TEMPLATE_ROOT_ENV] = root;
  return () => {
    delete process.env[D1_TEMPLATE_ROOT_ENV];
    cleanup();
  };
}
