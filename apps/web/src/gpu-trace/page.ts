import { createTrustedModuleWorker } from '../skeleton/trusted-types.ts';
import renderUrl from '../workers/render.ts?worker&url';

// UA tokens are hints, not support checks. Keep only known browser names and majors.
export function browserHint(ua: string): string {
  const android = /Android\b/i.test(ua);
  const match =
    /SamsungBrowser\/(\d{1,3})\b/i.exec(ua) ??
    /EdgA?\/(\d{1,3})\b/i.exec(ua) ??
    /(?:Chrome|Firefox)\/(\d{1,3})\b/i.exec(ua);
  return `${android ? 'Android' : 'other OS'} ${/; wv\)/.test(ua) ? 'WebView ' : ''}${match?.[0] ?? 'unknown browser'}`;
}

export function showTrace(): void {
  const heading = document.createElement('h1');
  heading.textContent = 'WebGPU startup check';
  const note = document.createElement('p');
  note.textContent =
    'Local test only, not a game session. To share results, select and copy the text below.';
  const output = document.createElement('textarea');
  output.readOnly = true;
  output.setAttribute('aria-label', 'WebGPU diagnostic results');
  output.style.cssText = 'width:100%;height:65vh;box-sizing:border-box;font:16px monospace';
  document.body.style.cssText =
    'overflow:auto;box-sizing:border-box;padding:1rem;color:white;font:16px system-ui';
  document.body.replaceChildren(heading, note, output);
  function report(line: string): void {
    output.value += `${line}\n`;
    output.scrollTop = output.scrollHeight;
  }
  report(`UA hint: ${browserHint(navigator.userAgent)}`);
  report(`secure=${window.isSecureContext} isolated=${window.crossOriginIsolated}`);
  report(`page.gpu: property=${'gpu' in navigator} present=${!!navigator.gpu}`);
  if (!('gpu' in navigator)) {
    report('page gate: stopped');
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  let worker: Worker | undefined;
  let timer: number | undefined;
  function finish(line: string): void {
    clearTimeout(timer);
    worker?.terminate();
    report(line);
  }
  try {
    report('worker: starting');
    worker = createTrustedModuleWorker(renderUrl, 'gpu-trace');
    worker.onerror = () => finish('worker: error');
    worker.onmessageerror = () => finish('worker: message error');
    worker.onmessage = ({ data }) => {
      if (data === null) finish('check complete');
      else if (data === 'worker: probe failed') finish(data);
      else if (typeof data === 'string') report(data);
    };
    timer = window.setTimeout(() => finish('check timed out after 30s'), 30000);
    const offscreen = canvas.transferControlToOffscreen();
    worker.postMessage(offscreen, [offscreen]);
  } catch {
    finish(worker ? 'canvas: transfer failed' : 'worker: construction failed');
  }
}
