// @vitest-environment jsdom

/**
 * 测试价值
 * - 生产入口与可观察结果：真实 MekaVcsChangeTree 按键后的 DOM 焦点、单选、展开及文件菜单。
 * - 依据与缺口：嵌套目录和后代曾一起高亮；面板测试只在空格后检查选中，未覆盖方向键同步、
 *   焦点行消失和 Tab 离开后的保鲜。
 * - 最小失败输入：两层目录、同名文件和一次删除当前行的刷新。
 * - tier：unit（jsdom，零网络、零计时等待）；浏览器单独验证实际焦点描边。
 * - 实测：4 条用例 1.18s。
 */
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { MekaVcsChange } from '../../../../../shared/meka-workspace-vcs';
import { MekaVcsChangeTree } from '../MekaVcsChangeTree';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key.replace('mekaWorkspaceVcs.', '') }),
}));

afterEach(cleanup);

const mekaTreeChanges: readonly MekaVcsChange[] = [
  { path: 'proto/game/level.txt', action: 'edit' },
  { path: 'proto/game/next.txt', action: 'edit' },
  { path: 'proto/level.txt', action: 'edit' },
  { path: 'root.txt', action: 'edit' },
];

function mekaTreeItem(name: string) {
  return screen.getByRole('treeitem', { name });
}

function mekaExpectCurrent(name: string, selected = false) {
  const item = mekaTreeItem(name);
  expect(document.activeElement).toBe(item);
  expect(screen.getAllByRole('treeitem').filter((row) => row.tabIndex === 0)).toEqual([item]);
  expect(screen.queryAllByRole('treeitem', { selected: true })).toEqual(selected ? [item] : []);
}

it('moves focus and single selection together through only visible rows', async () => {
  const user = userEvent.setup();
  render(<MekaVcsChangeTree changes={mekaTreeChanges} />);
  await user.tab();
  mekaExpectCurrent('proto');
  await user.keyboard('{ArrowDown}{ArrowDown}');
  mekaExpectCurrent('proto/game/level.txt · change.edit', true);
  await user.keyboard('{ArrowDown}');
  mekaExpectCurrent('proto/game/next.txt · change.edit', true);
  await user.keyboard('{ArrowUp}');
  mekaExpectCurrent('proto/game/level.txt · change.edit', true);
  await user.keyboard('{ArrowLeft}');
  mekaExpectCurrent('proto/game');
  await user.keyboard('{ArrowLeft}');
  expect(mekaTreeItem('proto/game').getAttribute('aria-expanded')).toBe('false');
  await user.keyboard('{ArrowDown}');
  mekaExpectCurrent('proto/level.txt · change.edit', true);
  await user.keyboard('{ArrowUp}{ArrowRight}{ArrowRight}');
  mekaExpectCurrent('proto/game/level.txt · change.edit', true);
});

it('keeps focus and selection on refresh, and never pulls focus back after Tab leaves', async () => {
  const user = userEvent.setup();
  const mekaTree = (changes: readonly MekaVcsChange[]) => (
    <>
      <MekaVcsChangeTree changes={changes} />
      <button type="button">After</button>
    </>
  );
  const { rerender } = render(mekaTree(mekaTreeChanges));
  await user.tab();
  await user.keyboard('{ArrowDown}{ArrowDown}');
  rerender(mekaTree(mekaTreeChanges.map((change) => ({ ...change }))));
  mekaExpectCurrent('proto/game/level.txt · change.edit', true);
  rerender(mekaTree(mekaTreeChanges.slice(1)));
  mekaExpectCurrent('proto/game/next.txt · change.edit', true);
  await user.tab();
  const after = screen.getByRole('button', { name: 'After' });
  expect(document.activeElement).toBe(after);
  rerender(mekaTree(mekaTreeChanges.slice(2)));
  expect(document.activeElement).toBe(after);
});

it('retains keyboard activation for folders and file selection', async () => {
  const user = userEvent.setup();
  render(<MekaVcsChangeTree changes={mekaTreeChanges} />);
  await user.tab();
  await user.keyboard('{Enter}');
  mekaExpectCurrent('proto');
  expect(mekaTreeItem('proto').getAttribute('aria-expanded')).toBe('false');
  await user.keyboard(' ');
  expect(mekaTreeItem('proto').getAttribute('aria-expanded')).toBe('true');
  await user.keyboard('{ArrowDown}{ArrowRight}{Enter} ');
  mekaExpectCurrent('proto/game/level.txt · change.edit', true);
});

it('keeps mouse selection and gates the context menu on the exact file', async () => {
  const user = userEvent.setup();
  const revert = vi.fn();
  render(
    <MekaVcsChangeTree
      changes={mekaTreeChanges}
      fileActions={{ canRevert: (file) => file.path === 'proto/game/level.txt', revert }}
    />,
  );
  const fileRows = screen.getAllByText('level.txt', { exact: true });
  await user.click(fileRows[1]!);
  mekaExpectCurrent('proto/level.txt · change.edit', true);
  // 鼠标右键先弹菜单，但安全门禁不通过时还原项置灰（不再静默吞掉右键）。
  await user.pointer({ target: fileRows[1], keys: '[MouseRight]' });
  expect(screen.getByRole('menu')).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'revert' }).hasAttribute('data-disabled')).toBe(true);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();
  await user.pointer({ target: fileRows[0], keys: '[MouseRight]' });
  await user.click(await screen.findByRole('menuitem', { name: 'revert' }));
  expect(revert).toHaveBeenCalledExactlyOnceWith(mekaTreeChanges[0]);
});

it('renders a flat list with full relative paths and notifies the selected file', async () => {
  const user = userEvent.setup();
  const selected = vi.fn();
  render(<MekaVcsChangeTree changes={mekaTreeChanges} mode="flat" onSelectFile={selected} />);
  expect(screen.queryByRole('treeitem', { name: 'proto' })).toBeNull();
  const row = screen.getByRole('treeitem', { name: 'proto/game/level.txt · change.edit' });
  await user.click(row);
  expect(document.activeElement).toBe(row);
  expect(row.getAttribute('aria-selected')).toBe('true');
  expect(selected).toHaveBeenLastCalledWith(mekaTreeChanges[0]);
});

it.each(['tree', 'flat'] as const)('always shows a readable change badge in %s mode', (mode) => {
  const changes: readonly MekaVcsChange[] = [
    { path: 'src/added.txt', action: 'add' },
    { path: 'src/untracked.txt', action: 'untracked' },
    { path: 'src/deleted.txt', action: 'delete' },
    { path: 'src/moved.txt', action: 'move' },
    { path: 'src/conflicted.txt', action: 'conflicted' },
    { path: 'src/modified.txt', action: 'modified' },
  ];
  const { container } = render(<MekaVcsChangeTree changes={changes} mode={mode} />);
  for (const action of ['add', 'untracked', 'delete', 'move', 'conflicted', 'modified']) {
    expect(
      container.querySelector(`[data-meka-vcs-change-badge="${action}"]`)?.textContent,
    ).toBe(`change.${action}`);
  }
});

it('shows per-file menu actions with a visible reason when unavailable', async () => {
  const user = userEvent.setup();
  const restore = vi.fn();
  const changes: readonly MekaVcsChange[] = [
    { path: 'src/new.txt', action: 'untracked' },
    { path: 'src/changed.txt', action: 'edit' },
  ];
  render(
    <MekaVcsChangeTree
      changes={changes}
      fileActions={{
        actions: (file) =>
          file.action === 'untracked'
            ? [{
                id: 'remove', label: 'removeFile', variant: 'danger' as const, disabled: true,
                reason: 'fileActionUnavailable',
              }]
            : [{ id: 'restore', label: 'revert', variant: 'danger' as const, run: restore }],
      }}
    />,
  );
  await user.pointer({ target: screen.getByText('new.txt'), keys: '[MouseRight]' });
  const remove = await screen.findByRole('menuitem', { name: /removeFile/u });
  expect(remove.hasAttribute('data-disabled')).toBe(true);
  expect(screen.getByText('fileActionUnavailable')).toBeTruthy();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();

  await user.pointer({ target: screen.getByText('changed.txt'), keys: '[MouseRight]' });
  await user.click(await screen.findByRole('menuitem', { name: 'revert' }));
  expect(restore).toHaveBeenCalledOnce();
});

it('never paints a focus-visible outline on rows moved by keyboard', async () => {
  const user = userEvent.setup();
  render(<MekaVcsChangeTree changes={mekaTreeChanges} />);
  await user.tab();
  await user.keyboard('{ArrowDown}{ArrowDown}');
  const row = mekaTreeItem('proto/game/level.txt · change.edit');
  expect(document.activeElement).toBe(row);
  expect(row.className).toContain('outline-none');
  expect(row.className).not.toContain('focus-visible');
  expect(row.firstElementChild?.className ?? '').not.toContain('outline');
  expect(row.getAttribute('aria-selected')).toBe('true');
});
