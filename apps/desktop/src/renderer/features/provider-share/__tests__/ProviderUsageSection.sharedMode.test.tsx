// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProviderUsageSection } from '../ProviderUsageSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuthUser: () => ({ name: 'Local Owner', avatar: null }),
}));

vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({
  useDeviceLinkDeviceList: () => [],
}));

vi.mock('@/features/provider-group/useLocalProviderGroups', () => ({
  useLocalProviderGroups: () => ({}),
}));

vi.mock('../providerShareNames', () => ({
  providerShareComputerName: () => 'Computer',
  useProviderShareOwnerNameOf: () => () => null,
}));

const TIME_FORMAT = {
  date: (value: number) => String(value),
  relative: (value: number) => String(value),
};

afterEach(() => {
  cleanup();
});

describe('ProviderUsageSection shared mode loading, error, and empty states', () => {
  it('omits synthetic self row and empty breakdown card when sharedUsage is null during loading or failure', () => {
    const { rerender } = render(
      <ProviderUsageSection
        providerId="meka"
        sharedUsage={null}
        history={null}
        status="loading"
        legacyOwn={null}
        members={[]}
        selfDeviceName={null}
        groupConfig={null}
        time={TIME_FORMAT}
      />,
    );

    expect(screen.getByText('providerShare.manage.loading')).toBeTruthy();
    expect(screen.queryByTestId('provider-usage-row')).toBeNull();
    expect(screen.queryByText('Local Owner')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();

    rerender(
      <ProviderUsageSection
        providerId="meka"
        sharedUsage={null}
        history={null}
        status="failed"
        legacyOwn={null}
        members={[]}
        selfDeviceName={null}
        groupConfig={null}
        time={TIME_FORMAT}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain('providerGroup.usage.loadFailed');
    expect(screen.queryByTestId('provider-usage-row')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('renders a single empty message without an orphan table header when sharedUsage has zero active parties', () => {
    render(
      <ProviderUsageSection
        providerId="meka"
        sharedUsage={{
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          parties: [],
        }}
        history={null}
        status="ready"
        legacyOwn={null}
        members={[]}
        selfDeviceName={null}
        groupConfig={null}
        time={TIME_FORMAT}
      />,
    );

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByText('usageHistory.empty')).toHaveLength(1);
  });

  it('keeps the empty message visible without flashing an empty card body while refreshing an already-loaded empty summary', () => {
    render(
      <ProviderUsageSection
        providerId="meka"
        sharedUsage={{
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          parties: [],
        }}
        history={null}
        status="loading"
        legacyOwn={null}
        members={[]}
        selfDeviceName={null}
        groupConfig={null}
        time={TIME_FORMAT}
      />,
    );

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByText('usageHistory.empty')).toHaveLength(1);
  });

  it('keeps owner mode unchanged when sharedUsage is undefined', () => {
    render(
      <ProviderUsageSection
        providerId="openai"
        history={null}
        status="loading"
        legacyOwn={null}
        members={[]}
        selfDeviceName="My Mac"
        groupConfig={null}
        time={TIME_FORMAT}
      />,
    );

    const rows = screen.getAllByTestId('provider-usage-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.getAttribute('data-usage-party')).toBe('self');
  });
});
