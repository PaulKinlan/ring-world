import { expect, it } from 'vitest';

it('loads the standalone water workbench and paints both maps', async () => {
  const frame = document.createElement('iframe');
  frame.src = '/workbench/water.html';
  const loaded = new Promise<void>((resolve) => {
    frame.onload = () => resolve();
  });
  document.body.append(frame);
  try {
    await loaded;
    const page = frame.contentDocument;
    expect(page?.querySelector('#metrics')?.textContent).toContain('Ring Sea Share');
    for (const id of ['stripCanvas', 'regionCanvas']) {
      const canvas = page?.querySelector<HTMLCanvasElement>(`#${id}`);
      const pixel = canvas?.getContext('2d')?.getImageData(10, 10, 1, 1);
      expect(pixel?.data[3], id).toBeGreaterThan(0);
    }
  } finally {
    frame.remove();
  }
});
