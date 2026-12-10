// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ConfirmDialogProvider,
  useConfirmDialog,
} from '@/components/ui/confirm-dialog-provider';
import { __resetConfirmDialogKeyboardGuardForTests } from '@/lib/confirmDialogKeyboardGuard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/scrollbarAutoHide', () => ({
  flashScrollbar: () => {},
}));

const COPY = {
  title: '占用「saga2_project-3」？',
  description: '占用后其他人无法使用，直到你释放 / 结束任务。',
  confirmText: '占用',
  cancelText: '取消',
};

let confirmResult: Promise<boolean> | null = null;
let confirmResolved: boolean | null = null;

function Harness() {
  const { confirm } = useConfirmDialog();
  return (
    <div>
      <textarea aria-label="composer" />
      <button
        type="button"
        onClick={() => {
          confirmResult = confirm(COPY);
          void confirmResult.then((value) => {
            confirmResolved = value;
          });
        }}
      >
        发送
      </button>
    </div>
  );
}

function renderHarness() {
  return render(
    <ConfirmDialogProvider>
      <Harness />
    </ConfirmDialogProvider>,
  );
}

async function openConfirm() {
  renderHarness();
  const composer = screen.getByLabelText('composer') as HTMLTextAreaElement;
  composer.focus();
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  const cancel = await screen.findByRole('button', { name: COPY.cancelText });
  return { composer, cancel };
}

beforeEach(() => {
  __resetConfirmDialogKeyboardGuardForTests();
  confirmResult = null;
  confirmResolved = null;
});

afterEach(cleanup);

describe('ConfirmDialog 关闭后的焦点与关框键', () => {
  it('框打开时 Enter/Esc 归确认框；输入框上的同名键被拦下', async () => {
    const { composer } = await openConfirm();
    expect(screen.getByRole('alertdialog')).toBeTruthy();

    expect(fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(composer, { key: 'Escape', code: 'Escape' })).toBe(false);
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('用 Enter 取消后：焦点回到输入框，关框的那个 Enter 不会被输入框吃掉', async () => {
    const { composer, cancel } = await openConfirm();
    expect(document.activeElement).toBe(cancel);

    fireEvent.keyDown(cancel, { key: 'Enter', code: 'Enter' });
    fireEvent.click(cancel);

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(confirmResolved).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(composer));

    expect(fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' })).toBe(true);
  });

  it('鼠标取消不记录关框键：下一次 Enter 正常属于用户', async () => {
    const { composer, cancel } = await openConfirm();
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(confirmResolved).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(composer));

    expect(fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' })).toBe(true);
  });

  it('确认关闭后同样归还焦点，且关框键不会被下层再消费一次', async () => {
    const { composer } = await openConfirm();
    const confirmButton = screen.getByRole('button', { name: COPY.confirmText });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: COPY.cancelText }));

    fireEvent.keyDown(confirmButton, { key: 'Enter', code: 'Enter' });
    fireEvent.click(confirmButton);

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(confirmResolved).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(composer));
    expect(fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' })).toBe(true);
  });

  it('Esc 关框后焦点回到输入框，且 Esc 也被一次性抑制', async () => {
    const { composer, cancel } = await openConfirm();
    fireEvent.keyDown(cancel, { key: 'Escape', code: 'Escape' });
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(composer));

    expect(fireEvent.keyDown(composer, { key: 'Escape', code: 'Escape' })).toBe(false);
    expect(fireEvent.keyDown(composer, { key: 'Escape', code: 'Escape' })).toBe(true);
  });

  it('输入法组字中的 Enter 不拦（选字不能被当成发送或关框）', async () => {
    const { composer } = await openConfirm();
    expect(fireEvent.keyDown(composer, { key: 'Process', code: 'Process' })).toBe(true);
    act(() => {
      fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter', isComposing: true });
    });
  });
});
