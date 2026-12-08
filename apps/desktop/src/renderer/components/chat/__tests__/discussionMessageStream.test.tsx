// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageStream } from '../MessageStream';
import type { ChatMessage } from '@/lib/makerChatStore';

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  i18n: { language: 'en' },
}) }));
vi.mock('@/features/device-link/stickySessionOrigin', async (original) => ({
  ...(await original<typeof import('@/features/device-link/stickySessionOrigin')>()),
  getStickySessionDeviceId: () => undefined,
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function row(id: string, content: unknown): ChatMessage {
  return { id, clientId:'client-'+id, role:'human_chat', content:JSON.stringify(content), createdAt:'2026-12-07T12:00:00Z' };
}

it('shows human chat and the mode notice, and forwards by persisted message ID', async () => {
  const post = vi.fn(async (_sessionId: string, payload: {clientId:string}) => ({ kind:'queued', clientId:payload.clientId }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('electronAPI', {
    sessionDiscussion: { post },
    onSelectionContextMenuAddToChat: () => () => {},
  });
  render(<MessageStream historyLoaded sessionId="task" workingDir="/game" messages={[
    row('mode',{kind:'mode-changed',mode:'group'}),
    row('discussion-row',{kind:'message',author:{userId:'guest',displayName:'Lin'},text:'Lin’s review note'}),
  ]} />);
  expect(screen.getByText('Team chat')).toBeTruthy();
  expect(screen.getByText('Lin')).toBeTruthy();
  expect(screen.getByText('Lin’s review note')).toBeTruthy();
  const forward = screen.getByRole('button',{name:'Send to AI'});
  fireEvent.click(forward);
  await waitFor(() => expect(post).toHaveBeenCalledWith('task',{
    clientId:expect.any(String),forwardMessageId:'discussion-row',
  }));
});

it.each([[false, true], [true, true], [false, false]])('falls back for malformed avatars and guards forwarding (readOnly=%s, canForwardToAI=%s)', (readOnly, canForwardToAI) => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const post = vi.fn();
  vi.stubGlobal('electronAPI', {sessionDiscussion:{post},onSelectionContextMenuAddToChat:()=>()=>{}});
  const {container}=render(<MessageStream historyLoaded readOnly={readOnly} canForwardToAI={canForwardToAI} sessionId="task" workingDir="/game" messages={[
    row('invalid-content', null),
    row('avatar-object',{kind:'message',author:{userId:'guest',displayName:'Lin',avatarUrl:{toString:0,valueOf:0}},text:'Plain note'}),
    row('avatar-url',{kind:'message',author:{userId:'guest',displayName:'Yi',avatarUrl:'file:///tmp/local.png'},text:'Second note'}),
  ]} />);
  expect(screen.getByText('Plain note')).toBeTruthy();
  expect(screen.getByText('Second note')).toBeTruthy();
  expect(screen.getByText('L')).toBeTruthy();
  expect(screen.getByText('Y')).toBeTruthy();
  expect(container.querySelector('article img')).toBeNull();
  expect(screen.queryAllByRole('button',{name:'Send to AI'})).toHaveLength(readOnly || !canForwardToAI ? 0 : 2);
  expect(post).not.toHaveBeenCalled();
});
