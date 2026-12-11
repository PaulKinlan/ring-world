// Entry for season-preview.html. It sits next to the page because the dev server maps
// /wb/render/<file> to this folder only (found issue #4982).
import { mountSeasonPreviewWorkbench } from '../src/season-preview/workbench.ts';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('view') as HTMLCanvasElement;
const errBox = document.getElementById('err');
const showErr = (e: unknown): void => {
  if (!errBox) return;
  errBox.hidden = false;
  errBox.textContent = e instanceof Error ? e.message : String(e);
};
const size = (): void => {
  canvas.width = Math.max(1, Math.round(window.innerWidth || 1280));
  canvas.height = Math.max(1, Math.round(window.innerHeight || 720));
};
size();

try {
  const sheetMode = params.get('sheet') === '1';
  const handle = await mountSeasonPreviewWorkbench({
    canvas,
    statsEl: document.getElementById('stats'),
    dateEl: document.getElementById('date'),
    dial: document.getElementById('dial') as HTMLInputElement | null,
    playBtn: document.getElementById('btn-play') as HTMLButtonElement | null,
    reducedBtn: document.getElementById('btn-reduced') as HTMLButtonElement | null,
    leaveBtn: document.getElementById('btn-leave') as HTMLButtonElement | null,
    quality: params.get('quality') === 'high' ? 'high' : 'low',
    autoPlay: !sheetMode,
  });
  if (handle.fatal) showErr(handle.fatal);
  window.addEventListener('resize', () => {
    size();
    handle.renderer.resize(canvas.width, canvas.height, 1);
  });
  window.addEventListener('pagehide', () => handle.destroy(), { once: true });
  (globalThis as { __seasonPreviewWorkbench?: unknown }).__seasonPreviewWorkbench = handle;
  if (sheetMode) {
    const sheet = document.getElementById('sheet') as HTMLCanvasElement;
    sheet.hidden = false;
    handle.stepFrames(30);
    handle.contactSheet(sheet);
    document.body.dataset.sheet = 'done';
  }
} catch (e) {
  showErr(e);
}
