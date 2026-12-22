import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PluginTaskPrefs } from '@/cindy-brain/PluginTaskPrefs';
import { Select } from '@/components/ui/select';
import { SettingsCard, SettingsField, SettingsRow, SettingsSection } from '@/components/ui/settings-rows';
import { Switch } from '@/components/ui/switch';
import { isDataOwnerPushCurrent } from '@/contexts/dataOwnerGeneration';
import { extractIpcError } from '@/utils/ipcError';
import { redactSubmitErrorText } from '../../../shared/meka-submit-error';
import {
  DEFAULT_MEKA_AUTO_REVIEW_SETTINGS,
  MEKA_AUTO_REVIEW_CONCURRENCY,
  MEKA_AUTO_REVIEW_MODEL_PREFS_ID,
  type MekaAutomationReadinessStatus,
  type MekaAutoReviewSettings,
  type MekaAutoReviewSettingsDialogFocus,
} from '../../../shared/meka-automation-readiness';
import { mekaAssistantSettings } from './MekaAssistantSettingsSection.settings-search';
import { useSettingDefinition } from './useSettingDefinition';

const concurrencyOptions = MEKA_AUTO_REVIEW_CONCURRENCY.map(count => ({ value: String(count), label: String(count) }));

function settingsErrorDetail(error: unknown): string {
  return redactSubmitErrorText(extractIpcError(error)?.message || (error instanceof Error ? error.message : ''));
}

export function MekaAutoReviewSettingsForm({
  variant = 'settings',
  focus,
}: {
  variant?: 'settings' | 'dialog';
  focus?: MekaAutoReviewSettingsDialogFocus;
}) {
  const { t } = useTranslation();
  const enabledSetting = useSettingDefinition(mekaAssistantSettings.autoReviewEnabled);
  const modelSetting = useSettingDefinition(mekaAssistantSettings.autoReviewModel);
  const concurrencySetting = useSettingDefinition(mekaAssistantSettings.autoReviewConcurrency);
  const bridge = window.electronAPI?.hostClientMode ? undefined : window.electronAPI?.mekaSettings?.autoReview;
  const [status, setStatus] = useState<MekaAutomationReadinessStatus | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const updateVersion = useRef(0);
  const savingRef = useRef(false);
  const focusedRef = useRef(false);
  const cardContainerRef = useRef<HTMLDivElement>(null);
  const isDialog = variant === 'dialog';

  useEffect(() => {
    focusedRef.current = false;
  }, [focus, variant]);

  useEffect(() => {
    if (!bridge) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const version = updateVersion.current;
      if (!savingRef.current) {
        try {
          const result = await bridge.getStatus();
          if (!disposed && version === updateVersion.current) {
            setStatus(result);
            setReadError(null);
          }
        } catch (error) {
          if (!disposed && version === updateVersion.current) setReadError(settingsErrorDetail(error));
        }
      }
      if (!disposed) {
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), 3_000);
      }
    };
    const offPrefs = window.electronAPI?.ghosts?.onErrandPrefsChanged?.((payload, ownerStamp) => {
      if (payload?.ghostId === MEKA_AUTO_REVIEW_MODEL_PREFS_ID && isDataOwnerPushCurrent(ownerStamp)) {
        clearTimeout(timer);
        void refresh();
      }
    });
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
      offPrefs?.();
    };
  }, [bridge]);

  const settings = status?.settings ?? DEFAULT_MEKA_AUTO_REVIEW_SETTINGS;
  const disabled = saving || readError !== null || !status;

  useEffect(() => {
    if (!isDialog || !focus || disabled || focusedRef.current) return;
    const container = cardContainerRef.current?.querySelector<HTMLElement>(`[data-auto-review-focus="${focus}"]`);
    const target = container?.querySelector<HTMLElement>(
      'button:not(:disabled), [role="switch"]:not(:disabled), [role="combobox"]:not(:disabled), [tabindex]:not([tabindex="-1"]):not([aria-disabled="true"])',
    );
    if (target) {
      focusedRef.current = true;
      target.focus();
    }
  }, [disabled, focus, isDialog]);

  if (!bridge) return null;

  const save = async (patch: Partial<MekaAutoReviewSettings>) => {
    if (disabled || savingRef.current) return;
    updateVersion.current++;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      setStatus(await bridge.updateSettings(patch));
    } catch (error) {
      setSaveError(settingsErrorDetail(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  function statusText() {
    if (saveError !== null) return t('mekaAutoReview.saveFailed');
    if (readError !== null) return t('mekaAutoReview.readFailed');
    if (!status) return t('mekaAutoReview.loading');
    if (!settings.enabled) return t('mekaAutoReview.off');
    if (status.lastError) return t(`mekaAutoReview.errors.${status.lastError}`);
    if (!status.lastSyncOk) return t('mekaAutoReview.waiting');
    if (!status.availableEngines.includes(settings.preferredEngine)) return t('mekaAutoReview.modelUnavailable');
    return t('mekaAutoReview.ready');
  }

  const errorDetail = saveError ?? readError ?? (settings.enabled ? redactSubmitErrorText(status?.lastErrorDetail) : '');
  const statusNode = (
    <span role="status" className={isDialog ? 'text-12 text-[var(--text-secondary)]' : 'max-w-[60%] text-right text-12 text-[var(--text-secondary)]'}>
      {statusText()}
      {errorDetail && <span className="block whitespace-pre-line break-words">{errorDetail}</span>}
    </span>
  );

  const card = (
    <div ref={cardContainerRef}>
      <SettingsCard>
        <SettingsRow
          {...(isDialog ? { 'data-auto-review-focus': 'enable' } : { ...enabledSetting.anchorProps })}
          title={enabledSetting.title}
          trailing={isDialog
            ? <Switch data-settings-search-action="Toggle automatic review in quick setup dialog" aria-label={enabledSetting.title} checked={settings.enabled} disabled={disabled}
                onCheckedChange={enabled => void save({ enabled })} />
            : <Switch {...enabledSetting.controlProps} aria-label={enabledSetting.title} checked={settings.enabled} disabled={disabled}
                onCheckedChange={enabled => void save({ enabled })} />}
        />
        <SettingsField {...(isDialog ? { 'data-auto-review-focus': 'model' } : { ...modelSetting.anchorProps })} title={modelSetting.title} hint={modelSetting.description}>
          <PluginTaskPrefs ghostId={MEKA_AUTO_REVIEW_MODEL_PREFS_ID} showTaskRows={false} disabled={disabled}
            embeddedModel={{
              title: modelSetting.title,
              ...(isDialog ? { toastErrorsOnly: true } : { settingId: modelSetting.controlProps['data-setting-id'] }),
            }} />
        </SettingsField>
        <SettingsRow
          {...(isDialog ? { 'data-auto-review-focus': 'concurrency' } : { ...concurrencySetting.anchorProps })}
          title={concurrencySetting.title}
          trailing={isDialog
            ? <Select data-settings-search-action="Select automatic review concurrency in quick setup dialog" label={concurrencySetting.title} value={String(settings.maxConcurrency)} options={concurrencyOptions}
                size="compact" width="xs" disabled={disabled}
                onValueChange={value => void save({ maxConcurrency: Number(value) })} />
            : <Select {...concurrencySetting.controlProps} label={concurrencySetting.title} value={String(settings.maxConcurrency)} options={concurrencyOptions}
                size="compact" width="xs" disabled={disabled}
                onValueChange={value => void save({ maxConcurrency: Number(value) })} />}
        />
      </SettingsCard>
    </div>
  );

  if (isDialog) {
    return (
      <div className="space-y-3" aria-busy={saving}>
        <div className="flex items-start justify-end">{statusNode}</div>
        {card}
      </div>
    );
  }

  return (
    <SettingsSection
      headingLevel={3}
      title={t('mekaAutoReview.title')}
      action={statusNode}
    >
      {card}
    </SettingsSection>
  );
}

export function MekaAutoReviewSettingsSection() {
  return <MekaAutoReviewSettingsForm variant="settings" />;
}
