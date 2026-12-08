// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, render, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeviceLinkError, SHARED_TASK_CAPABILITY, SHARED_TASK_DISCUSSION_MODE_CAPABILITY, sharedTaskHostPeer } from '@cindy/device-link';
import { formatRemoteError } from '@cindy/maker-shared/device-link-contract';
import type { DeviceLinkContextValue } from '../device-link/DeviceLinkContext';
import {
  DiscussionModeChangedError, discussionAccessErrorCode, discussionChannels as channels, discussionMessageChannel,
  guardedDiscussionAgentSend, parseDiscussionState, readHumanChat, receiveDiscussionMode,
} from '../session/sessionDiscussion';
import { useSessionDiscussion } from '../session/useSessionDiscussion';
import { confirmDiscussionPost, sendDiscussionPost } from '../session/discussionPostReceipt';
import { buildMobileMessageRenderItems } from '../session/messageRenderModel';
import { HumanChatMessage } from '../session/HumanChatMessage';

const receipts = vi.hoisted(() => new Map<string, string>());
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    async getItem(key: string) { return receipts.get(key) ?? null; },
    async setItem(key: string, value: string) { receipts.set(key, value); },
    async removeItem(key: string) { receipts.delete(key); },
  },
}));

vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  return {
    View: ({ children }: { children: React.ReactNode }) => createElement('div', null, children),
    Text: ({ children }: { children: React.ReactNode }) => createElement('span', null, children),
  };
});
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }) }));
vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const peer = sharedTaskHostPeer('shared-id', 'host-id');
const group = { mode: 'group', executorRoleName: 'AI' } as const;
const agent = { mode: 'agent', executorRoleName: 'AI' } as const;

function link(capabilities: string[] = [SHARED_TASK_DISCUSSION_MODE_CAPABILITY]) {
  const invoke = vi.fn(async (_device: string, channel: string, args: unknown[]) => {
    if (channel === channels.post) {
      const { text, clientId } = args[1] as { text: string; clientId: string };
      return text.startsWith('@AI') ? { kind: 'queued', clientId } : { kind: 'human_chat', messageId: 'msg' };
    }
    return channel === channels.setMode && args[1] === 'agent' ? agent : group;
  });
  return {
    openLink: vi.fn(async () => ({ appVersion: '1', allowlistHash: 'hash', capabilities })),
    invoke: invoke as unknown as DeviceLinkContextValue['invoke'],
  };
}

function mount(transport: Parameters<typeof useSessionDiscussion>[0]['link'] = link(), initialAck: number | null = 1) {
  return renderHook(({ connectionEpoch, accountGeneration, subscriptionAck }) => useSessionDiscussion({
    deviceId: peer, sessionId: 'task', enabled: true, connectionEpoch, accountGeneration, subscriptionAck, link: transport,
  }), { initialProps: { connectionEpoch: 1, accountGeneration: 1, subscriptionAck: initialAck } });
}

describe('shared-task permission feedback', () => {
  // Evaluate the wired prop and delivery callback without mounting the native session shell.
  it.each([
    ['off', false], ['exclusive', false], ['free', true], [undefined, true],
  ] as const)('exposes the mode menu for access %s only when switching is allowed', (accessMode, available) => {
    const source = readFileSync('app/sessions/[sessionId].tsx', 'utf8');
    const expression = source.match(/discussionMode=\{([\s\S]*?)\}\r?\n\s+onLeaveSharing=/)?.[1];
    expect(expression).toBeDefined();
    const resolveMenu = new Function('discussion', 'sending', `return (${expression});`);
    const setMode = vi.fn(async () => {});
    const menu = resolveMenu({ state: { ...group, accessMode }, switching: false, setMode }, false);
    if (available) {
      expect(menu).toMatchObject({ mode: 'group', switching: false });
      menu.toggle();
      expect(setMode).toHaveBeenCalledExactlyOnceWith('agent');
    } else {
      expect(menu).toBeUndefined();
    }
  });

  it.each([
    [new DiscussionModeChangedError('COLLAB_EXCLUSIVE_OWNER_ONLY'), '当前为独占模式，仅发起人可向 AI 发送消息。'],
    [new Error('[PRECONDITION_FAILED] COLLAB_ACCESS_OFF'), 'sharedTask.unavailable'],
    [new DeviceLinkError('ACCESS_REVOKED', 'Membership removed'), 'sharedTask.unavailable'],
    [new DiscussionModeChangedError(), 'sharedTask.discussion.modeUnavailable'],
    [new Error('Other delivery error'), 'Other delivery error'],
  ])('describes outbox refusal %s', (error, expected) => {
    const source = readFileSync('src/session/MobileOutboxBridge.tsx', 'utf8');
    const callback = source.match(/describe: ([\s\S]*?),\r?\n\s+isEnqueueRefusal:/)?.[1];
    expect(callback).toBeDefined();
    const translate = (key: string, options?: { defaultValue: string }) => options?.defaultValue ?? key;
    const describeError = new Function('discussionAccessErrorCode', 'DiscussionModeChangedError', 'formatRemoteError', 'i18n',
      `return (${callback});`)(discussionAccessErrorCode, DiscussionModeChangedError, formatRemoteError, { t: translate, language: 'zh-CN' });
    expect(describeError(error)).toBe(expected);
  });
});

describe('shared task discussion mode', () => {
  it.each(['off', 'exclusive', 'free'] as const)('preserves %s access on reads and accepts legacy state without it', accessMode => {
    expect(parseDiscussionState({ ...agent, accessMode })).toEqual({ ...agent, accessMode });
    expect(parseDiscussionState(agent)).toEqual(agent);
  });

  it('blocks sends and mode changes when shared access is off', async () => {
    const transport = link();
    vi.mocked(transport.invoke).mockResolvedValueOnce({ ...group, accessMode: 'off' });
    const { result } = mount(transport);
    await act(async () => {});
    expect(result.current.state).toEqual({ ...group, accessMode: 'off' });
    expect(result.current.getRoute('plain')).toBe('COLLAB_ACCESS_OFF');
    await expect(result.current.setMode('agent')).rejects.toThrow('COLLAB_ACCESS_OFF');
    const release = vi.fn();
    await expect(result.current.post('plain', 'plain', release)).rejects.toThrow('COLLAB_ACCESS_OFF');
    expect(release).toHaveBeenCalledOnce();
    expect(transport.invoke).toHaveBeenCalledTimes(1);
  });

  it('allows ordinary team discussion in exclusive mode while preserving the AI restriction across pushes', async () => {
    const transport = link();
    vi.mocked(transport.invoke).mockResolvedValueOnce({ ...agent, accessMode: 'exclusive' });
    const { result } = mount(transport);
    await act(async () => {});
    expect(result.current.getRoute('hello')).toBe('COLLAB_EXCLUSIVE_OWNER_ONLY');
    await act(async () => receiveDiscussionMode(peer, { sessionId: 'task', ...group, accessMode: 'exclusive' }));
    expect(result.current.getRoute('hello @AIR')).toBe('group');
    expect(result.current.getRoute('hello @AI')).toBe('COLLAB_EXCLUSIVE_OWNER_ONLY');
    const released = vi.fn();
    await result.current.post('plain', 'hello @AIR', released);
    await expect(result.current.post('mention', 'hello @AI', released)).rejects.toThrow('COLLAB_EXCLUSIVE_OWNER_ONLY');
    expect(released).toHaveBeenCalledOnce();
    expect(transport.invoke).toHaveBeenCalledTimes(2);
    await act(async () => receiveDiscussionMode(peer, { sessionId: 'task', ...group, accessMode: 'free' }));
    expect(result.current.getRoute('@AI review this')).toBe('group');
    await result.current.post('allowed', '@AI review this', vi.fn());
    expect(transport.invoke).toHaveBeenCalledTimes(3);
  });

  it.each(['COLLAB_EXCLUSIVE_OWNER_ONLY', 'COLLAB_ACCESS_OFF', 'ACCESS_REVOKED'] as const)(
    'releases the pending receipt when the host explicitly rejects admission with %s', async code => {
      const transport = link();
      vi.mocked(transport.invoke).mockResolvedValueOnce({ ...group, accessMode: 'free' });
      const { result } = mount(transport);
      await act(async () => {});
      const refusal = code === 'ACCESS_REVOKED' ? new DeviceLinkError(code, 'access revoked') : new Error(`[PRECONDITION_FAILED] ${code}`);
      vi.mocked(transport.invoke).mockRejectedValueOnce(refusal);
      await act(async () => {
        expect(await sendDiscussionPost(code, 'client-id', release =>
          result.current.post('client-id', code === 'COLLAB_EXCLUSIVE_OWNER_ONLY' ? '@AI check this' : 'plain', release),
        )).toEqual({ kind: 'not-sent', error: refusal });
      });
      expect(await confirmDiscussionPost(code, vi.fn())).toBe('none');
      expect(result.current.state?.accessMode).toBe(code === 'COLLAB_EXCLUSIVE_OWNER_ONLY' ? 'exclusive' : 'off');
    },
  );

  it('preserves the original receipt when revocation interrupts a possibly written post', async () => {
    const transport = link();
    const { result } = mount(transport);
    await act(async () => {});
    const revoked = new DeviceLinkError('ACCESS_REVOKED', 'link closed');
    revoked.inFlight = true;
    vi.mocked(transport.invoke).mockRejectedValueOnce(revoked);
    await act(async () => {
      expect(await sendDiscussionPost('revoked-in-flight', 'first', release => result.current.post('first', 'plain', release)))
        .toEqual({ kind: 'unknown' });
    });
    const read = vi.fn(async () => []);
    expect(await confirmDiscussionPost('revoked-in-flight', read)).toBe('unknown');
    expect(read).toHaveBeenCalledExactlyOnceWith('first');
    receipts.delete('revoked-in-flight');
  });

  it('removes the pending receipt if access closes before the transport writes', async () => {
    const transport = link();
    const { result } = mount(transport);
    await act(async () => {});
    const write = vi.fn();
    vi.mocked(transport.invoke).mockImplementationOnce(async (_peer, _channel, _args, opts) => {
      receiveDiscussionMode(peer, { sessionId: 'task', ...group, accessMode: 'off' });
      try {
        opts?.preSend?.();
      } catch (error) {
        opts?.onNotSent?.();
        throw error;
      }
      write();
      return { kind: 'human_chat', messageId: 'unexpected' } as never;
    });
    await act(async () => {
      expect(await sendDiscussionPost('revoked-before-write', 'first', release => result.current.post('first', 'plain', release)))
        .toMatchObject({ kind: 'not-sent', error: { message: 'COLLAB_ACCESS_OFF' } });
    });
    expect(write).not.toHaveBeenCalled();
    expect(await confirmDiscussionPost('revoked-before-write', vi.fn())).toBe('none');
  });

  it('keeps legacy input and hides mode controls when the host did not negotiate discussion', async () => {
    const transport = link([SHARED_TASK_CAPABILITY]);
    const { result } = mount(transport);
    await act(async () => {});
    expect(result.current.state).toBeNull();
    expect(result.current.getRoute()).toBe('agent');
    expect(transport.invoke).not.toHaveBeenCalled();
    await act(async () => receiveDiscussionMode(peer, { sessionId: 'task', ...group }));
    expect(result.current.state).toBeNull();
  });

  it('uses the negotiated channels for plain discussion, mentions and mode switches', async () => {
    const transport = link();
    const { result } = mount(transport);
    await act(async () => {});
    expect(transport.invoke).toHaveBeenCalledWith(peer, channels.getMode, ['task'], { noResultCache: true });
    expect(result.current.state).toEqual(group);
    await act(async () => {
      await result.current.post('plain', 'team update', vi.fn());
      await result.current.post('request', '@AI review it', vi.fn());
      await result.current.setMode('agent');
    });
    expect(transport.invoke).toHaveBeenCalledWith(peer, channels.post, ['task', { clientId: 'plain', text: 'team update', expectedMode: 'group' }], expect.anything());
    expect(transport.invoke).toHaveBeenCalledWith(peer, channels.post, ['task', { clientId: 'request', text: '@AI review it', expectedMode: 'group' }], expect.anything());
    expect(transport.invoke).toHaveBeenCalledWith(peer, channels.setMode, ['task', 'agent'], expect.anything());
    expect(result.current.state).toEqual(agent);
    await expect(result.current.post('invalid', 'stay here', vi.fn())).rejects.toThrow();
  });

  it('uses the matching host push over a stale mode read and ignores other sessions and peers', async () => {
    let finish!: (value: unknown) => void;
    const transport = { ...link(), invoke: vi.fn(() => new Promise(resolve => { finish = resolve; })) as DeviceLinkContextValue['invoke'] };
    const { result } = mount(transport);
    await act(async () => {});
    await act(async () => {
      receiveDiscussionMode('another-host', { sessionId: 'task', ...group });
      receiveDiscussionMode(peer, { sessionId: 'other-task', ...group });
    });
    expect(result.current.state).toBeNull();
    await act(async () => { receiveDiscussionMode(peer, { sessionId: 'task', ...group }); finish(agent); });
    expect(result.current.state).toEqual(group);
  });

  it('checks for a mode push again when the transport actually sends a queued request', async () => {
    const transport = link();
    const { result } = mount(transport);
    await act(async () => {});
    const invoke = vi.mocked(transport.invoke);
    invoke.mockImplementationOnce(async (_peer, _channel, _args, opts) => {
      receiveDiscussionMode(peer, { sessionId: 'task', ...agent });
      opts?.preSend?.();
      return { kind: 'human_chat', messageId: 'unexpected' } as never;
    });
    await act(async () => { await expect(result.current.post('plain', 'team update', vi.fn())).rejects.toThrow('Discussion mode changed'); });
    expect(result.current.state).toEqual(agent);
  });

  it('releases an uncommitted post and refreshes mode when the host switches after the request is written', async () => {
    const transport = link();
    const { result } = mount(transport);
    await act(async () => {});
    const invoke = vi.mocked(transport.invoke);
    const onNotSent = vi.fn();
    invoke.mockImplementationOnce(async (_peer, channel, args, opts) => {
      expect(channel).toBe(channels.post);
      expect(args).toEqual(['task', { clientId: 'plain', text: 'team update', expectedMode: 'group' }]);
      opts?.preSend?.();
      // The transport wrote the request, then the host switched before admission. No push arrived.
      return { kind: 'mode_mismatch', mode: 'agent' } as never;
    });
    invoke.mockResolvedValueOnce(agent);
    await act(async () => {
      await expect(result.current.post('plain', 'team update', onNotSent)).rejects.toThrow('Discussion mode changed');
      expect(result.current.getRoute()).toBe('blocked');
    });
    expect(onNotSent).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls.map(([, channel]) => channel)).toEqual([channels.getMode, channels.post, channels.getMode]);
    expect(result.current.state).toEqual(agent);
  });

  it.each([[agent, group], [group, agent]] as const)('chooses the latest mode after draft flush from %j to %j', async (from, to) => {
    const transport = link();
    vi.mocked(transport.invoke).mockResolvedValueOnce(from);
    const { result } = mount(transport);
    await act(async () => {});
    const readAfterFlush = result.current.getRoute;
    let finishFlush!: () => void;
    const flush = new Promise<void>(resolve => { finishFlush = resolve; });
    const route = flush.then(readAfterFlush);
    await act(async () => {
      receiveDiscussionMode(peer, { sessionId: 'task', ...to });
      expect(readAfterFlush()).toBe(to.mode);
      finishFlush();
      expect(await route).toBe(to.mode);
    });
  });

  it('does not reuse a negative capability on a new connection while its handshake is pending', async () => {
    const transport = link([SHARED_TASK_CAPABILITY]);
    let finish!: (value: Awaited<ReturnType<typeof transport.openLink>>) => void;
    const { result, rerender } = mount(transport);
    await act(async () => {});
    expect(result.current.getRoute()).toBe('agent');
    transport.openLink.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    rerender({ connectionEpoch: 2, accountGeneration: 1, subscriptionAck: 2 });
    expect(result.current.getRoute()).toBe('blocked');
    await act(async () => finish({ appVersion: '2', allowlistHash: 'hash', capabilities: [SHARED_TASK_DISCUSSION_MODE_CAPABILITY] }));
    expect(result.current.getRoute()).toBe('group');
  });

  it('reads mode again after a topic ACK to cover missed pushes before subscription', async () => {
    const transport = link();
    const invoke = vi.mocked(transport.invoke);
    invoke.mockResolvedValueOnce(agent);
    const { result, rerender } = mount(transport, null);
    await act(async () => {});
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.current.getRoute()).toBe('blocked');
    // The host switched before the subscription and did not push to this client.
    rerender({ connectionEpoch: 1, accountGeneration: 1, subscriptionAck: 7 });
    await act(async () => {});
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.current.getRoute()).toBe('group');
  });

  it('stops a queued Agent send if a push switches the host to Team Chat before the transport writes', async () => {
    const transport = link();
    vi.mocked(transport.invoke).mockResolvedValueOnce(agent);
    const write = vi.fn();
    await expect(guardedDiscussionAgentSend(transport, peer, 'task', async preSend => {
      receiveDiscussionMode(peer, { sessionId: 'task', ...group });
      preSend();
      write();
    })).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['off', 'exclusive'] as const)('stops a queued Agent send when access changes to %s before writing', async accessMode => {
    const transport = link();
    vi.mocked(transport.invoke).mockResolvedValueOnce({ ...agent, accessMode: 'free' });
    const write = vi.fn();
    await expect(guardedDiscussionAgentSend(transport, peer, 'task', async preSend => {
      receiveDiscussionMode(peer, { sessionId: 'task', ...agent, accessMode });
      preSend();
      write();
    })).rejects.toThrow(accessMode === 'off' ? 'COLLAB_ACCESS_OFF' : 'COLLAB_EXCLUSIVE_OWNER_ONLY');
    expect(write).not.toHaveBeenCalled();
  });

  it('rechecks on reconnect and refuses a legacy fallback if the mode could not be read', async () => {
    const transport = link();
    const invoke = vi.mocked(transport.invoke);
    invoke.mockRejectedValueOnce(new Error('temporarily offline'));
    const { result, rerender } = mount(transport);
    await act(async () => {});
    expect(result.current.getRoute()).toBe('blocked');
    expect(result.current.state).toBeNull();
    rerender({ accountGeneration: 1, connectionEpoch: 2, subscriptionAck: 1 });
    await act(async () => {});
    expect(transport.openLink).toHaveBeenCalledTimes(2);
    expect(result.current.state).toEqual(group);
  });
});

describe('discussion rows', () => {
  it('projects talk and mode changes through the message list without creating user turns', () => {
    const message = { id: 'base', clientId: 'base', sessionId: 'task', toolUseId: null, createdAt: '2026-12-01T10:00:00Z' };
    const content = { kind: 'message', author: { userId: 'member', displayName: 'Lin' }, text: '<raw text>' };
    const items = buildMobileMessageRenderItems([
      { ...message, role: 'human_chat', content },
      { ...message, id: 'mode', clientId: 'mode', role: 'human_chat', content: { kind: 'mode-changed', mode: 'group' } },
    ]);
    expect(items).toMatchObject([
      { type: 'message', message: { kind: 'system', role: 'human_chat', body: '<raw text>' } },
      { type: 'message', message: { kind: 'system', role: 'human_chat' } },
    ]);
    expect(readHumanChat(content)).toEqual({ kind: 'message', author: 'Lin', text: '<raw text>' });
    expect(readHumanChat('legacy')).toMatchObject({ text: 'legacy' });
    expect(readHumanChat({ unknown: ['value'] })).toMatchObject({ text: '{"unknown":["value"]}' });
    const circular = { self: {} };
    circular.self = circular;
    expect(() => readHumanChat(circular)).not.toThrow();
  });

  it('renders sender, timestamp and literal text, with read-only legacy and mode notices', () => {
    const createdAt = '2026-12-01T10:00:00Z';
    const time = new Date(createdAt).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
    const view = render(<HumanChatMessage createdAt={createdAt} content={{ kind: 'message', text: '<b>team update</b>', author: { displayName: 'Lin' } }} />);
    expect(view.getByText('Lin · ' + time)).toBeTruthy();
    expect(view.getByText('<b>team update</b>')).toBeTruthy();
    expect(view.container.querySelector('b')).toBeNull();
    view.rerender(<HumanChatMessage createdAt="" content={{ kind: 'mode-changed', mode: 'group' }} />);
    expect(view.getByText('sharedTask.discussion.switchedToGroup')).toBeTruthy();
    view.rerender(<HumanChatMessage createdAt="" content={{ future: 'payload' }} />);
    expect(view.getByText('sharedTask.discussion.unknownAuthor')).toBeTruthy();
    expect(view.getByText('{"future":"payload"}')).toBeTruthy();
  });

  it('feeds dedicated change pushes into existing history without treating unrelated invalidations as rows', () => {
    const channel = 'local-db:messages:changed';
    expect(discussionMessageChannel(channel, { message: { role: 'human_chat' } })).toBe('local-db:messages:created');
    expect(discussionMessageChannel(channel, { sessionId: 'task' })).toBe(channel);
  });
});
