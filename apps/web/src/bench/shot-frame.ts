import { PROTOCOL_VERSION, type WorkerScope } from '@arcward/core';

interface ShotDevice {
  readonly queue: { onSubmittedWorkDone(): Promise<void> };
  readonly lost: Promise<{ message: string }>;
}

// The render worker announces firstFrame after queue.submit(), before SwiftShader has
// necessarily executed anything. Only fixed shots need to fence this submission; don't
// move the cold-start timestamp or pace frames in measured benchmark runs.
export function shotFrameScope(
  scope: WorkerScope & {
    removeEventListener?: WorkerScope['addEventListener'];
    cancelAnimationFrame?: (id: number) => void;
  },
  getDevice: () => ShotDevice | null,
): WorkerScope {
  async function confirmFrame(frame: unknown): Promise<void> {
    try {
      const device = getDevice();
      if (!device) throw new Error('no GPU device for first frame');
      const loss = await Promise.race([device.lost, device.queue.onSubmittedWorkDone()]);
      if (loss) throw new Error(`GPU device lost: ${loss.message}`);
      if (device !== getDevice()) throw new Error('GPU device changed during first frame');
      scope.postMessage(frame);
    } catch (error) {
      scope.postMessage({
        v: PROTOCOL_VERSION,
        type: 'fatal',
        reason: `Shot first frame: ${error}`,
      });
    }
  }

  return {
    crossOriginIsolated: scope.crossOriginIsolated,
    addEventListener: scope.addEventListener.bind(scope),
    ...(scope.removeEventListener && {
      removeEventListener: scope.removeEventListener.bind(scope),
    }),
    ...(scope.cancelAnimationFrame && {
      cancelAnimationFrame: scope.cancelAnimationFrame.bind(scope),
    }),
    ...(scope.requestAnimationFrame && {
      requestAnimationFrame: scope.requestAnimationFrame.bind(scope),
    }),
    postMessage(message, transfer) {
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'firstFrame'
      ) {
        void confirmFrame(message);
      } else {
        scope.postMessage(message, transfer);
      }
    },
  };
}
