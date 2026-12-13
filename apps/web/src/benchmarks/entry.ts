// Standalone browser entry module for `/benchmarks` (zero imports from game engine packages).
import { mountBenchmarksPage } from './view.ts';

function boot(): void {
  const root = document.getElementById('benchmarks-root');
  if (!root) return;
  void mountBenchmarksPage(document, root);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
