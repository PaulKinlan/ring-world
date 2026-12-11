// Entry for hdr.html. It sits next to the page because the dev server maps
// /wb/render/<file> to this folder only: a page that imports ../src/... directly gets
// HTML back instead of a module (found issue #4982).
import { mountHdrWorkbench } from '../src/hdr/workbench.ts';

mountHdrWorkbench().catch((e: unknown) => {
  const box = document.getElementById('err');
  if (!box) return;
  box.style.display = 'block';
  box.textContent = e instanceof Error ? e.message : String(e);
});
