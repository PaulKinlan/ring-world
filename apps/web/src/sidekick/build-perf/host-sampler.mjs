// Keep procfs reads and timer wakes off both the preview server and renderer threads.
import { readFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';
import { stealTicks } from './host-timing.ts';

const wakes = [];
function sample() {
  const epochMs = performance.timeOrigin + performance.now();
  const steal = stealTicks(readFileSync('/proc/stat', 'utf8'));
  wakes.push({ epochMs, steal });
}

sample();
const timer = setInterval(sample, 5);
parentPort.once('message', () => {
  clearInterval(timer);
  sample();
  parentPort.postMessage(wakes);
});
parentPort.postMessage('ready');
