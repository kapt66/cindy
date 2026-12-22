import { contextBridge, ipcRenderer } from 'electron';
import { createGhostPageBridge } from '../shared/ghostPageBridge';
import type { PsbRemoteProjectRequest } from '../shared/mcpr-plugin-capability';

const bridge = createGhostPageBridge({
  supportsDownloadConfirm: true,
  ping: () => ipcRenderer.invoke('ghost-pipe:ping'),
  send: payload => ipcRenderer.invoke('ghost-pipe:send', payload),
});
ipcRenderer.on('ghost-pipe:message', (_event, payload: unknown) => bridge.deliver(payload));

const mekaPipe = {
  reveal: (req: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke('ghost-pipe:send', { ...req, type: 'reveal-request' }),
  mcpr: {
    status: (): Promise<unknown> =>
      ipcRenderer.invoke('ghost-pipe:send', { type: 'mcpr-request', operation: 'status' }),
    configureLogin: (): Promise<unknown> =>
      ipcRenderer.invoke('ghost-pipe:send', {
        type: 'mcpr-request',
        operation: 'configure-login',
      }),
    call: (request: Record<string, unknown>): Promise<unknown> =>
      ipcRenderer.invoke('ghost-pipe:send', {
        type: 'mcpr-request',
        operation: 'call',
        request,
      }),
    local: (input: Record<string, unknown>): Promise<unknown> =>
      ipcRenderer.invoke('ghost-pipe:send', {
        type: 'mcpr-request',
        operation: 'local',
        input,
      }),
    psb: (input: PsbRemoteProjectRequest): Promise<unknown> =>
      ipcRenderer.invoke('ghost-pipe:send', { type: 'mcpr-request', operation: 'psb', input }),
  },
};

contextBridge.exposeInMainWorld('cindy', { ...bridge.api, ...mekaPipe });
