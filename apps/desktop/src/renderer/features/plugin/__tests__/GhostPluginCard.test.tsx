/**
 * Regression coverage for installed Plugin card actions (redesigned card:
 * whole-card opens detail, kind-specific primary button, manage entry),
 * market card actions, the legacy recovery notice, and market success navigation
 * (first install opens detail; update stays put).
 *
 * Also locks the no-false-positive rule: a card without an offered update must not
 * claim the Plugin is up to date, because the server-side release projection can
 * have withheld a higher release without any wire fact saying so.
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string; value?: string }) =>
      (key === 'settings.ghosts.market.detailsAria' ||
        key === 'settings.ghosts.market.replaceAria' ||
        key === 'settings.ghosts.reapproval.actionAria') &&
      options?.name
        ? `${key}:${options.name}`
        : options?.value !== undefined ? `${options.value} ${key}` : key,
    i18n: { language: 'en' },
  }),
  // 页面经批量更新控制器引 @/i18n,其 init 链路需要这些导出。
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  I18nextProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: null, mode: 'signed-out', dataOwnerId: null }),
}));

import {
  __installedPluginLayoutForTests,
  GhostPluginCard,
  LegacyGhostRecoveryNotice,
  MarketPluginCard,
  shouldOpenInstalledDetailAfterMarketSuccess,
} from '../GhostPluginPage';
import {
  __ingestGhostBadgeForTest,
  __resetGhostUnreadForTest,
} from '@/cindy-brain/ghostUnreadStore';
import type { GhostPluginListItem } from '../lib/ghostPluginViewModel';
import {
  __resetPluginInstallProgressForTest,
  beginPluginInstallProgress,
  failPluginInstallProgress,
} from '../lib/pluginInstallProgress';
import type { PluginMarketItem } from '../../../../shared/pluginMarket';
import { PluginPublisherBadge } from '../PluginPublisherBadge';

const {
  InstalledPluginDisclosure,
  InstalledPluginOverflow,
  MAX_COLLAPSED_INSTALLED_PLUGIN_PREVIEWS,
  MAX_VISIBLE_INSTALLED_PLUGINS,
  visibleInstalledPluginItems,
} = __installedPluginLayoutForTests;

describe('shouldOpenInstalledDetailAfterMarketSuccess', () => {
  it('opens the installed detail after a first-time market install', () => {
    expect(shouldOpenInstalledDetailAfterMarketSuccess(false)).toBe(true);
  });

  it('stays on the current page after an update or replacement', () => {
    expect(shouldOpenInstalledDetailAfterMarketSuccess(true)).toBe(false);
  });
});

const commandPlugin: GhostPluginListItem = {
  id: 'filo-google',
  ghostId: 'filo-google',
  name: 'Filo Google',
  description: 'Google services',
  version: '1.0.0',
  enabled: true,
  canUse: true,
  approvalState: 'approved',
  builtin: false,
  tabPanel: false,
  hasMainView: false,
  mainViewTitle: null,
  oauthAuthorizationExpired: false,
};

it('renders older Host facts in the standard card without invented version, updates or local actions', () => {
  const manage = vi.fn();
  const item = { id: 'remote-notes', name: 'Remote notes', description: 'Saved on the selected computer', enabled: false,
    iconDataUrl: 'data:image/png;base64,aWNvbg==' };
  const { container } = render(<GhostPluginCard item={item} readOnly showLocalUnread={false} onManage={manage} onPrimary={vi.fn()} />);
  expect(container.querySelector('img')?.getAttribute('src')).toBe(item.iconDataUrl);
  expect(screen.getByText('settings.ghosts.detail.disabledLabel')).toBeTruthy();
  expect(screen.queryByText('settings.ghosts.page.upToDate')).toBeNull();
  expect(screen.queryByText('settings.ghosts.page.manageAction')).toBeNull();
  expect(container.textContent).not.toContain('undefined');
  fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.market.details' }));
  expect(manage).toHaveBeenCalledTimes(1);
});

const panelPlugin: GhostPluginListItem = {
  ...commandPlugin,
  id: 'signoff-board',
  name: 'Signoff Board',
  tabPanel: true,
};

const toolPlugin: GhostPluginListItem = {
  ...commandPlugin,
  id: 'pure-tool',
  name: 'Pure Tool',
  canUse: false,
};


const mainViewPlugin: GhostPluginListItem = {
  ...panelPlugin,
  id: 'workspace',
  name: 'Workspace',
  hasMainView: true,
  mainViewTitle: 'Workspace',
};

/** 未读角标点:AttentionDot 渲染的 aria-hidden 圆点,颜色走 `--card-status-*` token。 */
const unreadDot = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('span[aria-hidden][class*="--card-status-"]');

/** 卡片的元信息行:article 的 `aria-describedby` 指向的 `#metadataId`。 */
const metadataRow = (container: HTMLElement) => {
  const describedBy = container.querySelector('article')?.getAttribute('aria-describedby');
  return describedBy ? container.ownerDocument.getElementById(describedBy) : null;
};

const marketPlugin: PluginMarketItem = {
  pluginId: 'release-google-calendar',
  ghostId: 'google-calendar',
  name: 'Google Calendar',
  description: 'Connect Google Calendar',
  author: 'Cindy',
  publisherKind: 'official',
  scope: 'public',
  organizationId: null,
  defaultInstall: false,
  releaseId: 'release-1',
  version: '1.3.11',
  publishedAt: '2026-07-25T00:00:00.000Z',
  icon: null,
  installState: 'not-installed',
  enabled: null,
  sourceType: 'server',
  sourceMarketName: null,
};

describe('GhostPluginCard', () => {
  // 未读是模块级 store,用例间必须互不串味。
  afterEach(() => __resetGhostUnreadForTest());

  it('opens plugin details from the whole card for a command plugin', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={commandPlugin} onPrimary={onPrimary} onManage={onManage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Filo Google' }));
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
    // 指令型主按钮仍是「对话」,不随整卡改成详情。
    expect(screen.getByRole('button', { name: 'settings.ghosts.page.chatAria' })).toBeTruthy();
  });

  it('keeps the conversation pill as the command plugin primary action', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={commandPlugin} onPrimary={onPrimary} onManage={onManage} />);

    fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.page.chatAria' }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(onManage).not.toHaveBeenCalled();
  });

  it('keeps the development package action isolated from the installed card navigation', () => {
    const onPackage = vi.fn();
    const onManage = vi.fn();
    const { container } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        sourceTag="settings.ghosts.meka.dev.badge"
        onPrimary={vi.fn()}
        onManage={onManage}
        onDevelopmentPackage={onPackage}
      />,
    );

    expect(container.querySelector('[data-testid="plugin-dev-ribbon"]')).toBeTruthy();
    // 来源徽标并入标题行(紧挨插件名的小标签),不再占用元信息行。
    const devBadge = screen.getByText('settings.ghosts.meka.dev.badge');
    expect(devBadge.parentElement).toBe(screen.getByText('Filo Google').parentElement);
    expect(metadataRow(container)?.contains(devBadge)).toBe(false);
    const packageButton = screen.getByRole('button', {
      name: 'settings.ghosts.meka.dev.packageAction',
    });
    // 2026-11-18 对齐上游:开发动作不再单独占一行大按钮,「打包」与「管理」同在上半图标行。
    expect(packageButton.parentElement).toBe(
      screen.getByRole('button', { name: 'settings.ghosts.page.manageAria' }).parentElement,
    );
    fireEvent.click(packageButton);
    expect(onPackage).toHaveBeenCalledTimes(1);
    expect(onManage).not.toHaveBeenCalled();
  });

  /*
   * 测试价值
   * - 生产入口与可观察结果:上游「插件」页与远程插件页的已装卡都没有
   *   `installationLabelKey`(它只在 namespaceState==='confirmed' 时派生),来源文案
   *   必须回退到调用方给的 `sourceLabel`,并落在元信息行(aria-describedby 指向的那一行)。
   * - Bug／规则依据:`cc4fb0a481` 删掉这条回退后,上游已装卡的来源整条消失
   *   (RemotePluginPage 的 namespace 文本还被挪进标题行)。回退是上游语义,恢复它,
   *   同时新增的 `sourceTag` 只给开发副本的标题行徽标,两者不互相污染。
   * - 现有覆盖缺口:只覆盖过开发徽标(sourceTag),没有覆盖这条回退。
   * - 最小失败输入:`{ ...commandPlugin }` + `sourceLabel`,不带 installationLabelKey。
   * - tier:unit(jsdom 组件渲染)。
   */
  it('falls back to the caller source label in the metadata row when the install has no label key', () => {
    const { container } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'local-installed' }}
        sourceLabel="settings.ghosts.page.origin.local"
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );

    const source = screen.getByText('settings.ghosts.page.origin.local');
    expect(metadataRow(container)?.contains(source)).toBe(true);
    // 同一串来源只出现一次:标题行没有并排的小徽标。
    expect(screen.getAllByText('settings.ghosts.page.origin.local')).toHaveLength(1);
  });

  /*
   * 测试价值
   * - 生产入口与可观察结果:`GhostPluginCard` 在开发副本的源码版本与运行版本不一致时
   *   只显示「尚未同步」这条事实,**不出现任何手动同步按钮**;一致或事实缺失时不显示。
   *   这条事实 2026-11-18 起并入元信息行(行内小字),不再单独占一行把卡片撑高。
   * - Bug／规则依据:2026-11-18 用户裁决——本地(dev)插件与线上插件本来就分开,
   *   同步由 watcher 自动完成,卡片不需要(也不应该有)通用同步按钮;
   *   上一批 `d732f1d6e6` 加的按钮与 `meka-dev-plugins:resync` 已按此裁决删除。
   *   （2026-11-30 只对「被权限确认挡住」这一种状态放宽,见下一条用例。）
   * - 现有覆盖缺口:既有卡片用例只覆盖打包动作冒泡,没有版本漂移事实。
   * - 最小失败输入:sourceVersion=1.1.0 / installedVersion=1.0.0 的卡片。
   * - tier:unit(jsdom 组件渲染)。
   */
  it('shows an unsynced source version as information and never adds a sync button', () => {
    const { container } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        mekaDevSourceVersion="1.1.0"
        mekaDevInstalledVersion="1.0.0"
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );

    const drift = container.querySelector('[data-testid="meka-dev-version-drift"]');
    expect(drift).toBeTruthy();
    expect(drift?.textContent).toBe('settings.ghosts.meka.dev.sourceOutOfSync');
    // 提示是纯信息:块内没有任何可点击控件(旧版的「同步」按钮不再出现)。
    expect(drift?.querySelector('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'settings.ghosts.meka.dev.syncNow' })).toBeNull();
    // 它属于元信息行(aria-describedby 指向的那一行),不是单独的一整行。
    expect(metadataRow(container)?.contains(drift)).toBe(true);
  });

  /*
   * 测试价值
   * - 生产入口与可观察结果:开发目录后台同步失败时,卡片在元信息行里标出「同步失败」,
   *   并把 `MekaDevPluginItem.error` 原样以单行截断显示(`title` 留全文)。
   * - Bug／规则依据:2026-11-18 用户裁决——删除手动同步入口后,失败原因必须自己可见,
   *   否则失败不可诊断(真实案例:`meka-submit` 的 description 超过 300 字符);
   *   同一裁决的样式要求:状态与原因留在元信息行,不能各占一行把卡片撑高。
   * - 现有覆盖缺口:既有用例没有任何同步失败原因的渲染覆盖。
   * - 最小失败输入:带 `mekaDevError` + `developmentSyncFailed` 的开发卡。
   * - tier:unit(jsdom 组件渲染)。
   */
  it('shows the development sync failure reason with the full text on hover', () => {
    const reason = '生成开发插件包失败：ghost.json 的 description 超过 300 字符';
    const { container } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        developmentSyncFailed
        mekaDevError={reason}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );

    expect(screen.getByText('settings.ghosts.meka.dev.syncError')).toBeTruthy();
    const error = container.querySelector('[data-testid="meka-dev-sync-error"]');
    expect(error?.textContent).toBe(reason);
    expect(error?.getAttribute('title')).toBe(reason);
    expect(metadataRow(container)?.contains(error)).toBe(true);
  });

  it('stays quiet when the source and running versions agree or are unknown', () => {
    const { container, rerender } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        mekaDevSourceVersion="1.0.0"
        mekaDevInstalledVersion="1.0.0"
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="meka-dev-version-drift"]')).toBeNull();

    rerender(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        mekaDevSourceVersion="1.1.0"
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="meka-dev-version-drift"]')).toBeNull();
  });

  /*
   * 测试价值
   * - 生产入口与可观察结果:开发目录后台同步被「更新新增权限」挡住时,卡片标出
   *   「待确认新增权限」(与普通「同步失败」区分),并给两个出口:一次性的「同步」
   *   (走 prompt 授权)与「以后自动」。不开预授权时这两个出口都不出现。
   * - Bug／规则依据:2026-11-30 用户裁决——Dev 模式应当始终跑最新版;自动同步若不能
   *   替用户点头(权限扩张必须真人确认),至少要给一个按钮。它只对这一种状态放宽
   *   2026-11-18「不提供手动同步按钮」的裁决,普通版本漂移仍是纯信息。
   * - 现有覆盖缺口:既有用例只覆盖「同步失败」与版本漂移,没有「等权限确认」。
   * - 最小失败输入:errorCode=CONSENT_REQUIRED 的开发卡。
   * - tier:unit(jsdom 组件渲染)。
   */
  it('offers a one-shot sync and an auto-accept opt-in only when permissions block the sync', () => {
    const onSync = vi.fn();
    const onAuto = vi.fn();
    const { container, rerender } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        developmentSyncFailed
        mekaDevConsentRequired
        mekaDevError="Plugin update adds permissions and requires user confirmation"
        onDevelopmentSync={onSync}
        onDevelopmentAutoAccept={onAuto}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-testid="meka-dev-consent-required"]')).toBeTruthy();
    // 与普通失败分开：同一时刻只出现「待确认新增权限」这一条。
    expect(container.querySelector('[data-testid="meka-dev-sync-failed"]')).toBeNull();
    expect(container.querySelector('[data-testid="meka-dev-consent-required"]')?.textContent).toBe(
      'settings.ghosts.meka.dev.consentRequired',
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'settings.ghosts.meka.dev.consentSyncAria' }),
    );
    expect(onSync).toHaveBeenCalledOnce();
    fireEvent.click(container.querySelector('[data-testid="meka-dev-consent-auto-accept"]')!);
    expect(onAuto).toHaveBeenCalledWith(true);

    // 预授权已开：换成可点关闭的「权限变化自动同步」，不再显示「以后自动」。
    rerender(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        mekaDevAutoAccept
        onDevelopmentAutoAccept={onAuto}
        onDevelopmentSync={onSync}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="meka-dev-consent-auto-accept"]')).toBeNull();
    fireEvent.click(container.querySelector('[data-testid="meka-dev-auto-accept"]')!);
    expect(onAuto).toHaveBeenLastCalledWith(false);

    // 普通失败（清单不合格、打包失败…）同样给重试出口：失败可自愈，版本漂移才是纯信息。
    rerender(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'meka-dev-demo-plugin' }}
        development
        developmentSyncFailed
        mekaDevError="生成开发插件包失败"
        onDevelopmentSync={onSync}
        onDevelopmentAutoAccept={onAuto}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="meka-dev-consent-required"]')).toBeNull();
    expect(container.querySelector('[data-testid="meka-dev-sync-failed"]')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'settings.ghosts.meka.dev.consentSyncAria' }),
    );
    expect(onSync).toHaveBeenCalledTimes(2);
  });

  it('projects Meka update progress into the card action', () => {
    render(
      <GhostPluginCard
        item={commandPlugin}
        updateVersion="1.1.0"
        updateBusy
        updateProgress={{
          operationId: '00000000-0000-4000-8000-000000000001',
          pluginId: commandPlugin.id,
          phase: 'installing',
          downloadedBytes: 10,
          totalBytes: 10,
        }}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );

    expect(screen.getByText('settings.ghosts.market.updating')).toBeTruthy();
  });

  it('labels the primary button 使用 for a tab-panel plugin', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={panelPlugin} onPrimary={onPrimary} onManage={onManage} />);

    fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.page.useAria' }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(onManage).not.toHaveBeenCalled();
  });

  it('opens plugin details from the whole card for a tab-panel plugin', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={panelPlugin} onPrimary={onPrimary} onManage={onManage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Signoff Board' }));
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it('keeps the tab-panel action when the plugin also declares main-view', () => {
    const onPrimary = vi.fn();
    render(<GhostPluginCard item={mainViewPlugin} onPrimary={onPrimary} onManage={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.page.useAria' }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'settings.ghosts.page.openAria' })).toBeNull();
  });

  it('does not add a primary action for a main-view-only tool plugin', () => {
    render(
      <GhostPluginCard
        item={{
          ...toolPlugin,
          hasMainView: true,
          mainViewTitle: 'Workspace',
        }}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );

    expect(screen.getByText('settings.ghosts.page.agentInvoked')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'settings.ghosts.page.openAria' })).toBeNull();
  });

  it('routes the manage icon to detail without firing the primary action', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={commandPlugin} onPrimary={onPrimary} onManage={onManage} />);

    fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.page.manageAria' }));
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it('shows the update pill and keeps it from triggering the card action', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    const onUpdate = vi.fn();
    render(
      <GhostPluginCard
        item={commandPlugin}
        updateVersion="1.1.0"
        onPrimary={onPrimary}
        onManage={onManage}
        onUpdate={onUpdate}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.page.updateAria' }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
    expect(onManage).not.toHaveBeenCalled();
    // 有更新时不显示「已是最新」。
    expect(screen.queryByText(/upToDate/)).toBeNull();
  });

  it('keeps the expired OAuth status and unread dot on the same row with a reconnect entry', () => {
    const onManage = vi.fn();
    const onPrimary = vi.fn();
    __ingestGhostBadgeForTest(commandPlugin.id, { unread: true, at: 1 });
    const { container } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, oauthAuthorizationExpired: true }}
        onPrimary={onPrimary}
        onManage={onManage}
      />,
    );

    expect(screen.getByText('settings.ghosts.page.oauthAuthorizationExpired')).toBeTruthy();
    expect(unreadDot(container)).toBeTruthy();
    expect(screen.queryByText(/upToDate/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'newChat.pluginSetup.account.reconnect' }));
    expect(onManage).toHaveBeenCalledOnce();
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it.each([
    { approvalState: 'invalid', enabled: false },
    { approvalState: 'legacy-unapproved', enabled: true },
  ] as const)('offers installation recovery for $approvalState', (approval) => {
    const onManage = vi.fn();
    const onReapprove = vi.fn();
    render(
      <GhostPluginCard
        item={{ ...commandPlugin, ...approval }}
        onManage={onManage}
        onPrimary={vi.fn()}
        onReapprove={onReapprove}
        updateVersion="1.1.0"
        onUpdate={vi.fn()}
      />,
    );

    expect(screen.getByText('settings.ghosts.reapproval.badge')).toBeTruthy();
    expect(screen.queryByText(/disabledTag|manageAction|chatAction|confirmUpdate/)).toBeNull();
    const action = screen.getByRole('button', { name: 'settings.ghosts.reapproval.actionAria:Filo Google' });
    expect(action.textContent).toBe('settings.ghosts.reapproval.action');
    fireEvent.click(action);
    expect(onReapprove).toHaveBeenCalledOnce();
    expect(onManage).not.toHaveBeenCalled();
  });

  it('shows the installation recovery status for a built-in plugin without a reinstall action', () => {
    render(
      <GhostPluginCard
        item={{ ...commandPlugin, builtin: true, approvalState: 'invalid', enabled: false }}
        onManage={vi.fn()}
        onPrimary={vi.fn()}
        onReapprove={vi.fn()}
      />,
    );

    expect(screen.getByText('settings.ghosts.reapproval.badge')).toBeTruthy();
    expect(screen.queryByText(/reapproval\.action|disabledTag/)).toBeNull();
  });

  it('shows both installation recovery and expired authorization in row metadata while keeping reinstall', () => {
    const onReapprove = vi.fn();
    render(
      <GhostPluginCard
        item={{ ...commandPlugin, approvalState: 'invalid', enabled: false, oauthAuthorizationExpired: true }}
        onManage={vi.fn()}
        onPrimary={vi.fn()}
        onReapprove={onReapprove}
      />,
    );

    const row = screen.getByRole('button', { name: 'Filo Google' });
    const metadata = document.getElementById(row.getAttribute('aria-describedby')!);
    expect(metadata?.textContent).toMatch(
      /settings\.ghosts\.reapproval\.badge\s*·\s*settings\.ghosts\.page\.oauthAuthorizationExpired/,
    );
    const reinstall = screen.getByRole('button', { name: 'settings.ghosts.reapproval.actionAria:Filo Google' });
    expect(reinstall.textContent).toBe('settings.ghosts.reapproval.action');
    fireEvent.click(reinstall);
    expect(onReapprove).toHaveBeenCalledOnce();
  });

  it('blocks the update pill while a market operation is running', () => {
    render(
      <GhostPluginCard
        item={commandPlugin}
        updateVersion="1.1.0"
        updateBusy
        onPrimary={vi.fn()}
        onManage={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );

    expect(
      (
        screen.getByRole('button', {
          name: 'settings.ghosts.page.updateAria',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('keeps the update label accessible while the shared button shows loading feedback', () => {
    render(
      <GhostPluginCard
        item={commandPlugin}
        updateVersion="1.1.0"
        updateBusy
        updatePending
        onPrimary={vi.fn()}
        onManage={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );

    const update = screen.getByRole('button', {
      name: 'settings.ghosts.page.updateAria',
    });
    expect(update.getAttribute('aria-busy')).toBe('true');
    expect(update.querySelector('.animate-spinner')).toBeTruthy();
    expect(update.querySelector('.opacity-0')?.textContent).toBe('settings.ghosts.installConsent.confirmUpdate');
    expect(update.getAttribute('title')).toBe(update.getAttribute('aria-label'));
    expect((update as HTMLButtonElement).disabled).toBe(true);
  });

  // 更新进行中：圆环原位替换「更新到」按钮（按钮隐形占位，右列宽度不变）；失败后按钮变「重试」，
  // 圆环停在原处写失败原因。依据 verified-downloads.md「下载进度与界面」插件更新进度。
  it('swaps the update pill for the progress ring while updating and offers a retry after failure', () => {
    __resetPluginInstallProgressForTest();
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      pluginMarket: { onInstallProgress: () => () => undefined },
    };
    const onUpdate = vi.fn();
    render(
      <GhostPluginCard
        item={commandPlugin}
        marketItem={marketPlugin}
        updateVersion="1.1.0"
        onPrimary={vi.fn()}
        onManage={vi.fn()}
        onUpdate={onUpdate}
      />,
    );

    act(() => beginPluginInstallProgress(marketPlugin.pluginId));
    expect(screen.getByRole('progressbar').textContent).toBe('downloadProgress.phase.preparing');
    expect(screen.queryByRole('button', { name: 'settings.ghosts.page.updateAria' })).toBeNull();

    act(() => failPluginInstallProgress(marketPlugin.pluginId, 'Download timed out'));
    // The card keeps the short word; the reason stays on hover and for screen readers.
    const ring = screen.getByRole('progressbar');
    expect(ring.textContent).toBe('settings.ghosts.updateAll.statusFailed');
    expect(ring.querySelector('[title]')?.getAttribute('title')).toBe('Download timed out');
    expect(ring.getAttribute('aria-valuetext')).toContain('Download timed out');
    // Retry is a square icon button (tooltip "Retry") so the failed state is no wider than the pill.
    const retry = screen.getByRole('button', { name: 'settings.ghosts.page.updateAria' });
    expect(retry.textContent).toBe('');
    fireEvent.click(retry);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    act(() => __resetPluginInstallProgressForTest());
  });

  it('sends a tool-only plugin to manage and renders no primary button', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={toolPlugin} onPrimary={onPrimary} onManage={onManage} />);

    expect(screen.getByText('settings.ghosts.page.agentInvoked')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pure Tool' }));
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it('opens details from the non-interactive agent-invoked hint', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={toolPlugin} onPrimary={onPrimary} onManage={onManage} />);

    fireEvent.click(screen.getByText('settings.ghosts.page.agentInvoked'));
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it('opens details from empty space in the right action rail', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(<GhostPluginCard item={commandPlugin} onPrimary={onPrimary} onManage={onManage} />);

    const manage = screen.getByRole('button', { name: 'settings.ghosts.page.manageAria' });
    fireEvent.click(manage.parentElement as HTMLElement);
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it('shows the disabled status and keeps row activation opening management', () => {
    const onPrimary = vi.fn();
    const onManage = vi.fn();
    render(
      <GhostPluginCard
        item={{ ...commandPlugin, enabled: false }}
        effectiveEnabled={false}
        onPrimary={onPrimary}
        onManage={onManage}
      />,
    );

    // 启用开关收进详情页(设计定稿):卡片上不再有 switch。
    expect(screen.queryByRole('switch')).toBeNull();
    const row = screen.getByRole('button', { name: 'Filo Google' });
    expect(row.classList.contains('opacity-60')).toBe(false);
    expect(screen.getByText('Filo Google').classList.contains('text-[var(--text-secondary)]')).toBe(true);
    fireEvent.click(row);
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
    expect(screen.getByText('settings.ghosts.disabledTag')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'settings.ghosts.page.manageAria' })).toBeTruthy();
  });

  it('routes projected icon failures to market recovery', () => {
    const onIconLoadError = vi.fn();
    const projected = {
      ...commandPlugin,
      iconDataUrl: 'https://plugins.example.invalid/icon.png?signature=current',
    };
    const { container } = render(
      <GhostPluginCard
        item={projected}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
        onIconLoadError={onIconLoadError}
      />,
    );

    fireEvent.error(container.querySelector('img') as HTMLImageElement);
    expect(onIconLoadError).toHaveBeenCalledTimes(1);
  });

  it('renders a functional media symbol when the plugin package has no icon', () => {
    const { container } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'lizi-mivo', name: 'Lizi Mivo' }}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );

    expect(container.querySelector('.lucide-image')).toBeTruthy();
    expect(screen.queryByText('M')).toBeNull();
  });

  it('renders the Mermaid fallback symbol on the theme elevated surface', () => {
    const { container } = render(
      <GhostPluginCard
        item={{ ...commandPlugin, id: 'cindy-mermaid', name: 'Cindy Mermaid' }}
        onPrimary={vi.fn()}
        onManage={vi.fn()}
      />,
    );

    const fallbackIcon = container.querySelector('.lucide-workflow');
    expect(fallbackIcon).toBeTruthy();
    expect(fallbackIcon?.parentElement?.className).toContain('var(--surface-elevated)');
  });

  // ── 未读角标(badge 槽)────────────────────────────────────────────
  it('无未读时不画点,描述位仍是静态描述', () => {
    const { container } = render(
      <GhostPluginCard item={commandPlugin} onPrimary={vi.fn()} onManage={vi.fn()} />,
    );
    expect(unreadDot(container)).toBeNull();
    expect(screen.getByText('Google services')).toBeTruthy();
  });

  it('有未读时:绿点 + 摘要顶替静态描述', () => {
    __ingestGhostBadgeForTest('filo-google', { unread: true, summary: '2 封新邮件', at: 1 });
    const { container } = render(
      <GhostPluginCard item={commandPlugin} onPrimary={vi.fn()} onManage={vi.fn()} />,
    );
    // 静态绿点(2026-11-11 D-06:不再呼吸),绿色走 done token。
    const dot = unreadDot(container);
    expect(dot).toBeTruthy();
    expect(dot?.className).toContain('var(--card-status-done)');
    // 摘要顶替静态描述:静态描述用户早读过了,"新内容是什么"才是这一刻的信息。
    expect(screen.getByText('2 封新邮件')).toBeTruthy();
    expect(screen.queryByText('Google services')).toBeNull();
  });

  it('keeps a remote card with the same id independent of local unread content', () => {
    __ingestGhostBadgeForTest('filo-google', { unread: true, summary: 'local private summary', at: 1 });
    const { container } = render(
      <GhostPluginCard item={commandPlugin} showLocalUnread={false} onPrimary={vi.fn()} onManage={vi.fn()} />,
    );
    expect(unreadDot(container)).toBeNull();
    expect(screen.queryByText('local private summary')).toBeNull();
    expect(screen.getByText('Google services')).toBeTruthy();
  });

  it('有未读但插件没给摘要:只点亮,静态描述保留(不留空白)', () => {
    __ingestGhostBadgeForTest('filo-google', { unread: true, at: 1 });
    const { container } = render(
      <GhostPluginCard item={commandPlugin} onPrimary={vi.fn()} onManage={vi.fn()} />,
    );
    expect(unreadDot(container)).toBeTruthy();
    expect(screen.getByText('Google services')).toBeTruthy();
  });

  it('未读只认本插件的 id:别的插件亮着不影响本卡', () => {
    __ingestGhostBadgeForTest('signoff-board', { unread: true, summary: '别人的', at: 1 });
    const { container } = render(
      <GhostPluginCard item={commandPlugin} onPrimary={vi.fn()} onManage={vi.fn()} />,
    );
    expect(unreadDot(container)).toBeNull();
    expect(screen.getByText('Google services')).toBeTruthy();
  });
});

describe('MarketPluginCard', () => {
  it.each([
    ['public', 'official', 'settings.ghosts.market.publisherKind.official'],
    ['public', 'personal', 'settings.ghosts.market.publisherKind.community'],
    ['organization', undefined, 'settings.ghosts.page.origin.organization'],
    ['custom', undefined, 'settings.ghosts.page.origin.custom'],
    ['local', undefined, 'settings.ghosts.page.origin.local'],
  ] as const)('keeps the %s/%s source badge without a hover tooltip', (origin, kind, label) => {
    vi.useFakeTimers();
    try {
      render(<PluginPublisherBadge origin={origin} kind={kind} />);
      const badge = screen.getByText(label);
      expect(badge.closest('[title]')).toBeNull();
      fireEvent.pointerMove(badge, { pointerType: 'mouse' });
      act(() => vi.advanceTimersByTime(600));
      expect(screen.queryByRole('tooltip')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Unit: tooltips receive pointer events above the compact card's sibling hit
  // target. A click must still open detail exactly once, without installing.
  it.each([false, true])('opens detail from downloads with compact=%s and keeps installation separate', compact => {
    const onSelect = vi.fn();
    const onInstall = vi.fn();
    render(<MarketPluginCard compact={compact}
      item={{ ...marketPlugin, downloadStatistics: { requestCount: '12480' } }}
      busy={false} onSelect={onSelect} onInstall={onInstall} onIconLoadError={vi.fn()} />);
    fireEvent.click(screen.getByRole('group'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onInstall).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.page.installAria' }));
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('keeps busy recommendation downloads from opening detail', () => {
    const onSelect = vi.fn();
    render(<MarketPluginCard compact item={{ ...marketPlugin, downloadStatistics: { requestCount: '12480' } }}
      busy onSelect={onSelect} onInstall={vi.fn()} onIconLoadError={vi.fn()} />);
    fireEvent.click(screen.getByRole('group'));
    expect(onSelect).not.toHaveBeenCalled();
  });

  // 用户确认：推荐也展示可信身份和已有下载统计；公开社区保持匿名。
  // unit：现有真实卡片入口缺少 compact 分支的身份、统计和匿名保护覆盖。
  it('shows identity and exact download counts on recommendations without publishing community names', () => {
    const { rerender } = render(<MarketPluginCard compact
      item={{ ...marketPlugin, downloadStatistics: { requestCount: '9007199254740993' } }}
      busy={false} onSelect={vi.fn()} onIconLoadError={vi.fn()} />);
    expect(screen.getByText('settings.ghosts.market.publisherKind.official')).toBeTruthy();
    expect(screen.getByRole('group', { name: '9,007,199,254,740,993 settings.ghosts.usage.downloadsValue' }).textContent).toBe('9007199254.7M');
    rerender(<MarketPluginCard compact item={{ ...marketPlugin, publisherKind: 'personal', author: 'Private contributor' }}
      busy={false} onSelect={vi.fn()} onIconLoadError={vi.fn()} />);
    expect(screen.getByText('settings.ghosts.market.publisherKind.community')).toBeTruthy();
    expect(screen.queryByText(/Private contributor/)).toBeNull();
    expect(screen.queryByRole('group', { name: /settings.ghosts.usage.downloadsValue/ })).toBeNull();
  });

  it.each([
    [{ sourceType: 'server', scope: 'organization' }, 'settings.ghosts.page.origin.organization'],
    [{ sourceType: 'git-market' }, 'settings.ghosts.page.origin.custom'],
    [{ sourceType: 'local-market' }, 'settings.ghosts.page.origin.custom'],
  ] as const)('prioritizes actual source over an official publisher field: %j', (source, label) => {
    render(<MarketPluginCard item={{ ...marketPlugin, ...source }} busy={false}
      onSelect={vi.fn()} onIconLoadError={vi.fn()} />);
    expect(screen.getAllByText(label).length).toBeGreaterThan(1);
    expect(screen.queryByText('settings.ghosts.market.publisherKind.official')).toBeNull();
  });

  /*
   * 测试价值
   * - 生产入口与可观察结果:Meka 插件页的市场卡把 MCPRouter 的 private/shared 发布显示成
   *   「本地」——用户实测的错标(迁移总账 §6.75)。同一 personal scope 在 `plugins` 面仍必须
   *   是「本地」,只有 `meka` 面换成中性分类;compact 与非 compact 两条渲染分支都要传对 surface。
   * - Bug／规则依据:MCPRouter 可见性只有 private/public/shared,协议把它投影成 personal,
   *   它不是「从本机安装」。Cindy 渠道的封闭分类(`personal → local`)不得随之改变。
   * - 现有覆盖缺口:此前没有任何用例区分两条渠道对同一 scope 的展示。
   * - 最小失败输入:`{ ...marketPlugin, scope: 'personal' }` × `surface` × `compact`。
   * - tier:unit(jsdom 组件渲染;i18n mock 直接回显 key)。
   */
  it.each([
    ['plugins', false, 'settings.ghosts.page.origin.local'],
    ['plugins', true, 'settings.ghosts.page.origin.local'],
    ['meka', false, 'settings.ghosts.page.origin.personal-meka'],
    ['meka', true, 'settings.ghosts.page.origin.personal-meka'],
  ] as const)(
    'labels a personal scope on the %s surface (compact=%s) as %s',
    (surface, compact, label) => {
      const { container } = render(
        <MarketPluginCard
          surface={surface}
          compact={compact}
          item={{ ...marketPlugin, scope: 'personal', publisherKind: undefined }}
          busy={false}
          onSelect={vi.fn()}
          onIconLoadError={vi.fn()}
        />,
      );

      // 徽标与元信息行同源:两处都是这条分类。
      expect(screen.getAllByText(label).length).toBeGreaterThan(1);
      expect(container.textContent).not.toContain(
        surface === 'meka'
          ? 'settings.ghosts.page.origin.local'
          : 'settings.ghosts.page.origin.personal-meka',
      );
    },
  );

  it('does not guess a public identity from author text when provenance is missing', () => {
    render(<MarketPluginCard item={{ ...marketPlugin, publisherKind: undefined }} busy={false}
      onSelect={vi.fn()} onIconLoadError={vi.fn()} />);
    expect(screen.queryByText('settings.ghosts.market.publisherKind.official')).toBeNull();
    expect(screen.queryByText('settings.ghosts.market.publisherKind.community')).toBeNull();
    expect(screen.queryByText('Cindy')).toBeNull();
  });

  it('uses an icon-only details action in the card-level right action rail', () => {
    render(
      <MarketPluginCard
        item={marketPlugin}
        busy={false}
        onSelect={vi.fn()}
        onInstall={vi.fn()}
        onIconLoadError={vi.fn()}
      />,
    );

    const details = screen.getByRole('button', {
      name: 'settings.ghosts.market.detailsAria:Google Calendar',
    });
    expect(details.textContent).toBe('');
    expect(details.closest('article')).toBe(screen.getByRole('button', { name: 'Google Calendar' }).closest('article'));
    expect(screen.queryByText('settings.ghosts.market.details')).toBeNull();
    expect(screen.getByRole('button', { name: 'Google Calendar' }).tagName).toBe('BUTTON');
    expect(
      screen
        .getByRole('button', { name: 'Google Calendar' })
        .closest('article')
        ?.hasAttribute('role'),
    ).toBe(false);
  });

  it('exposes both details and install actions for a not-installed plugin', () => {
    const onSelect = vi.fn();
    const onInstall = vi.fn();
    render(
      <MarketPluginCard
        item={marketPlugin}
        busy={false}
        onSelect={onSelect}
        onInstall={onInstall}
        onIconLoadError={vi.fn()}
      />,
    );

    const details = screen.getByRole('button', {
      name: 'settings.ghosts.market.detailsAria:Google Calendar',
    });
    const install = screen.getByRole('button', { name: 'settings.ghosts.page.installAria' });
    expect(details.closest('article')).toBe(install.closest('article'));

    fireEvent.click(details);
    expect(onSelect).toHaveBeenCalledTimes(1);

    fireEvent.click(install);
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it.each(['installed', 'update-available'] as const)('shows a plain installed status for %s market rows', installState => {
    const onSelect = vi.fn();
    render(<MarketPluginCard item={{ ...marketPlugin, installState }} busy={false}
      onSelect={onSelect} onInstall={vi.fn()} onIconLoadError={vi.fn()} />);

    const row = screen.getByRole('button', { name: 'Google Calendar' });
    const status = screen.getByText('settings.ghosts.page.installedSection');
    expect(status.tagName).toBe('SPAN');
    expect(row.getAttribute('aria-describedby')?.split(' ')).toContain(status.id);
    expect(screen.getAllByRole('button')).toEqual([row]);
    fireEvent.click(status);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('gives each icon-only market action a plugin-specific accessible name', () => {
    render(
      <>
        <MarketPluginCard
          item={marketPlugin}
          busy={false}
          onSelect={vi.fn()}
          onIconLoadError={vi.fn()}
        />
        <MarketPluginCard
          item={{
            ...marketPlugin,
            pluginId: 'release-github',
            ghostId: 'github',
            name: 'GitHub',
            installState: 'conflict',
          }}
          busy={false}
          onSelect={vi.fn()}
          onIconLoadError={vi.fn()}
        />
      </>,
    );

    expect(
      screen.getByRole('button', {
        name: 'settings.ghosts.market.detailsAria:Google Calendar',
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'settings.ghosts.market.detailsAria:GitHub',
      }),
    ).toBeTruthy();
  });

  it.each([false, true])('shows one public source, author and downloads on each market card (compact=%s)', (compact) => {
    const { container } = render(
      <MarketPluginCard
        compact={compact}
        item={{ ...marketPlugin, downloadStatistics: { requestCount: '12480' } }}
        busy={false}
        onSelect={vi.fn()}
        onIconLoadError={vi.fn()}
      />,
    );
    expect(screen.getByText('settings.ghosts.market.publisherKind.official')).toBeTruthy();
    expect(screen.queryByText('settings.ghosts.page.origin.public')).toBeNull();
    expect(screen.getByText('Cindy')).toBeTruthy();
    expect(screen.getByRole('group', { name: /settings.ghosts.usage.downloadsValue/ }).textContent).toContain('12.4k');
    expect(screen.queryByText('v1.3.11')).toBeNull();
    expect(screen.queryByText('google-calendar')).toBeNull();
    expect(container.querySelector('button button')).toBeNull();
  });

  // Unit: a sorted row uses the supplied display value even when legacy statistics exist.
  it('uses server metric labels for sorted rows and hides missing or invalid values', async () => {
    const item = { ...marketPlugin, downloadStatistics: { requestCount: '12480' }, sortValue: 286849 };
    const props = { busy: false, onSelect: vi.fn(), onIconLoadError: vi.fn() };
    const metric = { kind: 'count', label: '近期热度' } as const;
    const view = render(<MarketPluginCard {...props} item={item} metric={metric} />);
    const count = screen.getByRole('group', { name: '近期热度 286,849' });
    expect(count.textContent).toBe('286.8k');
    expect(screen.getByRole('button', { name: item.name }).getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.pointerMove(count, { pointerType: 'mouse' });
    expect((await screen.findByRole('tooltip')).textContent).toBe('近期热度 286,849');

    view.rerender(<MarketPluginCard {...props} item={item} metric={null} />);
    expect(screen.queryByText('286.8k')).toBeNull();
    expect(screen.queryByText('12.4k')).toBeNull();

    view.rerender(<MarketPluginCard {...props} item={{ ...item, sortValue: -1 }} metric={metric} />);
    expect(screen.queryByRole('group', { name: /近期热度/ })).toBeNull();
    expect(screen.queryByText('12.4k')).toBeNull();

    view.rerender(<MarketPluginCard {...props} item={item} />);
    expect(screen.getByText('12.4k')).toBeTruthy();
  });

  it('keeps shared downloads in installed cards alongside exceptional authorization status', () => {
    const { container } = render(<GhostPluginCard
      item={{ ...commandPlugin, oauthAuthorizationExpired: true }}
      author="Cindy"
      sourceLabel="Public"
      marketItem={{ ...marketPlugin, downloadStatistics: { requestCount: '0' } }}
      onPrimary={vi.fn()} onManage={vi.fn()}
    />);
    for (const selector of ['.plugin-installed-wide-metrics', '.plugin-installed-narrow-metrics']) {
      const metrics = container.querySelector<HTMLElement>(selector)!;
      expect(within(metrics).getByRole('group', { name: '0 settings.ghosts.usage.downloadsValue' }).textContent).toBe('0');
    }
    expect(screen.getByText('settings.ghosts.page.oauthAuthorizationExpired')).toBeTruthy();
    expect(screen.queryByText('v1.0.0')).toBeNull();
  });

  it('offers explicit replacement while still blocking actions during busy operations', () => {
    const onInstall = vi.fn();
    const { rerender } = render(
      <MarketPluginCard
        item={{ ...marketPlugin, installState: 'conflict' }}
        busy={false}
        onSelect={vi.fn()}
        onInstall={onInstall}
        onIconLoadError={vi.fn()}
      />,
    );

    const cardBody = screen.getByRole('button', { name: 'Google Calendar' });
    expect((cardBody as HTMLButtonElement).disabled).toBe(false);
    expect(cardBody.className).toContain('cursor-pointer');
    expect(cardBody.className).not.toContain('cursor-wait');
    const replacementDescription = screen.getByText('settings.ghosts.market.replaceDescription');
    expect(replacementDescription.id).toBeTruthy();
    expect(cardBody.getAttribute('aria-describedby')?.split(' ')).toContain(replacementDescription.id);
    const replaceAction = screen.getByRole('button', {
      name: 'settings.ghosts.market.replaceAria:Google Calendar',
    });
    expect((replaceAction as HTMLButtonElement).disabled).toBe(false);
    expect(replaceAction.getAttribute('aria-describedby')).toBe(replacementDescription.id);
    expect(replaceAction.textContent).toBe('settings.ghosts.market.replace');
    fireEvent.click(replaceAction);
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'settings.ghosts.page.installAria' })).toBeNull();
    expect(screen.queryByText(marketPlugin.description ?? '')).toBeNull();

    rerender(
      <MarketPluginCard
        item={marketPlugin}
        busy
        onSelect={vi.fn()}
        onInstall={vi.fn()}
        onIconLoadError={vi.fn()}
      />,
    );

    const busyCardBody = screen.getByRole('button', { name: 'Google Calendar' });
    expect((busyCardBody as HTMLButtonElement).disabled).toBe(true);
    expect(busyCardBody.className).toContain('cursor-wait');
    expect(busyCardBody.className).not.toContain('cursor-not-allowed');
  });

  it('replaces the install label with a spinner while this card is pending', () => {
    render(
      <MarketPluginCard
        item={marketPlugin}
        busy
        pending
        onSelect={vi.fn()}
        onInstall={vi.fn()}
        onIconLoadError={vi.fn()}
      />,
    );

    const install = screen.getByRole('button', {
      name: 'settings.ghosts.page.installAria',
    });
    expect(install.getAttribute('aria-busy')).toBe('true');
    expect(install.querySelector('.animate-spinner')).toBeTruthy();
    expect(install.querySelector('.opacity-0')?.textContent).toBe('settings.ghosts.market.install');
    expect((install as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('installed Plugin disclosure', () => {
  it('shows at most eight installed plugins until the user expands the section', () => {
    const items = Array.from({ length: MAX_VISIBLE_INSTALLED_PLUGINS + 3 }, (_, index) => index);

    expect(visibleInstalledPluginItems(items)).toEqual(
      items.slice(0, MAX_VISIBLE_INSTALLED_PLUGINS),
    );
  });

  it('links the disclosure to its overflow and previews at most three hidden avatars', () => {
    const onToggle = vi.fn();
    const previewItems = Array.from(
      { length: MAX_COLLAPSED_INSTALLED_PLUGIN_PREVIEWS + 2 },
      (_, index) => ({
        ...commandPlugin,
        id: `preview-${index}`,
        name: `Preview ${index}`,
        origin: 'public' as const,
        marketUpdate: null,
      }),
    );
    const { container, rerender } = render(
      <InstalledPluginDisclosure
        expanded={false}
        controlsId="installed-overflow"
        totalCount={11}
        previewItems={previewItems}
        onToggle={onToggle}
      />,
    );

    const collapsedButton = screen.getByRole('button', {
      name: 'settings.ghosts.page.installedExpand',
    });
    expect(collapsedButton.getAttribute('aria-expanded')).toBe('false');
    expect(collapsedButton.getAttribute('aria-controls')).toBe('installed-overflow');
    expect(container.querySelectorAll('.plugin-installed-preview-card')).toHaveLength(
      MAX_COLLAPSED_INSTALLED_PLUGIN_PREVIEWS,
    );
    fireEvent.click(collapsedButton);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <InstalledPluginDisclosure
        expanded
        controlsId="installed-overflow"
        totalCount={11}
        previewItems={previewItems}
        onToggle={onToggle}
      />,
    );
    expect(
      screen
        .getByRole('button', { name: 'settings.ghosts.page.installedCollapse' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(container.querySelector('.plugin-installed-preview-stack')).toBeNull();
  });

  it('keeps collapsed overflow hidden and inert until expanded', () => {
    const { rerender, container } = render(
      <InstalledPluginOverflow id="installed-overflow" expanded={false}>
        <button type="button">Hidden plugin</button>
      </InstalledPluginOverflow>,
    );

    const collapsedOverflow = container.querySelector('#installed-overflow');
    expect(collapsedOverflow?.getAttribute('aria-hidden')).toBe('true');
    expect(collapsedOverflow?.hasAttribute('inert')).toBe(true);
    expect(collapsedOverflow?.getAttribute('data-expanded')).toBe('false');

    rerender(
      <InstalledPluginOverflow id="installed-overflow" expanded>
        <button type="button">Hidden plugin</button>
      </InstalledPluginOverflow>,
    );
    const expandedOverflow = container.querySelector('#installed-overflow');
    expect(expandedOverflow?.getAttribute('aria-hidden')).toBe('false');
    expect(expandedOverflow?.hasAttribute('inert')).toBe(false);
    expect(expandedOverflow?.getAttribute('data-expanded')).toBe('true');
  });
});

describe('LegacyGhostRecoveryNotice', () => {
  it('shows a retry action for deferred recovery', () => {
    const onRetry = vi.fn();
    render(
      <LegacyGhostRecoveryNotice
        status={{ state: 'deferred', legacyPluginCount: 2, canRetry: true }}
        retrying={false}
        onRetry={onRetry}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.legacyRecovery.retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByText('settings.ghosts.legacyRecovery.partial')).toBeTruthy();
  });

  it('renders nothing for the none state', () => {
    const { container } = render(
      <LegacyGhostRecoveryNotice
        status={{ state: 'none', legacyPluginCount: 0, canRetry: false }}
        retrying={false}
        onRetry={vi.fn()}
      />,
    );

    expect(container.firstChild).toBeNull();
  });

  it('does not offer retry for data claimed by another owner', () => {
    render(
      <LegacyGhostRecoveryNotice
        status={{ state: 'claimed-by-other-owner', legacyPluginCount: 1, canRetry: false }}
        retrying={false}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('settings.ghosts.legacyRecovery.claimedByOtherOwner')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('does not offer retry when every legacy plugin has a destination conflict', () => {
    render(
      <LegacyGhostRecoveryNotice
        status={{ state: 'partial', legacyPluginCount: 2, canRetry: false }}
        retrying={false}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('settings.ghosts.legacyRecovery.partialBlocked')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
