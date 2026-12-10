import { psbBridgeHasMethod, tryGetPsbRemoteBridge } from '../bridge';
import type { PsbWorkspaceAdminStreamInputRequest } from '../../../../shared/psb-workspace-admin';
import type { PsbRemoteBridge } from '../bridge';
import type { PsbStreamInputEvent } from '../stream/psbStreamInput';

export type PsbAdminStreamInputBridge = Pick<PsbRemoteBridge, 'adminStreamInput'>;

export function tryGetAdminStreamInputBridge(): PsbAdminStreamInputBridge | null {
  const bridge = tryGetPsbRemoteBridge();
  if (!psbBridgeHasMethod(bridge, 'adminStreamInput')) return null;
  return bridge as PsbAdminStreamInputBridge;
}

export type PsbAdminStreamCaptureBridge = Pick<PsbRemoteBridge, 'setAdminStreamCaptureActive'>;

export function tryGetAdminStreamCaptureBridge(): PsbAdminStreamCaptureBridge | null {
  const bridge = tryGetPsbRemoteBridge();
  if (!psbBridgeHasMethod(bridge, 'setAdminStreamCaptureActive')) return null;
  return bridge as PsbAdminStreamCaptureBridge;
}

export interface PsbStreamInputSender {
  send(event: PsbStreamInputEvent): void;
  dispose(): void;
}

export function createPsbStreamInputSender(input: {
  readonly workspaceId: string;
  readonly send: (input: PsbWorkspaceAdminStreamInputRequest) => Promise<void>;
  readonly onSendError?: (error: unknown) => void;
}): PsbStreamInputSender {
  let chain: Promise<void> = Promise.resolve();
  let disposed = false;
  return {
    send(event) {
      if (disposed) return;
      chain = chain.then(async () => {
        try {
          await input.send({
            workspaceId: input.workspaceId,
            event: event as unknown as Record<string, unknown>,
          });
        } catch (error) {
          input.onSendError?.(error);
        }
      });
    },
    dispose() {
      disposed = true;
    },
  };
}
