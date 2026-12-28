// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProviderView } from '@cindy/model-providers';
import { readOnlyProviderModels, ReadOnlyProviderModelSection } from '../ReadOnlyProviderModels';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('ReadOnlyProviderModelSection refresh', () => {
  it('leaves the section without a refresh action when no handler is provided', () => {
    render(<ReadOnlyProviderModelSection title="Models" models={[]} note={null} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('refreshes even when an empty catalog is shown as a note', () => {
    const onRefresh = vi.fn();
    render(<ReadOnlyProviderModelSection title="Models" models={[]} note="No models" onRefresh={onRefresh} />);
    fireEvent.click(screen.getByRole('button', { name: 'settings.providers.models.refreshBuiltinAria' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('disables refresh while busy and enables it again after loading', () => {
    const onRefresh = vi.fn();
    const view = render(<ReadOnlyProviderModelSection title="Models" models={[]} note={null} onRefresh={onRefresh} refreshing />);
    const button = screen.getByRole('button', { name: 'settings.providers.models.refreshingAria' });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.animate-spinner')).not.toBeNull();
    fireEvent.click(button);
    expect(onRefresh).not.toHaveBeenCalled();

    view.rerender(<ReadOnlyProviderModelSection title="Models" models={[]} note={null} onRefresh={onRefresh} />);
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-busy')).toBe('false');
    expect(button.querySelector('.animate-spinner')).toBeNull();
    fireEvent.click(button);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

it('keeps different route IDs visible while deduplicating the same ID across engines', () => {
  const model = (id: string) => ({ id, name: 'GPT-6.1-Sol', contextWindow: 32000, efforts: [], defaultEffort: null, defaultEnabled: true });
  const provider: ProviderView = {
    id: 'openai', name: 'OpenAI', source: 'builtin', connected: true,
    auth: { method: 'none' }, agents: ['codex', 'pi'], routing: {},
    models: { codex: [model('gpt-6.1-sol')], pi: [model('gpt-6.1-sol'), model('chatgpt/gpt-6.1-sol'), { ...model('hidden'), disabled: true }] },
  };
  const rows = readOnlyProviderModels(provider, undefined);
  const view = render(<ReadOnlyProviderModelSection title="Models" models={rows} note={null} />);
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(Array.from(view.container.querySelectorAll('li')).map(row => row.textContent)).toEqual([
    'GPT-6.1-Solgpt-6.1-sol', 'GPT-6.1-Solchatgpt/gpt-6.1-sol',
  ]);
  expect(screen.getByText('chatgpt/gpt-6.1-sol')).toBeTruthy();
});

it('supports additive key, icon, subtitle, trailing, toolbar, noteTestId, and refreshButtonTestId props', () => {
  const onRefresh = vi.fn();
  const { rerender } = render(
    <ReadOnlyProviderModelSection
      title="Available models"
      models={[
        {
          key: 'src-a::gpt-5.4',
          id: 'gpt-5.4',
          name: 'GPT-5.4',
          icon: <span data-testid="row-icon-a">A</span>,
          subtitle: 'gpt-5.4 · 1M · OpenAI · Mac A',
          trailing: <span data-testid="row-trailing-a">92%</span>,
        },
        {
          key: 'src-b::gpt-5.4',
          id: 'gpt-5.4',
          name: 'GPT-5.4',
          icon: <span data-testid="row-icon-b">B</span>,
          subtitle: 'gpt-5.4 · OpenAI · Mac B',
          trailing: <span data-testid="row-trailing-b">Paused</span>,
        },
      ]}
      note={null}
      toolbar={<input aria-label="Search models" />}
      onRefresh={onRefresh}
      refreshButtonTestId="custom-refresh-btn"
      testId="custom-models-list"
    />,
  );

  expect(screen.getByTestId('custom-models-list')).toBeTruthy();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.getByTestId('row-icon-a')).toBeTruthy();
  expect(screen.getByTestId('row-icon-b')).toBeTruthy();
  expect(screen.getByText('gpt-5.4 · 1M · OpenAI · Mac A')).toBeTruthy();
  expect(screen.getByText('gpt-5.4 · OpenAI · Mac B')).toBeTruthy();
  expect(screen.getByTestId('row-trailing-a').textContent).toBe('92%');
  expect(screen.getByTestId('row-trailing-b').textContent).toBe('Paused');
  expect(screen.getByLabelText('Search models')).toBeTruthy();

  fireEvent.click(screen.getByTestId('custom-refresh-btn'));
  expect(onRefresh).toHaveBeenCalledTimes(1);

  rerender(
    <ReadOnlyProviderModelSection
      title="Available models"
      models={[]}
      note="Empty state"
      noteTestId="custom-note"
    />,
  );
  expect(screen.getByTestId('custom-note').textContent).toBe('Empty state');
});
