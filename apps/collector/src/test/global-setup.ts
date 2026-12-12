// Vitest global setup for `@arcward/collector` (#5184).
// Creates a single ephemeral temp directory shared across all worker test processes in this run
// for lazy single-flight D1 migration seeding (`src/test/d1-template.ts`), and removes it on exit.
// Pure unit tests that never call `startTestWorker()` pay ~0.1 ms total.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const D1_TEMPLATE_ROOT_ENV = 'ARCWARD_COLLECTOR_D1_TEMPLATE_ROOT';

export default function setup(): () => void {
  const root = mkdtempSync(join(tmpdir(), 'arcward-collector-d1-'));
  process.env[D1_TEMPLATE_ROOT_ENV] = root;
  return () => {
    delete process.env[D1_TEMPLATE_ROOT_ENV];
    rmSync(root, { recursive: true, force: true });
  };
}
