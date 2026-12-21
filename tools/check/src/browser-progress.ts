import { fileURLToPath } from 'node:url';

// Vitest automatically selects its minimal reporter under coding agents. It hides
// successful files, so a healthy SwiftShader run can outlast the silence watchdog.
export const browserReporters = [
  '--reporter=default',
  `--reporter=${fileURLToPath(import.meta.url)}`,
];

// Vitest queues the module before collection, so even a stalled import has a name.
// The accompanying default reporter prints its result and timing on completion.
export default class BrowserProgress {
  onTestModuleQueued(file: { relativeModuleId: string }): void {
    console.log(`[browser] starting ${file.relativeModuleId}`);
  }
}
