import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Eye, EyeOff, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { MekaRouterSettingsView } from '../../../shared/meka-router';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';
import { mekaAssistantSettings } from './MekaAssistantSettingsSection.settings-search';
import { useSettingDefinition } from './useSettingDefinition';

type AuthMode = 'login' | 'register';

const BUTTON_CLASS = cn(
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-14 font-medium',
  'border border-[var(--settings-btn-secondary-border)] bg-[var(--settings-btn-secondary-bg)]',
  'text-[var(--settings-btn-secondary-text)] transition-colors',
  'hover:bg-[var(--settings-btn-secondary-hover)] disabled:cursor-not-allowed disabled:opacity-50',
);

const INPUT_CLASS = cn(
  'h-9 w-full rounded-md border px-3 text-14 outline-none',
  'border-[var(--settings-input-border)] bg-[var(--settings-input-bg)]',
  'text-[var(--settings-input-text)] focus:border-[var(--settings-input-border-focus)]',
);

interface MekaRouterConnectDialogProps {
  open: boolean;
  settings: MekaRouterSettingsView | null;
  onOpenChange: (open: boolean) => void;
  onConnected: () => void | Promise<void>;
}

export function MekaRouterConnectDialog({
  open,
  onOpenChange,
  onConnected,
}: MekaRouterConnectDialogProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  if (!open) return null;
  return (
    <OpenMekaRouterConnectDialog
      key={JSON.stringify([owner.dataOwnerId, owner.generation])}
      owner={owner}
      onOpenChange={onOpenChange}
      onConnected={onConnected}
    />
  );
}

function OpenMekaRouterConnectDialog({
  owner,
  onOpenChange,
  onConnected,
}: Pick<MekaRouterConnectDialogProps, 'onOpenChange' | 'onConnected'> & {
  owner: DataOwnerGeneration;
}) {
  const { t } = useTranslation();
  const routerSetting = useSettingDefinition(mekaAssistantSettings.router);
  const [settings, setSettings] = useState<MekaRouterSettingsView | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [routerUrl, setRouterUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mode, setMode] = useState<AuthMode>('login');
  const [submitting, setSubmitting] = useState(false);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void window.electronAPI.mekaSettings.router.get().then(
      (current) => {
        if (!active || !mounted.current || !isDataOwnerGenerationCurrent(owner)) return;
        setRouterUrl(current.routerUrl ?? current.defaultRouterUrl);
        setUsername(current.routerUsername ?? '');
        setSettings(current);
      },
      () => {
        if (active && mounted.current && isDataOwnerGenerationCurrent(owner)) setSettings('error');
      },
    );
    return () => { active = false; };
  }, [attempt, owner]);

  const readySettings = settings && settings !== 'error' ? settings : null;
  const unavailable: string | undefined = readySettings?.connectionUnavailable;
  const canEnterCredentials = !!readySettings && (!unavailable || unavailable === 'legacy-reconnect-required');

  const retry = () => {
    setSettings(null);
    setAttempt((current) => current + 1);
  };

  const submit = async () => {
    if (
      !canEnterCredentials ||
      !isDataOwnerGenerationCurrent(owner) ||
      submitting ||
      !routerUrl.trim() ||
      !username.trim() ||
      !password ||
      (mode === 'register' && (!confirmPassword || password !== confirmPassword))
    ) {
      if (mode === 'register' && confirmPassword && password !== confirmPassword) {
        toast.error(t('settings.meka.router.passwordMismatch'));
      }
      return;
    }
    setSubmitting(true);
    try {
      await window.electronAPI.mekaSettings.router[mode === 'register' ? 'register' : 'connect']({
        routerUrl,
        username,
        password,
      });
      if (!mounted.current || !isDataOwnerGenerationCurrent(owner)) return;
      await onConnected();
      if (!mounted.current || !isDataOwnerGenerationCurrent(owner)) return;
      setPassword('');
      setConfirmPassword('');
      onOpenChange(false);
      toast.success(
        t(
          mode === 'register'
            ? 'settings.meka.router.registered'
            : 'settings.meka.router.connected',
        ),
      );
    } catch (error) {
      if (mounted.current && isDataOwnerGenerationCurrent(owner)) {
        toast.error(extractIpcError(error)?.message ?? String(error));
      }
    } finally {
      if (mounted.current && isDataOwnerGenerationCurrent(owner)) setSubmitting(false);
    }
  };

  const switchMode = () => {
    setMode((current) => (current === 'login' ? 'register' : 'login'));
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
  };

  const canSubmit =
    canEnterCredentials &&
    !submitting &&
    !!routerUrl.trim() &&
    !!username.trim() &&
    !!password &&
    (mode === 'login' || (!!confirmPassword && password === confirmPassword));

  return (
    <Dialog.Root
      open
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className="modal-scrim fixed inset-0 z-[10010]"
          style={WINDOW_NO_DRAG_STYLE}
        />
        <Dialog.Content
          onPointerDownOutside={(event) => event.preventDefault()}
          className={cn(
            'modal-panel fixed left-1/2 top-1/2 z-[10011] flex w-[min(440px,calc(100vw-32px))]',
            '-translate-x-1/2 -translate-y-1/2 flex-col gap-4 p-5',
          )}
          style={WINDOW_NO_DRAG_STYLE}
          onKeyDown={(event) => {
            if (event.key === 'Tab') event.stopPropagation();
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-16 font-medium text-[var(--settings-section-title)]">
              {t(
                mode === 'register'
                  ? 'settings.meka.router.registerDialogTitle'
                  : 'settings.meka.router.dialogTitle',
              )}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                data-settings-search-action="Close the MCPRouter dialog without submitting"
                type="button"
                disabled={submitting}
                className="rounded-md p-1 text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-wait disabled:opacity-50"
                aria-label={t('settings.ghosts.detail.closeDialog')}
              >
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description
            role={!canEnterCredentials ? 'status' : undefined}
            className="text-13 leading-[1.538] text-[var(--text-secondary)]"
          >
            {unavailable
              ? t(`settings.meka.router.unavailable.${unavailable}`)
              : settings === 'error'
                ? t('settings.meka.router.loadFailed')
                : settings === null
                  ? t('ccAgent.common.loading')
                  : t(mode === 'register'
                    ? 'settings.meka.router.registerDescription'
                    : 'settings.meka.router.loginDescription')}
          </Dialog.Description>
          {canEnterCredentials ? <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="text-13 text-[var(--text-secondary)]">
                {t('settings.meka.router.url')}
              </span>
              <input
                {...routerSetting.controlProps}
                className={INPUT_CLASS}
                type="url"
                value={routerUrl}
                onChange={(event) => setRouterUrl(event.target.value)}
                placeholder={readySettings?.defaultRouterUrl}
                autoComplete="url"
                autoFocus
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-13 text-[var(--text-secondary)]">
                {t('settings.meka.router.username')}
              </span>
              <input
                {...routerSetting.controlProps}
                className={INPUT_CLASS}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-13 text-[var(--text-secondary)]">
                {t('settings.meka.router.password')}
              </span>
              <div className="relative">
                <input
                  {...routerSetting.controlProps}
                  className={cn(INPUT_CLASS, 'pr-10')}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                />
                <button
                  data-settings-search-action="Toggle whether the entered MCPRouter password is visible"
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={
                    showPassword
                      ? t('settings.meka.router.hidePassword')
                      : t('settings.meka.router.showPassword')
                  }
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            {mode === 'register' && (
              <label className="flex flex-col gap-1">
                <span className="text-13 text-[var(--text-secondary)]">
                  {t('settings.meka.router.confirmPassword')}
                </span>
                <input
                  {...routerSetting.controlProps}
                  className={INPUT_CLASS}
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  autoComplete="new-password"
                />
              </label>
            )}
            <div className="flex items-center justify-between gap-3">
              <button
                data-settings-search-action="Switch between MCPRouter sign-in and registration"
                type="button"
                className="h-9 px-1 text-14 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                disabled={submitting}
                onClick={switchMode}
              >
                {t(
                  mode === 'login'
                    ? 'settings.meka.router.register'
                    : 'settings.meka.router.backToLogin',
                )}
              </button>
              <div className="flex items-center gap-2">
                <button
                  data-settings-search-action="Cancel MCPRouter connection editing"
                  type="button"
                  className={BUTTON_CLASS}
                  disabled={submitting}
                  onClick={() => onOpenChange(false)}
                >
                  {t('logic.confirm.cancel')}
                </button>
                <button
                  {...routerSetting.controlProps}
                  type="submit"
                  className={BUTTON_CLASS}
                  disabled={!canSubmit}
                >
                  {t(
                    mode === 'register'
                      ? 'settings.meka.router.registerSubmit'
                      : 'settings.meka.router.connect',
                  )}
                </button>
              </div>
            </div>
          </form> : (
            <div className="flex items-center justify-end gap-2">
              <Dialog.Close asChild>
                <button type="button" className={BUTTON_CLASS}>
                  {t('logic.confirm.cancel')}
                </button>
              </Dialog.Close>
              <button type="button" className={BUTTON_CLASS} disabled={settings === null} onClick={retry}>
                {t('settings.meka.router.refresh')}
              </button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
