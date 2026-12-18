/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { toast } from '@/lib/toast';
import type { MekaReviewJiraContext, MekaReviewJiraContextResult } from '../../../../shared/meka-review-submit';
import { initialJiraContextSelection, MekaReviewJiraContextDialog } from '../MekaReviewJiraContextDialog';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, values?: { total: number; selected: number; max: number }) =>
    key === 'mekaReviewJiraContext.count' && values ? `${key} ${values.total} (${values.selected} / ${values.max})` : key,
  i18n: { language: 'en' },
}) }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const main = { contextKey: 'main', kind: 'p4_swarm', source: 'auto_review_run', runId: 'run', repoKey: 'game',
  externalId: '1', anchorLabel: 'CL 1', title: 'Primary', url: null, submitterName: null, submitterEmail: null,
  pipelineStage: null, stageLabel: null, updatedAt: null, isPrimaryTarget: true, isExplicitRelated: false } as const;
const context: MekaReviewJiraContext = { runId: 'run', projectKey: 'GAME', jiraKey: 'GAME-42', maxSelection: 32,
  needsConfirmation: true, primary: main, candidates: [{ ...main, contextKey: 'one', title: 'Candidate 1', isPrimaryTarget: false }],
  defaultSuggestedKeys: ['one'], selection: null, summary: { totalCandidates: 1, gitCount: 0, p4Count: 1, repos: [] } };

const request = { kind: 'jira-context', requestId: 'pending', claimIfUnassigned: true } as const;
const key = (name: string) => 'mekaReviewJiraContext.' + name;
const button = (name: string) => screen.getByRole('button', { name: key(name) }) as HTMLButtonElement;
const fixture = (data = context) => ({
  request, load: vi.fn(async () => data), save: vi.fn(async (): Promise<MekaReviewJiraContextResult> => ({ confirmed: false })),
  cancel: vi.fn(async () => ({ confirmed: false as const })), onClose: vi.fn(),
});

it('drops unavailable selections and preserves an explicitly empty scope', () => {
  expect(initialJiraContextSelection(context)).toEqual({ keys: new Set(), stale: 0 });
  const selection = { mode: 'explicit', selectedKeys: ['one', 'stale'], updatedAt: 1, updatedBy: { email: '', name: '' } } as const;
  expect(initialJiraContextSelection({ ...context, selection: { ...selection, selectedKeys: [...selection.selectedKeys] } }))
    .toEqual({ keys: new Set(['one']), stale: 1 });
  expect(initialJiraContextSelection({ ...context, selection: { ...selection, selectedKeys: [] } }).keys.size).toBe(0);
});

it('holds the claim button until acknowledgement and allows reviewing only the current item', async () => {
  const props = fixture();
  const ack = Promise.withResolvers<MekaReviewJiraContextResult>();
  props.save.mockReturnValue(ack.promise);
  render(<MekaReviewJiraContextDialog {...props} />);
  await screen.findByText(key('count') + ' 1 (0 / 32)');
  const rows = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(within(rows[0]).getByText('CL 1 · Primary')).toBeTruthy();
  expect(within(rows[0]).getByText(key('primaryRequired'))).toBeTruthy();
  const current = within(rows[0]).getByRole<HTMLInputElement>('checkbox');
  const related = within(rows[1]).getByRole<HTMLInputElement>('checkbox');
  expect(current.checked).toBe(true);
  expect(current.disabled).toBe(true);
  expect(related.checked).toBe(false);
  expect(button('currentOnly').disabled).toBe(true);
  expect(props.save).not.toHaveBeenCalled();
  fireEvent.click(related);
  expect(screen.getByText(key('count') + ' 2 (1 / 32)')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: key('search') }), { target: { value: 'unmatched' } });
  expect(screen.getByRole('checkbox')).toBe(current);
  fireEvent.click(button('currentOnly'));
  expect(current.checked).toBe(true);
  expect(screen.getByText(key('count') + ' 1 (0 / 32)')).toBeTruthy();
  fireEvent.click(button('claim'));
  expect(props.save).toHaveBeenCalledWith('pending', []);
  expect(button('claim').disabled).toBe(true);
  expect(props.onClose).not.toHaveBeenCalled();
  await act(async () => { ack.resolve({ confirmed: true, selectedKeys: [], selectedCount: 0 }); });
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledWith(key('saved'));
});

it('disables bulk selection above the cap without silently selecting a subset', async () => {
  const candidates = Array.from({ length: 33 }, (_, index) => ({ ...context.candidates[0],
    contextKey: 'row-' + index, title: 'Candidate ' + index }));
  render(<MekaReviewJiraContextDialog {...fixture({ ...context, candidates, defaultSuggestedKeys: [] })} />);
  await screen.findByText(key('limit'));
  expect(button('selectAll').disabled).toBe(true);
  const [current, ...related] = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(current.checked).toBe(true);
  expect(related.every(input => !input.checked)).toBe(true);
});

it('shows the Jira and title hints when PSB has no primary review', async () => {
  render(<MekaReviewJiraContextDialog {...fixture({ ...context, primary: null, jiraKey: '' })}
    request={{ ...request, jiraKeyHint: 'GAME-42', titleHint: 'Primary without review ID' }} />);
  await screen.findByText('Primary without review ID');
  expect(screen.getByText('GAME-42')).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /primaryRequired/ }).checked).toBe(true);
  expect(button('claim').disabled).toBe(false);
});

it('formats Unix seconds and milliseconds as the same local date', async () => {
  const ms = 1797498032000;
  render(<MekaReviewJiraContextDialog {...fixture({
    ...context,
    primary: { ...main, updatedAt: ms / 1000 },
    candidates: context.candidates.map(row => ({ ...row, updatedAt: ms })),
  })} />);
  await screen.findByText('CL 1 · Primary');
  const times = screen.getAllByRole<HTMLTimeElement>('time');
  const expected = new Date(ms);
  const localDate = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeStyle: 'short' }).format(expected);
  expect(times.map(time => time.dateTime)).toEqual([expected.toISOString(), expected.toISOString()]);
  expect(times.map(time => time.textContent)).toEqual([localDate, localDate]);
});

it('renders optional restart reason with counter, waits for ACK, and submits trimmed reason', async () => {
  const props = fixture();
  const ack = Promise.withResolvers<MekaReviewJiraContextResult>();
  props.save.mockReturnValue(ack.promise);
  render(<MekaReviewJiraContextDialog {...props} request={{ kind: 'jira-context', requestId: 'pending', mode: 'restart' }} />);
  await screen.findByText(key('count') + ' 1 (0 / 32)');
  const reasonInput = screen.getByRole<HTMLTextAreaElement>('textbox', { name: key('restartReason') });
  expect(reasonInput.maxLength).toBe(512);
  expect(screen.getByText('0 / 512')).toBeTruthy();
  fireEvent.change(reasonInput, { target: { value: '  新增接口变更  ' } });
  expect(screen.getByText('10 / 512')).toBeTruthy();
  fireEvent.click(button('restart'));
  expect(props.save).toHaveBeenCalledWith('pending', [], { reason: '新增接口变更' });
  expect(button('restart').disabled).toBe(true);
  expect(reasonInput.disabled).toBe(true);
  expect(props.onClose).not.toHaveBeenCalled();
  await act(async () => { ack.resolve({ confirmed: true, selectedKeys: [], selectedCount: 0 }); });
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledWith(key('saved'));
});

it.each([
  { mode: 'takeover' as const, takeoverAssignee: undefined },
  { mode: undefined, takeoverAssignee: true },
])('shows takeover confirm button without restart reason input ($mode / $takeoverAssignee)', async ({ mode, takeoverAssignee }) => {
  const props = fixture();
  props.save.mockRejectedValueOnce(new Error('network error'));
  render(<MekaReviewJiraContextDialog {...props}
    request={{ kind: 'jira-context', requestId: 'pending', mode, takeoverAssignee }} />);
  await screen.findByText(key('count') + ' 1 (0 / 32)');
  expect(screen.queryByRole('textbox', { name: key('restartReason') })).toBeNull();
  fireEvent.click(button('takeover'));
  await act(async () => { await Promise.resolve(); });
  expect(props.save).toHaveBeenCalledWith('pending', []);
  expect(props.onClose).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledOnce();
});
