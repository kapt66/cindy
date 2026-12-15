// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/lib/makerChatStore';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { InstalledGhost } from '../../../../shared/ghost';
import { MekaSubmitReceiptCard } from '../MekaSubmitReceiptCard';
import { collectMekaSubmitReceipts, type MekaSubmitChatReceipt } from '../mekaSubmitReceiptProjection';

const board = vi.hoisted(() => ({ ghosts: [] as InstalledGhost[], open: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/cindy-brain/useInstalledGhosts', () => ({ useInstalledGhosts: () => board.ghosts }));
vi.mock('@/features/right-sidebar/pluginPlacement', () => ({ openPluginInSidebar: board.open }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  board.ghosts = [];
  board.open.mockClear();
  setDataOwnerGeneration(null);
});

const published: MekaSubmitChatReceipt = {
  toolUseId: 'p4-1', kind: 'p4_review', externalId: '42', changelist: '43', jiraKey: 'GAME-12',
  summary: 'Fix startup', reviewers: ['Kai'], filesCount: 3, reviewUrl: 'https://swarm.test/reviews/42',
};

it.each([
  ['reverted', 'mekaSubmitCard.reverted', false],
  ['kept', 'mekaSubmitCard.kept', false],
  ['partial', 'mekaSubmitCard.partial', true],
] as const)('renders the P4 local state %s', (revert, label, warn) => {
  render(<MekaSubmitReceiptCard receipt={{ ...published, revert }} />);
  expect(screen.getByText('#42 · CL 43')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'GAME-12 Fix startup' })).toBeTruthy();
  expect(screen.getByText(label).className.includes('warning-fg')).toBe(warn);
});

it('opens only validated links and the approved local review board on user clicks', async () => {
  const openExternal = vi.fn(async (_url: string) => ({ success: true }));
  vi.stubGlobal('electronAPI', { openExternal });
  setDataOwnerGeneration('review-account');
  board.ghosts = [{
    dir: '/plugins/workspace', enabled: true, approval: { state: 'approved', revision: '3' },
    manifest: { id: 'meka-workspace', name: 'Board', entry: 'index.js', version: '1.0.0', kind: 'chip', schemaVersion: 2,
      panel: { position: 'left', html: 'index.html' } },
  }];
  render(<MekaSubmitReceiptCard receipt={{ ...published, kind: 'gitlab_mr', repository: 'Game',
    submodulePath: 'lib/ui', reviewUrl: 'https://git.test/game/-/merge_requests/42', jiraUrl: 'javascript:alert(1)',
    psbUrl: 'https://name:password@psb.test/review' }} />);
  expect(screen.getByText('Game · lib/ui')).toBeTruthy();
  expect(screen.getByText('!42')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'mekaSubmitCard.openJira' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'mekaSubmitCard.openPsb' })).toBeNull();
  expect(openExternal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitCard.openMr' }));
  await waitFor(() => expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://git.test/game/-/merge_requests/42'));
  fireEvent.click(screen.getByRole('button', { name: 'mekaReviewSubmit.reviewBoard' }));
  expect(board.open).toHaveBeenCalledExactlyOnceWith(board.ghosts[0], 'panel', 'left');
});

it('projects confirmed Claude, Codex and Pi receipts in the recorded order and drops invalid results', () => {
  const draft = { ok: true, jiraKey: 'GAME-12', jiraTitle: 'Startup', reviewers: ['kai@example.test'] };
  const tools = [
    ['mcp__meka_submit__meka_p4_request_review', { ...draft, reviewId: '42', changelist: '43', reverted: true }, { summary: 'Old P4 summary', files: ['a.ts'] }],
    ['mcp:meka_submit:meka_git_request_mr', { ...draft, kind: 'gitlab_mr', mrIid: '11', repository: 'Game' }, {}],
    ['meka_git_request_mr', { ...draft, kind: 'gitlab_mr', mrIid: '12', repository: 'Game', submodulePath: 'lib/ui' }, {}],
    ['mcp:other:meka_git_request_mr', { ...draft, kind: 'gitlab_mr', mrIid: '13' }, {}],
    ['mcp__meka_submit__meka_git_request_mr', { ...draft, ok: false, mrIid: '14' }, {}],
  ] as const;
  const rows: ChatMessage[] = tools.flatMap(([toolName, result, toolInput], index) => [
    { role: 'tool_use', clientId: 'use-' + index, toolUseId: 'call-' + index, toolName, toolInput, content: '' },
    { role: 'tool_result', clientId: 'result-' + index, toolUseId: 'call-' + index,
      content: JSON.stringify(index === 2 ? { content: [{ type: 'text', text: JSON.stringify(result) }] } : result) },
  ]);
  rows.push({ role: 'assistant', clientId: 'answer', content: 'Published' });
  rows.push({ role: 'user', clientId: 'next', content: 'New task' }, { role: 'assistant', clientId: 'later', content: 'Next reply' });
  const projection = collectMekaSubmitReceipts(rows);
  expect(projection.get('answer')).toMatchObject([
    { kind: 'p4_review', externalId: '42', revert: 'reverted', summary: 'Old P4 summary', filesCount: 1 },
    { kind: 'gitlab_mr', externalId: '11', repository: 'Game' },
    { kind: 'gitlab_mr', externalId: '12', submodulePath: 'lib/ui' },
  ]);
  expect(projection.has('later')).toBe(false);
});

function toolReceipts(tool: Pick<ChatMessage, 'toolName' | 'mcpToolName' | 'toolInput'>, content: string) {
  return collectMekaSubmitReceipts([
    { role: 'tool_use', clientId: 'use', toolUseId: 'call', content: '', ...tool },
    { role: 'tool_result', clientId: 'result', toolUseId: 'call', content },
    { role: 'assistant', clientId: 'answer', content: 'Published' },
  ]).get('answer') ?? [];
}

it('uses the MCP tool name ahead of the generic tool name', () => {
  const result = JSON.stringify({ ok: true, kind: 'gitlab_mr', mrIid: 17, jiraKey: 'GAME-12' });
  for (const toolName of ['mcp_tool_call', 'meka_p4_request_review']) {
    const receipts = toolReceipts({ toolName, mcpToolName: 'meka_git_request_mr' }, result);
    expect(receipts).toMatchObject([{ kind: 'gitlab_mr', externalId: '17' }]);
  }
});

const execOutput = (values: unknown[]) => 'Script completed.\nOutput:\n' + values.map(value => JSON.stringify(value)).join('\n');
const p4Result = { ok: true, kind: 'p4_review', reviewId: '42', changelist: '43', jiraKey: 'GAME-12', reviewUrl: published.reviewUrl };
const mrResult = { ok: true, kind: 'gitlab_mr', mrIid: 17, jiraKey: 'GAME-12', repository: 'Game',
  mrUrl: 'https://git.test/game/-/merge_requests/17' };

it('renders the P4 card from a Codex exec result', () => {
  const receipts = toolReceipts({ toolName: 'exec', toolInput: { code: 'await tools.meka_p4_request_review(input)' } }, execOutput([p4Result]));
  expect(receipts).toHaveLength(1);
  render(<MekaSubmitReceiptCard receipt={receipts[0]} />);
  expect(screen.getByText('#42 · CL 43')).toBeTruthy();
});

it('renders both repository cards from one exec result and drops duplicates', () => {
  const module = { ...mrResult, mrIid: 18, submodulePath: 'lib/ui', summary: 'Fix {UI} "startup"' };
  const receipts = toolReceipts({ toolName: 'mcp_tool_call', mcpToolName: 'exec',
    toolInput: { code: 'await tools.meka_git_request_mr(input)' } }, execOutput([mrResult, { structuredContent: module }, mrResult]));
  expect(receipts.map(row => row.externalId)).toEqual(['17', '18']);
  render(<>{receipts.map(receipt => <MekaSubmitReceiptCard key={receipt.externalId} receipt={receipt} />)}</>);
  expect(screen.getByText('!17')).toBeTruthy();
  expect(screen.getByText('!18')).toBeTruthy();
  expect(screen.getByText('Game · lib/ui')).toBeTruthy();
});

it('rejects exec receipts with invalid links, identities or status and ignores unrelated exec tools', () => {
  const tool = { toolName: 'exec', toolInput: 'tools.meka_git_request_mr(input)' };
  expect(toolReceipts(tool, execOutput([
    { ...mrResult, mrUrl: 'http://git.test/game/17' },
    { ...mrResult, mrUrl: 'javascript:alert(1)' },
    { ...mrResult, mrIid: 'bogus' },
    { ...mrResult, jiraKey: 'bogus' },
    { ...mrResult, kind: undefined },
    { ...mrResult, ok: false },
    { isError: true, structuredContent: mrResult },
  ]))).toEqual([]);
  expect(toolReceipts({ ...tool, toolInput: 'tools.meka_review_lookup(input)' }, execOutput([mrResult]))).toEqual([]);
});

const existingMr = { ...mrResult, existing: true, pipelineStage: 'completed', summary: 'Fix startup' };
const exactLookup = { toolName: 'meka_review_lookup', toolInput: { mode: 'status', externalId: '17', repoKey: 'gitlab:team/game' } };

it.each(['meka_review_lookup', 'mcp__meka_submit__meka_review_lookup', 'mcp:meka_submit:meka_review_lookup'])(
  'renders the existing MR stage from %s', toolName => {
    const payload = { syncStatus: 'synced', receipt: existingMr };
    const receipts = toolReceipts({ ...exactLookup, toolName }, JSON.stringify({ structuredContent: payload }));
    expect(receipts).toMatchObject([{ existing: true, externalId: '17', pipelineStage: 'completed' }]);
    render(<MekaSubmitReceiptCard receipt={receipts[0]} />);
    expect(screen.getByText('!17')).toBeTruthy();
    expect(screen.getByText('mekaReviewSubmit.stageCompleted')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'mekaSubmitCard.openMr' })).toBeTruthy();
  },
);

it('restores a saved exact run from a historical payload and labels an unfamiliar stage', () => {
  const run = { targetType: 'local_p4', reviewId: '42', clNumber: 43, jiraKey: 'GAME-12', reviewUrl: published.reviewUrl,
    submitTitle: '[GAME-12] Fix startup', displayReviewers: ['Kai'], pipelineStage: 'future-stage' };
  const receipts = toolReceipts({ ...exactLookup, toolInput: { mode: 'status', runId: 'p4-run' } },
    JSON.stringify({ syncStatus: 'synced', run }));
  expect(receipts).toMatchObject([{ existing: true, externalId: '42', reviewers: ['Kai'], summary: 'Fix startup' }]);
  render(<MekaSubmitReceiptCard receipt={receipts[0]} />);
  expect(screen.getByText('#42 · CL 43')).toBeTruthy();
  expect(screen.getByText('mekaSubmitCard.existing')).toBeTruthy();
});

it('does not make cards from status lists, non-status lookups, or an invalid exact receipt', () => {
  const list = JSON.stringify({ syncStatus: 'synced', items: [existingMr], returnedCount: 1, totalCount: 30 });
  expect(toolReceipts({ ...exactLookup, toolInput: { mode: 'status', jiraKey: 'GAME-12' } }, list)).toEqual([]);
  expect(toolReceipts(exactLookup, list)).toEqual([]);
  expect(toolReceipts({ ...exactLookup, toolInput: { mode: 'jira', externalId: '17' } },
    JSON.stringify({ syncStatus: 'synced', receipt: existingMr }))).toEqual([]);
  for (const invalid of [{ mrUrl: 'http://git.test/game/17' }, { mrIid: 'invalid' }, { jiraKey: 'invalid' }]) {
    expect(toolReceipts(exactLookup, JSON.stringify({ receipt: { ...existingMr, ...invalid } }))).toEqual([]);
  }
});

it.each([true, false])('prefers a newly published card when the lookup arrives first = %s', lookupFirst => {
  const calls = [
    { ...exactLookup, result: { syncStatus: 'synced', receipt: existingMr } },
    { toolName: 'meka_git_request_mr', toolInput: {}, result: mrResult },
  ];
  const rows = (lookupFirst ? calls : calls.reverse()).flatMap<ChatMessage>(({ result, ...tool }, index) => [
    { role: 'tool_use', clientId: 'use-' + index, toolUseId: 'call-' + index, content: '', ...tool },
    { role: 'tool_result', clientId: 'result-' + index, toolUseId: 'call-' + index, content: JSON.stringify(result) },
  ]);
  const receipts = collectMekaSubmitReceipts([...rows, { role: 'assistant', clientId: 'answer', content: 'Ready' }]).get('answer');
  expect(receipts).toMatchObject([{ externalId: '17', toolUseId: 'call-' + (lookupFirst ? 1 : 0) }]);
  expect(receipts?.[0].existing).toBeUndefined();
});

it('renders an exact Codex exec lookup and ignores a single-item list from the same script', () => {
  const receipts = toolReceipts({ toolName: 'exec', toolInput: { code: `await tools.meka_review_lookup({mode: 'status', externalId: '17'})` } },
    execOutput([{ content: [{ type: 'text', text: JSON.stringify({ syncStatus: 'synced', receipt: existingMr }) }] },
      { syncStatus: 'synced', items: [{ ...existingMr, mrIid: '18' }], returnedCount: 1 }]));
  expect(receipts).toMatchObject([{ externalId: '17', existing: true }]);
  render(<MekaSubmitReceiptCard receipt={receipts[0]} />);
  expect(screen.getByText('!17')).toBeTruthy();
  expect(screen.getByText('mekaReviewSubmit.stageCompleted')).toBeTruthy();
});
