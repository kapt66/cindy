/** @vitest-environment jsdom */
import * as Dialog from '@radix-ui/react-dialog';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MekaReviewAddRepoDialog, type MekaReviewAddRepoDialogProps } from '../MekaReviewAddRepoDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

const items = [
  { remoteProjectId: 'game-id', displayName: 'Game Client', repoKey: 'git:play', branch: 'release/dev', alreadyIncluded: false },
  { remoteProjectId: 'tools-id', displayName: 'Build Tools', alreadyIncluded: true },
] satisfies MekaReviewAddRepoDialogProps['items'];

function dialogProps() {
  return { open: true, loading: false, items, onRetry: vi.fn(), onSelect: vi.fn(), onOpenChange: vi.fn() };
}

afterEach(cleanup);

describe('MekaReviewAddRepoDialog', () => {
  it('shows repository metadata, prevents selecting included projects and closes after selecting a new project', () => {
    const props = dialogProps();
    render(<MekaReviewAddRepoDialog {...props} />);
    const dialog = screen.getByRole('dialog', { name: '添加仓库' });
    const included = within(dialog).getByRole<HTMLButtonElement>('button', { name: /Build Tools/ });
    expect(within(included).getByText('已添加')).toBeTruthy();
    expect(included.disabled).toBe(true);
    fireEvent.click(included);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onOpenChange).not.toHaveBeenCalled();

    const available = within(dialog).getByRole('button', { name: /Game Client/ });
    expect(within(available).getByText('git:play')).toBeTruthy();
    expect(within(available).getByText('release/dev')).toBeTruthy();
    fireEvent.click(available);
    expect(props.onSelect).toHaveBeenCalledExactlyOnceWith('game-id');
    expect(props.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([' Client ', 'GIT:PLAY', 'RELEASE/DEV'])('filters case-insensitively using %s', (term) => {
    render(<MekaReviewAddRepoDialog {...dialogProps()} />);
    fireEvent.change(screen.getByLabelText('按仓库名或分支筛选'), { target: { value: term } });
    expect(screen.getByRole('button', { name: /Game Client/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Build Tools/ })).toBeNull();
  });

  it('shows loading, the supplied error with retry, and an empty result', () => {
    const props = { ...dialogProps(), items: [] };
    const { rerender } = render(<MekaReviewAddRepoDialog {...props} loading />);
    expect(screen.getByRole('status').textContent).toBe('加载中…');
    expect(screen.queryByText('暂无更多可添加的远程项目')).toBeNull();
    rerender(<MekaReviewAddRepoDialog {...props} error="远程项目暂不可用" />);
    expect(screen.getByRole('alert').textContent).toBe('远程项目暂不可用');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(props.onRetry).toHaveBeenCalledOnce();
    rerender(<MekaReviewAddRepoDialog {...props} />);
    expect(screen.getByText('暂无更多可添加的远程项目')).toBeTruthy();
  });

  it('closes only the nested dialog on Escape and resets the filter when reopened', async () => {
    const props = dialogProps();
    function NestedPicker() {
      const [open, setOpen] = useState(false);
      return (
        <Dialog.Root open>
          <Dialog.Content aria-describedby={undefined}>
            <Dialog.Title>提审</Dialog.Title>
            <button onClick={() => setOpen(true)}>打开仓库选择器</button>
            <MekaReviewAddRepoDialog {...props} open={open} onOpenChange={setOpen} />
          </Dialog.Content>
        </Dialog.Root>
      );
    }

    render(<NestedPicker />);
    const trigger = screen.getByRole('button', { name: '打开仓库选择器' });
    trigger.focus();
    fireEvent.click(trigger);
    const search = screen.getByLabelText<HTMLInputElement>('按仓库名或分支筛选');
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'no match' } });
    expect(screen.getByText('没有匹配结果')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '添加仓库' })).toBeNull();
    expect(screen.getByRole('dialog', { name: '提审' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    fireEvent.click(trigger);
    expect(screen.getByLabelText<HTMLInputElement>('按仓库名或分支筛选').value).toBe('');
  });
});
