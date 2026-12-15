// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HistoryViewController } from '@cindy/maker-shared/message-window';
import { Provider as TooltipProvider } from '@radix-ui/react-tooltip';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageStream } from '../MessageStream';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import * as chatStore from '@/lib/makerChatStore';
import type { ChatMessage, HistoryChatMessage } from '@/lib/makerChatStore';
import { toast } from '@/lib/toast';

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  i18n: { language: 'en' },
}) }));
vi.mock('@/features/device-link/stickySessionOrigin', async (original) => ({
  ...(await original<typeof import('@/features/device-link/stickySessionOrigin')>()),
  getStickySessionDeviceId: () => undefined,
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function row(id: string, content: unknown): ChatMessage {
  return { id, clientId:'client-'+id, role:'human_chat', content:JSON.stringify(content), createdAt:'2026-12-07T12:00:00Z' };
}

it('shows persisted Meka review receipts below the assistant reply with its work steps collapsed', async () => {
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('electronAPI', { onSelectionContextMenuAddToChat: () => () => {} });
  const messages: ChatMessage[] = [
    { clientId: 'user', role: 'user', content: 'Request review' },
    { clientId: 'use', role: 'tool_use', toolUseId: 'p4', toolName: 'mcp__meka_submit__meka_p4_request_review', content: '' },
    { clientId: 'result', role: 'tool_result', toolUseId: 'p4', content: JSON.stringify({
      ok: true, kind: 'p4_review', jiraKey: 'GAME-12', summary: 'Fix startup', reviewId: '42',
    }) },
    { clientId: 'reply', role: 'assistant', content: 'The review is published.', turnCompleted: true },
  ];
  const mount = () => render(<MemoryRouter><ConfirmDialogProvider><TooltipProvider>
    <MessageStream historyLoaded sessionId="task" workingDir="/game" messages={messages} />
  </TooltipProvider></ConfirmDialogProvider></MemoryRouter>);
  const view = mount();
  const reply = await screen.findByText('The review is published.');
  const card = screen.getByRole('region', { name: 'GAME-12 Fix startup' });
  expect(reply.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  view.unmount();
  mount();
  expect(await screen.findByRole('region', { name: 'GAME-12 Fix startup' })).toBeTruthy();
});

it('shows human chat and the mode notice, and forwards by persisted message ID', async () => {
  const warning = vi.spyOn(toast, 'warning');
  const post = vi.fn(async (_sessionId: string, payload: {clientId:string}) => ({
    kind: 'queued', clientId: payload.clientId, contextRequiresRetryAfterRestart: true,
  }));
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
  const forward = screen.getByRole<HTMLButtonElement>('button',{name:'Send to AI'});
  fireEvent.click(forward);
  await waitFor(() => expect(post).toHaveBeenCalledWith('task',{
    clientId:expect.any(String),forwardMessageId:'discussion-row',
  }));
  await waitFor(() => expect(forward.disabled).toBe(false));
  expect(warning).not.toHaveBeenCalled();
});

it.each(['raw', 'history'] as const)('hides group rows from the %s projection and restores them in single-pane mode', async source => {
  const live = { ...row('live', {
    kind: 'message', author: { userId: 'guest', displayName: 'Lin' }, text: 'Live team note',
  }), isStreaming: true };
  const saved = row('saved', {
    kind: 'message', author: { userId: 'guest', displayName: 'Yi' }, text: 'Saved team note',
  });
  const user: ChatMessage = { id: 'question', clientId: 'question', role: 'user', content: 'AI question' };
  const assistant: ChatMessage = { id: 'answer', clientId: 'answer', role: 'assistant', content: 'AI answer' };
  const stored: HistoryChatMessage[] = [user, saved, assistant].map((message, index) => ({
    ...message, id: message.id!, createdAt: new Date(index * 1000).toISOString(),
  }));
  const view = new HistoryViewController<HistoryChatMessage>({
    page: async () => ({ version: 1, items: [{ type: 'messages', key: 'page', messages: stored }],
      hasMore: false, nextCursor: null }),
    details: async () => ({ version: 1, messages: [], hasMore: false, nextCursor: null }),
    expanded: async () => undefined,
  });
  if (source === 'history') {
    await view.refresh();
    vi.spyOn(chatStore, 'getRemoteHistoryView').mockReturnValue(view);
  }
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('electronAPI', { onSelectionContextMenuAddToChat: () => () => {} });
  const messages = source === 'history' ? [live] : [user, saved, assistant, live];
  const stream = (hideHumanChat: boolean) => <MessageStream historyLoaded sessionId="task" workingDir="/game"
    hideHumanChat={hideHumanChat} messages={messages} />;
  const rendered = render(stream(true), {
    wrapper: ({ children }) => <ConfirmDialogProvider><MemoryRouter><TooltipProvider>
      {children}
    </TooltipProvider></MemoryRouter></ConfirmDialogProvider>,
  });
  try {
    expect(screen.queryByText('Saved team note')).toBeNull();
    expect(screen.queryByText('Live team note')).toBeNull();
    expect(screen.getByText('AI question')).toBeTruthy();
    expect(screen.getByText('AI answer')).toBeTruthy();
    rendered.rerender(stream(false));
    expect(screen.getByText('Saved team note')).toBeTruthy();
    expect(screen.getByText('Live team note')).toBeTruthy();
  } finally {
    rendered.unmount();
    view.setActive(false);
  }
});

it('can load earlier AI history when the visible page only contains team messages', async () => {
  const onLoadMore = vi.fn(async () => true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('electronAPI', { onSelectionContextMenuAddToChat: () => () => {} });
  render(<MessageStream historyLoaded hasMoreMessages hideHumanChat sessionId="empty-ai-pane" workingDir="/game"
    onLoadMore={onLoadMore} messages={[row('mode', { kind: 'mode-changed', mode: 'group' })]} />);
  expect(screen.queryByText('Team chat')).toBeNull();
  await waitFor(() => expect(onLoadMore).toHaveBeenCalledWith(true));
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
