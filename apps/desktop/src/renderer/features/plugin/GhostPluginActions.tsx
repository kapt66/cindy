import { useTranslation } from 'react-i18next';
import { ChevronDown, FolderCode, Github, Plus, Sparkles, Store, Upload } from 'lucide-react';
import { AttentionDot } from '@/components/sidebar/AttentionDot';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useCompactPluginControl } from './lib/useCompactPluginControl';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * Add-plugin menu shared by local and remote catalogs.
 *
 * [MEKA] `meka` 只切换「新建」文案（Meka 渠道引导语），`onInstallDevelopment` 只多出
 * 「装入开发目录」一项；两者都缺省关闭，上游面（含远端目录）行为不变。这样 Meka 与上游
 * 共用同一个菜单实现，不再各维护一份。
 */
export function PluginCatalogPublishButton({
  onClick,
  unreadTone,
  disabled,
}: {
  onClick: () => void;
  unreadTone?: 'error' | 'done';
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const label = t('settings.ghosts.contribution.myPlugins');
  const [trigger, iconOnly] = useCompactPluginControl(420, '.plugin-management-layout-root');
  return (
    <Tip
      ref={trigger}
      text={label}
      controlledOpen={iconOnly ? undefined : false}
      resetHoverOnControlChange
    >
      <Button
        variant="secondary"
        tone="quiet"
        size="md"
        compact
        disabled={disabled}
        className={cn('plugin-publish-trigger whitespace-nowrap', iconOnly && 'w-8 px-0')}
        aria-label={unreadTone ? `${label} · ${t('settings.ghosts.contribution.unreadReview')}` : label}
        onClick={onClick}
      >
        <Upload size={15} strokeWidth={1.75} className="plugin-publish-icon" aria-hidden="true" />
        {!iconOnly && <span>{label}</span>}
        {unreadTone ? (
          <span className="inline-flex" aria-hidden="true">
            <AttentionDot tone={unreadTone} />
          </span>
        ) : null}
      </Button>
    </Tip>
  );
}

export function GhostPluginActions({
  onInstall,
  onInstallGithubRelease,
  onCreateWithCindy,
  onAddMarketplace,
  disabled = false,
  installTarget,
  meka = false,
  onInstallDevelopment,
}: {
  onInstall: () => void;
  onInstallGithubRelease?: () => void;
  onCreateWithCindy?: () => void;
  onAddMarketplace?: () => void;
  disabled?: boolean;
  installTarget?: string;
  /** [MEKA] Meka 渠道面：沿用 Meka 的「用 Cindy 创建」文案。 */
  meka?: boolean;
  /** [MEKA] 开发目录装入入口（只在本机 Meka 面提供）。 */
  onInstallDevelopment?: () => void;
}) {
  const { t } = useTranslation();
  const label = t('settings.ghosts.page.addPlugin');
  const [trigger, iconOnly] = useCompactPluginControl(720, '.plugin-management-layout-root');

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Tip
          ref={trigger}
          text={label}
          controlledOpen={iconOnly ? undefined : false}
          resetHoverOnControlChange
        >
          <Button
            variant="primary"
            size="md"
            compact
            type="button"
            disabled={disabled}
            aria-label={t('settings.ghosts.page.addPluginAria')}
            className={cn('group whitespace-nowrap', iconOnly && 'w-8 px-0')}
          >
            <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
            {!iconOnly && (
              <span className="inline-flex items-center gap-1">
                {label}
                <ChevronDown
                  size={13}
                  strokeWidth={1.75}
                  className="shrink-0 text-[var(--text-tertiary)] transition-transform duration-[var(--motion-fast)] group-data-[state=open]:rotate-180 motion-reduce:transition-none"
                  aria-hidden="true"
                />
              </span>
            )}
          </Button>
        </Tip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        className="w-max min-w-52 max-w-[calc(100vw-2rem)] p-1.5"
      >
        {installTarget ? (
          <DropdownMenuLabel>
            {t('settings.ghosts.remote.installDestination', { device: installTarget })}
          </DropdownMenuLabel>
        ) : null}
        {onCreateWithCindy ? (
          <>
            <DropdownMenuItem onSelect={onCreateWithCindy} className="gap-3 whitespace-nowrap">
              <Sparkles
                size={16}
                strokeWidth={1.7}
                className="text-[var(--text-secondary)]"
                aria-hidden="true"
              />
              {t(
                meka
                  ? 'settings.ghosts.meka.createWithCindy'
                  : 'settings.ghosts.page.createWithCindy',
              )}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem onSelect={onInstall} className="gap-3 whitespace-nowrap">
          <Upload
            size={16}
            strokeWidth={1.7}
            className="text-[var(--text-secondary)]"
            aria-hidden="true"
          />
          {t('settings.ghosts.install')}
        </DropdownMenuItem>
        {onInstallDevelopment ? (
          <DropdownMenuItem onSelect={onInstallDevelopment} className="gap-3 whitespace-nowrap">
            <FolderCode size={16} strokeWidth={1.7} aria-hidden="true" />
            {t('settings.ghosts.meka.dev.loadDirectory')}
          </DropdownMenuItem>
        ) : null}
        {onInstallGithubRelease && (
          <DropdownMenuItem onSelect={onInstallGithubRelease} className="gap-3 whitespace-nowrap">
            <Github size={16} strokeWidth={1.7} className="text-[var(--text-secondary)]" aria-hidden="true" />
            {t('settings.ghosts.page.githubInstall.label')}
          </DropdownMenuItem>
        )}
        {onAddMarketplace ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onAddMarketplace} className="gap-3 whitespace-nowrap">
              <Store
                size={16}
                strokeWidth={1.7}
                className="text-[var(--text-secondary)]"
                aria-hidden="true"
              />
              {t('settings.ghosts.market.sources.addMarketplace')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
