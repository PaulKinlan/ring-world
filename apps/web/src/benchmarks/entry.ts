// Browser entry point for the standalone `/benchmarks` page (apps/web/benchmarks/index.html).
// Loaded strictly as an external ES module from `'self'` (zero inline JS, zero engine imports).
import { mountBenchmarksPage } from './mount.ts';

if (typeof document !== 'undefined' && document.getElementById('bench-app') !== null) {
  void mountBenchmarksPage(document);
}
