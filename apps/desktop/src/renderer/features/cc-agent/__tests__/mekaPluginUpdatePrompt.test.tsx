/**
 * 新建本机 Meka 助理会话前的插件更新确认。
 *
 * 生产入口是侧栏「在项目里新建对话 / 正式流程对话」以及草稿页选中 Meka 项目时的
 * `confirmBeforeNewMekaSession()`：有更新时先问；「去更新」跳到 Meka 插件页并停止新建，
 * 「继续」返回原流程。市场不可达必须 fail-open。
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import {
  readMekaPluginPendingUpdates,
  resetMekaPluginPendingUpdatesForTest,
} from '../../plugin/lib/mekaPluginUpdateCheck';
import { useMekaPluginUpdatePrompt } from '../hooks/useMekaPluginUpdatePrompt';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: { names?: string }) =>
      options?.names ? `${key}|${options.names}` : key,
  }),
}));

const pendingUpdates = vi.fn();

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}</span>;
}

function NewSessionHarness() {
  const { confirmBeforeNewMekaSession } = useMekaPluginUpdatePrompt();
  const [result, setResult] = useState('pending');
  return (
    <>
      <button
        type="button"
        onClick={() => {
          void confirmBeforeNewMekaSession().then((proceed) => {
            setResult(proceed ? 'proceed' : 'stopped');
          });
        }}
      >
        新建 Meka 会话
      </button>
      <span data-testid="result">{result}</span>
      <LocationProbe />
    </>
  );
}

function renderHarness() {
  return render(
    <MemoryRouter initialEntries={['/cc-agent/new']}>
      <ConfirmDialogProvider>
        <NewSessionHarness />
      </ConfirmDialogProvider>
    </MemoryRouter>,
  );
}

async function startNewSession() {
  fireEvent.click(screen.getByRole('button', { name: '新建 Meka 会话' }));
}

describe('Meka plugin update prompt before a new session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMekaPluginPendingUpdatesForTest();
    pendingUpdates.mockResolvedValue([]);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaPluginMarket: { pendingUpdates } },
    });
  });

  it('stops the new session and offers the Meka plugin page when an update exists', async () => {
    pendingUpdates.mockResolvedValue([
      { pluginId: 'meka-docs', name: 'Meka Docs', version: '1.2.0' },
    ]);
    renderHarness();
    await startNewSession();

    fireEvent.click(
      await screen.findByRole('button', { name: 'meka.pluginUpdatePrompt.update' }),
    );

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('stopped'));
    expect(screen.getByTestId('location').textContent).toBe('/cc-agent/meka/plugins');

    // 「去更新」会先作废答案：下次新建必须重新问市场，不能拿旧结果再弹一次。
    expect(pendingUpdates).toHaveBeenCalledTimes(1);
    await readMekaPluginPendingUpdates();
    expect(pendingUpdates).toHaveBeenCalledTimes(2);
  });

  it('continues the new session when the user chooses to continue', async () => {
    pendingUpdates.mockResolvedValue([
      { pluginId: 'meka-docs', name: 'Meka Docs', version: '1.2.0' },
    ]);
    renderHarness();
    await startNewSession();

    fireEvent.click(
      await screen.findByRole('button', { name: 'meka.pluginUpdatePrompt.continue' }),
    );

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('proceed'));
    expect(screen.getByTestId('location').textContent).toBe('/cc-agent/new');
  });

  it('creates the session without a dialog when every installed plugin is current', async () => {
    renderHarness();
    await startNewSession();

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('proceed'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('still creates the session when the market cannot be read', async () => {
    pendingUpdates.mockRejectedValue(new Error('market unavailable'));
    renderHarness();
    await startNewSession();

    await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('proceed'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('invalidates its cached answer as soon as installed plugins change', async () => {
    const installedChangeListeners: Array<() => void> = [];
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        ghosts: {
          onChanged: (callback: () => void) => {
            installedChangeListeners.push(callback);
            return () => undefined;
          },
        },
        mekaPluginMarket: { pendingUpdates },
      },
    });
    pendingUpdates
      .mockResolvedValueOnce([{ pluginId: 'meka-docs', name: 'Meka Docs', version: '1.2.0' }])
      .mockResolvedValueOnce([]);

    await expect(readMekaPluginPendingUpdates()).resolves.toHaveLength(1);
    expect(installedChangeListeners).toHaveLength(1);
    installedChangeListeners[0]!();

    await expect(readMekaPluginPendingUpdates()).resolves.toEqual([]);
    expect(pendingUpdates).toHaveBeenCalledTimes(2);
  });
});
