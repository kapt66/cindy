// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import i18n, { i18nReady } from '@/i18n';
import type { PsbStreamEvent } from '../../../../../shared/psb-remote-workspace';
import type { PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import { MekaRemoteTaskProvider } from '../../operations/MekaRemoteTaskProvider';
import { createMekaRemoteTaskFixture, mekaTaskRecord } from '../../operations/__tests__/mekaRemoteTaskFixture';
import { RemoteWorkspaceAdminConnection } from '../RemoteWorkspaceAdminConnection';
import { PSB_STREAM_FRAME_FLAG_KEYFRAME, PSB_STREAM_FRAME_TYPE } from '../../stream/psbStreamFrame';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

const mekaStreamStatus = {
  capability: true, active: true, width: 640, height: 360, fps: 30, encoder: 'avc1.64001f',
  desktopSession: 'running', reasonCode: null, lastErrorZh: null,
} as const;

function mekaStreamContext(workspaceId: string): PsbWorkspaceAdminContext {
  return {
    workspaceId, title: workspaceId, state: 'ready', clientName: 'Fixture', clientOnline: true,
    templateTitle: null, directoryName: 'fixture-project', occupancy: { occupied: true, byMe: true, personName: '' },
    source: 'session', viewerSessionId: null, desktopSession: null, reasonCode: null, lastErrorZh: null,
    stale: false, availability: 'live', staleReason: null, snapshotSavedAt: null, workspaceIdKnown: true,
  };
}

const mekaEvents = new Set<(event: PsbStreamEvent) => void>();
const mekaOnFrame = vi.fn();
const mekaTasks = createMekaRemoteTaskFixture();
const mekaBridge = {
  ...mekaTasks.bridge,
  adminContext: vi.fn(),
  onAdminContextChanged: () => () => {},
  adminStreamStatus: vi.fn(async () => ({ status: mekaStreamStatus })),
  adminStreamStart: vi.fn(async ({ workspaceId }: { workspaceId: string }) => ({
    workspaceId, viewerSessionId: `viewer-${workspaceId}`, status: mekaStreamStatus,
  })),
  adminStreamStop: vi.fn(async (_input: { workspaceId: string }) => {}),
  onAdminStreamEvent: (handler: (event: PsbStreamEvent) => void) => {
    mekaEvents.add(handler);
    return () => mekaEvents.delete(handler);
  },
  occupyWorkspace: vi.fn(async (_input: { workspaceId: string }) => ({ workspace: {} })),
  releaseWorkspace: vi.fn(),
  openWebWorkspace: vi.fn(),
};

let mekaOutput: VideoDecoderInit['output'] | undefined;
class MekaFixtureVideoDecoder {
  state = 'unconfigured';
  decodeQueueSize = 0;

  constructor(init: VideoDecoderInit) {
    mekaOutput = init.output;
  }

  configure() { this.state = 'configured'; }
  close() { this.state = 'closed'; }
  decode() {}
}

function mekaPacket(kind: 'config' | 'keyframe') {
  return kind === 'config'
    ? new Uint8Array([PSB_STREAM_FRAME_TYPE.config, 0, 0, 1, 1, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0x00]).buffer
    : new Uint8Array([PSB_STREAM_FRAME_TYPE.video, PSB_STREAM_FRAME_FLAG_KEYFRAME, 0, 1, 0, 0, 0, 2, 0x65, 0x88]).buffer;
}

function mekaEmitFrame(workspaceId: string, payload: ArrayBuffer) {
  for (const handle of mekaEvents) handle({ type: 'frame', sessionId: `viewer-${workspaceId}`, payload });
}

function mekaPaint(width = 640) {
  mekaOutput?.({ displayWidth: width, displayHeight: 360, codedWidth: width, close() {} } as VideoFrame);
}

function mekaFindStart() {
  return screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }) as HTMLButtonElement;
}

function mekaFindDialog() {
  return screen.getByRole('dialog', { name: i18n.t('remoteWorkspace.session.start') });
}

// Unit: real admin connection, task, player and dialog; only the preload and browser video primitives are replaced.
describe('Meka admin stream execution', () => {
  beforeEach(async () => {
    await i18nReady;
    await i18n.changeLanguage('en');
    vi.clearAllMocks();
    mekaTasks.clear();
    mekaBridge.mekaTaskDispatch.mockReset().mockImplementation(async (input) => ({
      task: mekaTaskRecord(input), attached: false,
    }));
    vi.stubGlobal('electronAPI', { psbRemote: mekaBridge });
    vi.stubGlobal('VideoDecoder', MekaFixtureVideoDecoder);
    vi.stubGlobal('EncodedVideoChunk', class {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: mekaOnFrame,
    } as unknown as CanvasRenderingContext2D);
    mekaOutput = undefined;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });


  function mekaView(context: PsbWorkspaceAdminContext) {
    return <ConfirmDialogProvider><MekaRemoteTaskProvider workspaceId={context.workspaceId} clientId="pc">
      <RemoteWorkspaceAdminConnection key={context.workspaceId} context={context} />
    </MekaRemoteTaskProvider></ConfirmDialogProvider>;
  }

  it('attaches the viewer only after PSB succeeds, and waits for a usable picture to show streaming', async () => {
    render(mekaView(mekaStreamContext('alpha')));
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(mekaBridge.mekaTaskDispatch).toHaveBeenCalledTimes(1));
    expect(mekaFindDialog()).toBeTruthy();
    expect(mekaBridge.adminStreamStart).not.toHaveBeenCalled();
    const task = mekaTaskRecord(mekaBridge.mekaTaskDispatch.mock.calls[0][0], { state: 'succeeded' });
    await act(async () => mekaTasks.push({ type: 'task.settled', workspaceId: 'alpha', task }));
    expect(mekaBridge.adminStreamStart).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'alpha', mekaViewerOnly: true });
    act(() => {
      mekaEmitFrame('other', mekaPacket('config'));
      mekaEmitFrame('alpha', new ArrayBuffer(1));
    });
    expect(mekaOutput).toBeUndefined();
    act(() => {
      mekaEmitFrame('alpha', mekaPacket('config'));
      mekaEmitFrame('alpha', mekaPacket('keyframe'));
      mekaPaint(0);
    });
    expect(mekaOnFrame).not.toHaveBeenCalled();
    await act(async () => mekaPaint());
    expect(mekaOnFrame).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop'), hidden: true })).toBeTruthy();
  });

  it('attaches to an already running desktop and stops only this viewer', async () => {
    mekaBridge.mekaTaskDispatch.mockImplementationOnce(async (input) => ({
      task: mekaTaskRecord(input, { state: 'succeeded' }), attached: true,
    }));
    render(mekaView({ ...mekaStreamContext('alpha'), desktopSession: 'running' }));
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(mekaBridge.adminStreamStart).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'alpha', mekaViewerOnly: true,
    }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') }));
    await waitFor(() => expect(mekaBridge.adminStreamStop).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'alpha' }));
    expect(mekaBridge.mekaTaskDispatch.mock.calls.map(([input]) => input.commandId)).toEqual(['session.start']);
    expect(mekaFindStart()).toBeTruthy();
  });

  it('retains the PSB failure and log in the same execution window without starting a viewer', async () => {
    render(mekaView(mekaStreamContext('alpha')));
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(mekaBridge.mekaTaskDispatch).toHaveBeenCalledTimes(1));
    const request = mekaBridge.mekaTaskDispatch.mock.calls[0][0];
    const task = mekaTaskRecord(request, { state: 'failed', errorZh: 'Set the Unity version first', lastLogSeq: 1 });
    await act(async () => {
      mekaTasks.push({ type: 'task.log', workspaceId: 'alpha', taskId: task.taskId, truncated: false,
        entries: [{ seq: 1, ts: 1, stream: 'stderr', text: 'Unity version unavailable' }] });
      mekaTasks.push({ type: 'task.settled', workspaceId: 'alpha', task });
    });
    expect(within(mekaFindDialog()).getByText('Unity version unavailable')).toBeTruthy();
    expect(within(mekaFindDialog()).getByRole('alert').textContent).toBe('Set the Unity version first');
    expect(mekaBridge.adminStreamStart).not.toHaveBeenCalled();
  });

  it('drops the old desktop task when the workspace changes before it settles', async () => {
    const mounted = render(mekaView(mekaStreamContext('alpha')));
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(mekaBridge.mekaTaskDispatch).toHaveBeenCalledTimes(1));
    mounted.rerender(mekaView(mekaStreamContext('beta')));
    await act(async () => mekaTasks.push({ type: 'task.settled', workspaceId: 'alpha',
      task: mekaTaskRecord(mekaBridge.mekaTaskDispatch.mock.calls[0][0], { state: 'succeeded' }) }));
    expect(mekaBridge.adminStreamStart).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
