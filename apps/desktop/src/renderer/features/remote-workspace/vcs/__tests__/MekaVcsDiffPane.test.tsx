// @vitest-environment jsdom

/**
 * 测试价值
 * - 生产入口与可观察结果：真实 MekaVcsDiffPane 的 unified diff 解析、并排行号/红绿行与状态文案。
 * - 依据与缺口：VCS 面板只验证了「宽度够时出现右栏」，这里单独钉住解析与渲染；
 *   样式 token 的最终视觉仍由 ui:check 截图确认。
 * - 最小失败输入：两行 hunk 中一删一增、二进制、截断、加载失败。
 * - tier：unit（jsdom，零网络、零计时等待）。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { MekaVcsFileDiff } from '../../../../../shared/meka-workspace-vcs';
import { MekaVcsDiffPane, parseMekaUnifiedDiff } from '../MekaVcsDiffPane';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key.replace('mekaWorkspaceVcs.', '') }),
}));

afterEach(cleanup);

function mekaDiff(overrides: Partial<MekaVcsFileDiff> = {}): MekaVcsFileDiff {
  return { path: 'src/level.txt', text: '@@ -1,2 +1,2 @@\n same\n-old\n+new\n',
    truncated: false, binary: false, lines: 5, ...overrides };
}

it('parses a unified diff into side-by-side rows with old/new line numbers', () => {
  const parsed = parseMekaUnifiedDiff(mekaDiff().text);
  expect(parsed.additions).toBe(1);
  expect(parsed.deletions).toBe(1);
  expect(parsed.rowsTruncated).toBe(false);
  const lines = parsed.rows.filter((row) => row.type === 'line');
  expect(lines.map((row) => row.type === 'line' ? row.tone : '')).toEqual(['context', 'delete', 'add']);
  expect(lines[0]).toMatchObject({ left: { lineNumber: 1, text: 'same' }, right: { lineNumber: 1, text: 'same' } });
  expect(lines[1]).toMatchObject({ left: { lineNumber: 2, text: 'old' }, right: null });
  expect(lines[2]).toMatchObject({ left: null, right: { lineNumber: 2, text: 'new' } });
  expect(parsed.rows[0]).toMatchObject({ type: 'hunk', header: '@@ -1,2 +1,2 @@' });
});

it('keeps added/deleted lines that themselves start with +++/--- inside a hunk', () => {
  const parsed = parseMekaUnifiedDiff('@@ -1,1 +1,1 @@\n++++added\n----removed\n');
  expect(parsed.additions).toBe(1);
  expect(parsed.deletions).toBe(1);
  const lines = parsed.rows.filter((row) => row.type === 'line');
  expect(lines[0]).toMatchObject({ right: { text: '+++added' } });
  expect(lines[1]).toMatchObject({ left: { text: '---removed' } });
});

it('renders the diff header, additions/deletions and changed rows', () => {
  render(<MekaVcsDiffPane path="src/level.txt" state={{ kind: 'ready', diff: mekaDiff() }} />);
  expect(screen.getByText('src/level.txt')).toBeTruthy();
  expect(document.querySelector('[data-meka-vcs-diff-additions]')?.textContent).toContain('1');
  expect(document.querySelector('[data-meka-vcs-diff-deletions]')?.textContent).toContain('1');
  expect(document.querySelector('[data-meka-vcs-diff-row="delete"]')).not.toBeNull();
  expect(document.querySelector('[data-meka-vcs-diff-row="add"]')).not.toBeNull();
  expect(screen.getByText('old')).toBeTruthy();
  expect(screen.getByText('new')).toBeTruthy();
});

it('shows loading, error, binary and truncated states honestly', () => {
  const view = render(<MekaVcsDiffPane path="a.txt" state={{ kind: 'loading' }} />);
  expect(screen.getByRole('status').textContent).toBe('diffLoading');
  view.rerender(<MekaVcsDiffPane path="a.txt" state={{ kind: 'error', message: 'diffError' }} />);
  expect(screen.getByRole('alert').textContent).toBe('diffError');
  view.rerender(<MekaVcsDiffPane path="a.txt" state={{ kind: 'ready', diff: mekaDiff({ binary: true, text: '' }) }} />);
  expect(screen.getByRole('status').textContent).toBe('diffBinary');
  view.rerender(<MekaVcsDiffPane path="a.txt" state={{ kind: 'ready', diff: mekaDiff({ truncated: true }) }} />);
  expect(screen.getByText('diffTruncated')).toBeTruthy();
});

it('closes the pane through its explicit close button', () => {
  const close = vi.fn();
  render(<MekaVcsDiffPane path="a.txt" state={{ kind: 'ready', diff: mekaDiff() }} onClose={close} />);
  fireEvent.click(screen.getByRole('button', { name: 'diffClose' }));
  expect(close).toHaveBeenCalledOnce();
});
