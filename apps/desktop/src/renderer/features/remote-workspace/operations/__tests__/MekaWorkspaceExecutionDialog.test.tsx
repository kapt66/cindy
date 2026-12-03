// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import i18n, { i18nReady } from '@/i18n';
import { MekaWorkspaceExecutionDialog } from '../MekaWorkspaceExecutionDialog';

afterEach(cleanup);

it('keeps close distinct from one cancellation request and shows only close once the controller settles', async () => {
  await i18nReady;
  const cancel = vi.fn();
  function Fixture({ terminal }: { terminal: boolean }) {
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>Run status</button>
      <MekaWorkspaceExecutionDialog open={open} onClose={() => setOpen(false)}
        title="Test execution" phase={terminal ? 'terminal' : 'running'}
        cancel={{ request: cancel }} rows={[{ id: 'stage', stage: 'Remote stage', status: 'Waiting' }]}
        logs={{ lines: [{ sequence: 1, text: '<client event>' }], truncated: true }} />
    </>;
  }
  const fixture = render(<Fixture terminal={false} />);
  const opener = screen.getByRole('button', { name: 'Run status' });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole('dialog', { name: 'Test execution' });
  const getAction = (name: string) => within(dialog).getByRole('button', { name: i18n.t(name) });
  const close = getAction('mekaWorkspaceExecution.close');
  await waitFor(() => expect(document.activeElement).toBe(close));
  expect(within(dialog).getByText('<client event>')).toBeTruthy();
  expect(within(dialog).getByText(i18n.t('mekaWorkspaceExecution.logsTruncated'))).toBeTruthy();
  fireEvent.keyDown(close, { key: 'Escape' });
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(opener);
  let reopened = screen.getByRole('dialog', { name: 'Test execution' });
  const terminate = within(reopened).getByRole('button', { name: i18n.t('mekaWorkspaceExecution.terminate') });
  fireEvent.click(terminate);
  fireEvent.click(terminate);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect((within(reopened).getByRole('button', { name: i18n.t('mekaWorkspaceExecution.terminating') }) as HTMLButtonElement).disabled).toBe(true);
  fixture.rerender(<Fixture terminal />);
  reopened = screen.getByRole('dialog', { name: 'Test execution' });
  expect(within(reopened).getAllByRole('button').map((button) => button.textContent)).toEqual([i18n.t('mekaWorkspaceExecution.close')]);
});
