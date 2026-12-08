// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { ChatMessage } from '@/lib/makerChatStore';
import { SessionCollabPanes, SessionTeamChatPane, useSessionCollabViewAccess } from '../SessionTeamChatPane';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  i18n: { language: 'en' },
}) }));

const observers = new WeakMap<Element, ResizeObserverCallback>();
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { observers.set(target, this.callback); }
    disconnect() {}
  });
});
afterEach(() => { cleanup(); setDataOwnerGeneration(null); localStorage.clear(); vi.unstubAllGlobals(); });

function resize(element: Element, width: number) {
  const report = observers.get(element);
  expect(report).toBeDefined();
  act(() => report!([{ contentRect: { width } }] as ResizeObserverEntry[], {} as ResizeObserver));
}

const note: ChatMessage = { id: 'note', clientId: 'received', role: 'human_chat', createdAt: '2026-12-07T12:00:00Z',
  content: JSON.stringify({ kind: 'message', author: { userId: 'lin', displayName: 'Lin' }, text: 'Team note' }) };
const reply = { kind: 'human_chat', messageId: 'saved' } as const;

it('refreshes an exclusive summary once and locks only a shared guest or a confirmed non-owner', () => {
  const refresh = vi.fn();
  const scope = { sessionId: 'task', owner: getDataOwnerGeneration() };
  const summary = { available: true, accessMode: 'exclusive', isOwner: false, sessionOwnerId: undefined, refresh } as const;
  const { result, rerender } = renderHook(
    ({ access, sharedGuest }) => useSessionCollabViewAccess(scope, access, undefined, sharedGuest),
    { initialProps: { access: { ...summary, sessionOwnerId: undefined as string | undefined, isOwner: false }, sharedGuest: false } },
  );
  expect(result.current.aiCollabReadOnly).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
  rerender({ access: { ...summary }, sharedGuest: false });
  expect(refresh).toHaveBeenCalledOnce();
  rerender({ access: { ...summary }, sharedGuest: true });
  expect(result.current.aiCollabReadOnly).toBe(true);
  rerender({ access: { ...summary, sessionOwnerId: 'creator', isOwner: true }, sharedGuest: false });
  expect(result.current.aiCollabReadOnly).toBe(false);
  rerender({ access: { ...summary, sessionOwnerId: 'creator' }, sharedGuest: false });
  expect(result.current.aiCollabReadOnly).toBe(true);
});

it.each([false, true])('keeps Device Link team chat and forwarding when the PSB summary is missing (available=%s)', available => {
  const refresh = vi.fn();
  const scope = { sessionId: 'task', owner: getDataOwnerGeneration() };
  const access = { available, accessMode: 'off', isOwner: false, refresh } as const;
  const { result, rerender } = renderHook(
    ({ mode, accessMode }) => useSessionCollabViewAccess(scope, access, { mode, accessMode }, true),
    { initialProps: { mode: 'group', accessMode: undefined } as {
      mode: 'agent' | 'group' | 'legacy';
      accessMode?: 'free' | 'exclusive' | 'off';
    } },
  );
  expect(result.current).toEqual({ groupChannel: false, hasDiscussion: true, aiCollabReadOnly: false });
  rerender({ mode: 'group', accessMode: 'free' });
  expect(result.current).toEqual({ groupChannel: true, hasDiscussion: true, aiCollabReadOnly: false });
  rerender({ mode: 'group', accessMode: 'exclusive' });
  expect(result.current).toEqual({ groupChannel: true, hasDiscussion: true, aiCollabReadOnly: true });
  rerender({ mode: 'agent', accessMode: 'off' });
  expect(result.current).toEqual({ groupChannel: false, hasDiscussion: false, aiCollabReadOnly: false });
  rerender({ mode: 'legacy' });
  expect(result.current.hasDiscussion).toBe(false);
  expect(refresh).not.toHaveBeenCalled();
});

it('shows only team rows and posts group-channel messages with Enter while preserving newline and IME shortcuts', async () => {
  const post = vi.fn(async () => reply);
  const forward = vi.fn(async () => {});
  render(<SessionTeamChatPane sessionId="task" messages={[note, { ...note, clientId: 'ai', role: 'assistant', content: 'AI reply' }]}
    canTriggerAI post={post} onForwardToAI={forward} />);
  expect(screen.getByText('Team note')).toBeTruthy();
  expect(screen.queryByText('AI reply')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
  expect(forward).toHaveBeenCalledWith('note');
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the team' });
  fireEvent.change(input, { target: { value: 'hello' } });
  input.setSelectionRange(5, 5);
  fireEvent.click(screen.getByRole('button', { name: '@AI' }));
  expect(input.value).toBe('hello @AI ');
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 });
  expect(post).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(post).toHaveBeenCalledExactlyOnceWith({ text: 'hello @AI', clientId: expect.any(String), channel: 'group' });
  await waitFor(() => expect(input.value).toBe(''));
});

it('uses shared composer sizing and places the privacy hint on the footer baseline', () => {
  render(<SessionTeamChatPane sessionId="task" messages={[]} canTriggerAI />);
  const pane = screen.getByRole('region', { name: 'Team chat' });
  const title = within(pane).getByRole('heading', { name: 'Team chat' }).closest('header')!;
  expect(title.classList.contains('pr-[var(--content-top-right-actions-inset,0px)]')).toBe(true);
  expect(title.classList.contains('border-b')).toBe(false);
  const input = within(pane).getByRole('textbox');
  const composer = input.parentElement!;
  expect(composer.classList.contains('min-h-[86px]')).toBe(true);
  expect(composer.classList.contains('bg-[var(--chat-input-bg)]')).toBe(true);
  expect(composer.classList.contains('focus-within:border-[var(--chat-input-border-focus)]')).toBe(true);
  const mention = within(composer).getByRole('button', { name: '@AI' });
  expect(mention.classList.contains('px-1.5')).toBe(true);
  const send = within(pane).getByRole('button', { name: 'Send' });
  expect(send.getAttribute('data-send-action')).toBe('send');
  const status = within(pane).getByText(/Messages are visible to teammates/).closest('footer')!;
  expect(status.previousElementSibling).toBe(composer);
  expect(status.classList.contains('h-6')).toBe(true);
  const form = composer.closest('form')!;
  expect(form.classList.contains('pb-5')).toBe(true);
  expect(form.classList.contains('border-t')).toBe(false);
  resize(pane, 500);
  expect(pane.style.getPropertyValue('--cindy-input-pad')).toBe('10px');
  expect(pane.style.getPropertyValue('--cindy-input-width')).toBe('480px');
});

it('hides execution actions and blocks typed executor mentions while allowing teammates to chat', async () => {
  const post = vi.fn(async () => reply);
  const forward = vi.fn(async () => {});
  const view = render(<SessionTeamChatPane sessionId="task" messages={[note]} canTriggerAI={false} post={post} onForwardToAI={forward} />);
  expect(screen.queryByRole('button', { name: 'Send to AI' })).toBeNull();
  expect(screen.queryByRole('button', { name: '@AI' })).toBeNull();
  expect(screen.getByText('Only the session creator can mention @AI').closest('footer')).not.toBeNull();
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '@AI check this' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByRole('alert').textContent).toContain('Only the session creator');
  expect(post).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'team update' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  view.rerender(<SessionTeamChatPane sessionId="task" messages={[note]} canTriggerAI readOnly post={post} onForwardToAI={forward} />);
  expect(screen.queryByRole('button', { name: 'Send to AI' })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
});

it('isolates team drafts between sessions and keeps new text when an earlier send succeeds', async () => {
  const response = Promise.withResolvers<typeof reply>();
  const props = { messages: [], canTriggerAI: true, post: () => response.promise };
  const view = render(<SessionTeamChatPane sessionId="task" {...props} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(input, { target: { value: 'sending' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.change(input, { target: { value: 'new draft' } });
  view.rerender(<SessionTeamChatPane sessionId="other" {...props} />);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('');
  await act(async () => { response.resolve(reply); });
  view.rerender(<SessionTeamChatPane sessionId="task" {...props} />);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('new draft');
});

it('shows the exclusive-mode message when the host denies an in-flight mention', async () => {
  const post = vi.fn(async () => { throw new Error('Error invoking remote method: COLLAB_EXCLUSIVE_OWNER_ONLY'); });
  render(<SessionTeamChatPane sessionId="task" messages={[]} canTriggerAI post={post} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(input, { target: { value: '@AI check this' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect((await screen.findByRole('alert')).textContent).toBe('Only the session creator can mention @AI in exclusive mode.');
  expect(post).toHaveBeenCalledOnce();
  expect(input.value).toBe('@AI check this');
});

it('switches team drafts immediately when the mounted pane observes an account change', async () => {
  setDataOwnerGeneration('first');
  const response = Promise.withResolvers<typeof reply>();
  render(<SessionTeamChatPane sessionId="task" messages={[]} canTriggerAI post={() => response.promise} />);
  const input = () => screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(input(), { target: { value: 'first draft' } });
  fireEvent.keyDown(input(), { key: 'Enter' });
  act(() => setDataOwnerGeneration('second'));
  expect(input().value).toBe('');
  fireEvent.change(input(), { target: { value: 'second draft' } });
  await act(async () => { response.resolve(reply); });
  expect(input().value).toBe('second draft');
  act(() => setDataOwnerGeneration('first'));
  expect(input().value).toBe('first draft');
  act(() => setDataOwnerGeneration('second'));
  expect(input().value).toBe('second draft');
});

it('resizes into tabs and disables collaboration without remounting the AI editor', async () => {
  const setSplitRatio = vi.fn();
  const panels = (enabled: boolean, ratio = 0.62) => <SessionCollabPanes enabled={enabled} sessionId="task"
    aiRef={null} splitRatio={ratio} setSplitRatio={setSplitRatio} ai={<input aria-label="AI draft" />}
    team={visible => <SessionTeamChatPane visible={visible} sessionId="task" messages={[]} canTriggerAI />} />;
  const view = render(panels(true));
  const panes = view.container.firstElementChild!;
  resize(panes, 900);
  expect(screen.getByRole('heading', { name: 'Team chat' })).toBeTruthy();
  const ai = screen.getByRole<HTMLInputElement>('textbox', { name: 'AI draft' });
  fireEvent.change(ai, { target: { value: 'AI text' } });
  const team = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the team' });
  fireEvent.change(team, { target: { value: 'team text' } });
  const separator = screen.getByRole('separator');
  expect(separator.getAttribute('aria-valuenow')).toBe('62');
  expect(separator.classList.contains('w-2')).toBe(true);
  const divider = separator.firstElementChild!;
  expect(divider.classList.contains('w-px')).toBe(true);
  expect(divider.classList.contains('h-full')).toBe(true);
  expect(divider.classList.contains('bg-[var(--border-default)]')).toBe(true);
  fireEvent.keyDown(separator, { key: 'ArrowRight' });
  expect(setSplitRatio).toHaveBeenCalledWith(0.64);
  resize(panes, 650);
  fireEvent.click(screen.getByRole('tab', { name: 'Team chat' }));
  expect(screen.queryByRole('textbox', { name: 'AI draft' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Message the team' })).toBe(team);
  expect(screen.queryByRole('heading', { name: 'Team chat' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'AI session' }));
  expect(screen.getByRole('textbox', { name: 'AI draft' })).toBe(ai);
  view.rerender(panels(false));
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.queryByRole('textbox', { name: 'Message the team', hidden: true })).toBeNull();
  expect(ai.value).toBe('AI text');
  view.rerender(panels(true, 0.95));
  resize(panes, 720);
  expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('75');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the team' }).value).toBe('team text');
});
