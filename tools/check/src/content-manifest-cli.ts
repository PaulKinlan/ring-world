// CLI to generate or verify packages/content/src/workerd-manifest.generated.ts (#878).
// Usage:
//   node tools/check/src/content-manifest-cli.ts --check
//   node tools/check/src/content-manifest-cli.ts --write
import { resolve } from 'node:path';
import { checkContentManifest, writeContentManifest } from './content-manifest.ts';

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  const root = resolve(import.meta.dirname, '../../..');
  if (args.has('--write')) {
    const changed = writeContentManifest(root);
    console.log(
      changed
        ? 'updated workerd-manifest.generated.ts'
        : 'workerd-manifest.generated.ts is up to date',
    );
  } else {
    const errors = checkContentManifest(root);
    if (errors.length > 0) {
      for (const e of errors) console.error(e);
      process.exit(1);
    }
    console.log('content workerd manifest is up to date');
  }
}
