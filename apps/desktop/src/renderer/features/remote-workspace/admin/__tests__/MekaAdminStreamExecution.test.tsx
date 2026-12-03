// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import i18n, { i18nReady } from '@/i18n';
import { toast } from '@/lib/toast';
import type { PsbStreamEvent } from '../../../../../shared/psb-remote-workspace';
import type { PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import { RemoteWorkspaceAdminConnection } from '../RemoteWorkspaceAdminConnection';
import { FIRST_FRAME_TIMEOUT_MS } from '../useAdminStreamSession';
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
const mekaBridge = {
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

  it('only succeeds once the current decoder has actually drawn a usable picture', async () => {
    render(<RemoteWorkspaceAdminConnection context={mekaStreamContext('alpha')} />);
    fireEvent.click(mekaFindStart());
    expect(mekaFindDialog()).toBeTruthy();
    await waitFor(() => expect(within(mekaFindDialog()).getAllByText(i18n.t('remoteWorkspace.session.streamWaiting')).length).toBeGreaterThan(0));
    expect((within(mekaFindDialog()).getByRole('button', { name: i18n.t('mekaWorkspaceExecution.terminate') }) as HTMLButtonElement).disabled).toBe(true);
    act(() => {
      mekaEmitFrame('different', mekaPacket('config'));
      mekaEmitFrame('alpha', new ArrayBuffer(1));
    });
    expect(mekaFindDialog()).toBeTruthy();
    expect(mekaOutput).toBeUndefined();
    act(() => {
      mekaEmitFrame('alpha', mekaPacket('config'));
      mekaEmitFrame('alpha', mekaPacket('keyframe'));
      mekaPaint(0);
    });
    expect(mekaOnFrame).not.toHaveBeenCalled();
    expect(mekaFindDialog()).toBeTruthy();
    await act(async () => mekaPaint());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mekaOnFrame).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') })).toBeTruthy();
    expect(mekaBridge.adminStreamStart).toHaveBeenCalledOnce();
    expect(mekaBridge.adminStreamStop).not.toHaveBeenCalled();
  });

  it('reuses a pending start when the loading button reopens the window and keeps a safe prerequisite log', async () => {
    let mekaReject!: (reason: Error) => void;
    mekaBridge.adminStreamStart.mockImplementationOnce(() => new Promise((_, reject) => { mekaReject = reject; }));
    render(<RemoteWorkspaceAdminConnection context={mekaStreamContext('alpha')} />);
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(mekaBridge.adminStreamStart).toHaveBeenCalledOnce());
    fireEvent.click(within(mekaFindDialog()).getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const loading = mekaFindStart();
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.disabled).toBe(false);
    fireEvent.click(loading);
    expect(mekaFindDialog()).toBeTruthy();
    await act(async () => mekaReject(new Error('[PSB_UNITY_VERSION_UNSET] /secret/path?token=canary')));
    const hint = i18n.t('remoteWorkspace.admin.streamUnityVersionUnset');
    expect(within(within(mekaFindDialog()).getByRole('list', { name: i18n.t('mekaWorkspaceExecution.logs') })).getByText(hint)).toBeTruthy();
    expect(mekaFindDialog().textContent).not.toContain('canary');
    expect(within(mekaFindDialog()).queryByRole('button', { name: i18n.t('mekaWorkspaceExecution.terminate') })).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(mekaBridge.adminStreamStart).toHaveBeenCalledOnce();
    expect(mekaBridge.adminStreamStop).not.toHaveBeenCalled();
  });

  it('ignores old workspace replies and frames after the next workspace starts', async () => {
    let mekaReject!: (reason: Error) => void;
    mekaBridge.adminStreamStart.mockImplementationOnce(() => new Promise((_, reject) => { mekaReject = reject; }));
    const fixture = render(<RemoteWorkspaceAdminConnection context={mekaStreamContext('alpha')} />);
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(mekaBridge.adminStreamStart).toHaveBeenCalledWith({ workspaceId: 'alpha' }));
    fixture.rerender(<RemoteWorkspaceAdminConnection context={mekaStreamContext('beta')} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(within(mekaFindDialog()).getAllByText(i18n.t('remoteWorkspace.session.streamWaiting')).length).toBeGreaterThan(0));
    await act(async () => {
      mekaReject(new Error('[PSB_UNITY_VERSION_UNSET] old-receipt'));
      mekaEmitFrame('alpha', mekaPacket('config'));
      mekaEmitFrame('alpha', mekaPacket('keyframe'));
    });
    expect(mekaOutput).toBeUndefined();
    expect(mekaFindDialog().textContent).not.toContain(i18n.t('remoteWorkspace.admin.streamUnityVersionUnset'));
    expect(mekaBridge.adminStreamStop.mock.calls).toEqual([[{ workspaceId: 'alpha' }]]);
    await act(async () => setDataOwnerGeneration('meka-fixture-other-owner'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mekaBridge.adminStreamStop.mock.calls).toEqual([[{ workspaceId: 'alpha' }]]);
  });

  it('requires the existing occupancy confirmation and reports a decline without writing', async () => {
    mekaBridge.adminStreamStart.mockRejectedValueOnce(new Error('[PSB_WORKSPACE_NOT_OCCUPIED]'));
    render(<ConfirmDialogProvider><RemoteWorkspaceAdminConnection context={mekaStreamContext('alpha')} /></ConfirmDialogProvider>);
    fireEvent.click(mekaFindStart());
    const confirmation = await screen.findByRole('alertdialog');
    expect(screen.queryByRole('dialog', { name: i18n.t('remoteWorkspace.session.start') })).toBeNull();
    fireEvent.click(within(confirmation).getByRole('button', { name: i18n.t('remoteWorkspace.dialog.confirmOccupy.cancel') }));
    await waitFor(() => expect(within(mekaFindDialog()).getAllByText(i18n.t('mekaWorkspaceVcs.execution.state.cancelled')).length).toBeGreaterThan(0));
    expect(mekaBridge.adminStreamStart).toHaveBeenCalledOnce();
    expect(mekaBridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('keeps the current viewer on superseded but releases it once when the tab becomes hidden', async () => {
    const context = mekaStreamContext('alpha');
    const fixture = render(<RemoteWorkspaceAdminConnection context={context} active />);
    fireEvent.click(mekaFindStart());
    await waitFor(() => expect(mekaFindDialog().textContent).toContain(i18n.t('remoteWorkspace.session.streamWaiting')));
    act(() => {
      for (const handle of mekaEvents) handle({ type: 'closed', sessionId: 'viewer-alpha', reason: 'superseded' });
    });
    expect(mekaBridge.adminStreamStop).not.toHaveBeenCalled();
    expect(mekaFindDialog()).toBeTruthy();
    fixture.rerender(<RemoteWorkspaceAdminConnection context={context} active={false} />);
    await waitFor(() => expect(mekaBridge.adminStreamStop.mock.calls).toEqual([[{ workspaceId: 'alpha' }]]));
    await act(async () => {
      mekaEmitFrame('alpha', mekaPacket('config'));
      mekaEmitFrame('alpha', mekaPacket('keyframe'));
      mekaPaint();
    });
    expect(mekaOnFrame).not.toHaveBeenCalled();
    fixture.rerender(<RemoteWorkspaceAdminConnection context={context} active />);
    expect((await screen.findByTestId('remote-workspace-admin-stream-status')).textContent).toBe(i18n.t('remoteWorkspace.session.streamIdle'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mekaBridge.adminStreamStart).toHaveBeenCalledOnce();
    expect(mekaBridge.adminStreamStop).toHaveBeenCalledOnce();
  });

  it('retains deadline logs without asserting success or stopping the viewer', async () => {
    render(<RemoteWorkspaceAdminConnection context={mekaStreamContext('alpha')} />);
    vi.useFakeTimers();
    fireEvent.click(mekaFindStart());
    await act(async () => {});
    expect(mekaFindDialog().textContent).toContain(i18n.t('remoteWorkspace.session.streamWaiting'));
    await act(async () => vi.advanceTimersByTimeAsync(FIRST_FRAME_TIMEOUT_MS));
    expect(mekaFindDialog().textContent).toContain(i18n.t('mekaWorkspaceVcs.execution.state.unknown'));
    expect(mekaBridge.adminStreamStart).toHaveBeenCalledOnce();
    expect(mekaBridge.adminStreamStop).not.toHaveBeenCalled();
  });
});
