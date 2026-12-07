import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { ResetGroupButton } from '@/components/ui/reset-buttons';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { modelBrand, localizedBrandName } from '@/lib/modelDisplayNames';
import { toast } from '@/lib/toast';
import type {
  PluginEngineEffort,
  PluginEngineModel,
  PluginEngineModelPrice,
  PluginEngineReportedModelDetails,
} from '../../../shared/pluginEngines';
import {
  ModelAdvancedColumns, ModelAdvancedFooter, ModelAdvancedContent, ModelAdvancedRow, ModelAdvancedSection,
} from './ModelAdvancedLayout';
import { providersSettings } from './ProvidersSection.settings-search';

interface PriceFormState {
  currency: 'USD' | 'CNY';
  input: string;
  output: string;
  cacheRead: string;
  cacheCreate: string;
}

const DEFAULT_CURRENCIES: ReadonlyArray<'USD' | 'CNY'> = ['USD', 'CNY'];

function formFromSavedPrice(
  savedPrice: PluginEngineModelPrice | undefined,
  defaultCurrency: 'USD' | 'CNY',
): PriceFormState {
  if (!savedPrice) {
    return { currency: defaultCurrency, input: '', output: '', cacheRead: '', cacheCreate: '' };
  }
  return {
    currency: savedPrice.currency,
    input: savedPrice.inputPerMtok.toString(),
    output: savedPrice.outputPerMtok.toString(),
    cacheRead: savedPrice.cacheReadPerMtok != null ? savedPrice.cacheReadPerMtok.toString() : '',
    cacheCreate: savedPrice.cacheCreatePerMtok != null ? savedPrice.cacheCreatePerMtok.toString() : '',
  };
}

function parseRequiredPrice(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseOptionalPrice(value: string): number | null | 'invalid' {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 'invalid';
}

export function PluginModelAdvancedDialog({
  model, reported, antigravity, providerName, customized, enabled, visibilityBusy,
  savedPrice, allowedCurrencies = DEFAULT_CURRENCIES,
  onToggle, onSave, onSavePrice, onClose, onCloseAutoFocus,
}: {
  model: PluginEngineModel;
  reported?: PluginEngineReportedModelDetails | undefined;
  antigravity?: boolean;
  providerName: string;
  customized: boolean;
  enabled: boolean;
  visibilityBusy: boolean;
  savedPrice?: PluginEngineModelPrice | undefined;
  allowedCurrencies?: ReadonlyArray<'USD' | 'CNY'> | undefined;
  onToggle: (enabled: boolean) => void;
  onSave: (effort: PluginEngineEffort | null) => Promise<boolean>;
  onSavePrice?: (price: PluginEngineModelPrice | null) => Promise<boolean>;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t, i18n } = useTranslation();
  const contextWindow = reported?.contextWindow;
  const imageInput = reported?.imageInput;
  const isHydrogen = antigravity && model.id === 'gemini-4-hydrogen';
  const isNeon = antigravity && model.id === 'gemini-4-neon';
  // The Antigravity model guide declares 512K for Neon, not for Hydrogen.
  // https://antigravity.google/docs/models#gemini-4-neon
  const brand = isHydrogen || isNeon ? modelBrand(model) : undefined;
  // Antigravity's model guide publishes "up to 512K" for Neon only. Keep its unit.
  const officialContextWindow = isNeon ? '512K' : undefined;
  const [saving, setSaving] = useState(false);
  const [priceSaving, setPriceSaving] = useState(false);
  const writableCurrencies = allowedCurrencies.length > 0 ? allowedCurrencies : DEFAULT_CURRENCIES;
  const defaultCurrency = writableCurrencies[0] ?? 'USD';
  const currencies = savedPrice && !writableCurrencies.includes(savedPrice.currency)
    ? [...writableCurrencies, savedPrice.currency]
    : writableCurrencies;
  const baselinePrice = formFromSavedPrice(savedPrice, defaultCurrency);
  const [priceForm, setPriceForm] = useState<PriceFormState>(baselinePrice);
  const pricePendingRef = useRef(false);
  const currencyOpenRef = useRef(false);
  const primaryPriceInputRef = useRef<HTMLInputElement | null>(null);
  const resetPriceButtonRef = useRef<HTMLButtonElement | null>(null);
  const savedPriceKey = JSON.stringify(savedPrice ?? null);
  useEffect(() => {
    setPriceForm(formFromSavedPrice(savedPrice, defaultCurrency));
  }, [savedPriceKey, defaultCurrency]);

  const canWriteCurrency = writableCurrencies.includes(priceForm.currency);
  const priceDirty = JSON.stringify(priceForm) !== JSON.stringify(baselinePrice);
  const offered = model.efforts ?? [];
  const value = offered.find(effort => effort === model.defaultEffort) ?? null;

  async function save(effort: PluginEngineEffort | null) {
    setSaving(true);
    try {
      await onSave(effort);
    } finally {
      setSaving(false);
    }
  }

  async function resetPrice() {
    if (!onSavePrice || pricePendingRef.current) return;
    if (!savedPrice) {
      setPriceForm(baselinePrice);
      if (document.activeElement === resetPriceButtonRef.current) primaryPriceInputRef.current?.focus();
      return;
    }
    pricePendingRef.current = true;
    setPriceSaving(true);
    try {
      const ok = await onSavePrice(null);
      if (ok) {
        setPriceForm(formFromSavedPrice(undefined, defaultCurrency));
        if (document.activeElement === resetPriceButtonRef.current) primaryPriceInputRef.current?.focus();
        toast.success(t('settings.providers.models.priceOverride.resetDone'));
      }
    } finally {
      pricePendingRef.current = false;
      setPriceSaving(false);
    }
  }

  async function savePrice() {
    if (!onSavePrice || pricePendingRef.current || !canWriteCurrency) return;
    const allBlank = !priceForm.input.trim() && !priceForm.output.trim()
      && !priceForm.cacheRead.trim() && !priceForm.cacheCreate.trim();
    if (allBlank) {
      if (savedPrice) await resetPrice();
      else setPriceForm(baselinePrice);
      return;
    }
    const inputPerMtok = parseRequiredPrice(priceForm.input);
    const outputPerMtok = parseRequiredPrice(priceForm.output);
    const cacheReadPerMtok = parseOptionalPrice(priceForm.cacheRead);
    const cacheCreatePerMtok = parseOptionalPrice(priceForm.cacheCreate);
    if (
      inputPerMtok === null ||
      outputPerMtok === null ||
      cacheReadPerMtok === 'invalid' ||
      cacheCreatePerMtok === 'invalid'
    ) {
      setPriceForm(baselinePrice);
      toast.error(t('settings.providers.models.priceOverride.invalid'));
      return;
    }
    const desired: PluginEngineModelPrice = {
      currency: priceForm.currency,
      inputPerMtok,
      outputPerMtok,
      ...(cacheReadPerMtok !== null ? { cacheReadPerMtok } : {}),
      ...(cacheCreatePerMtok !== null ? { cacheCreatePerMtok } : {}),
    };
    if (savedPrice &&
      desired.currency === savedPrice.currency &&
      desired.inputPerMtok === savedPrice.inputPerMtok &&
      desired.outputPerMtok === savedPrice.outputPerMtok &&
      (desired.cacheReadPerMtok ?? null) === (savedPrice.cacheReadPerMtok ?? null) &&
      (desired.cacheCreatePerMtok ?? null) === (savedPrice.cacheCreatePerMtok ?? null)) {
      setPriceForm(baselinePrice);
      return;
    }
    pricePendingRef.current = true;
    setPriceSaving(true);
    try {
      const ok = await onSavePrice(desired);
      if (ok) {
        setPriceForm(formFromSavedPrice(desired, defaultCurrency));
        toast.success(t('settings.providers.models.priceOverride.saved'));
      } else {
        setPriceForm(baselinePrice);
      }
    } finally {
      pricePendingRef.current = false;
      setPriceSaving(false);
    }
  }

  function changePriceCurrency(currency: 'USD' | 'CNY') {
    if (currency === priceForm.currency) return;
    if (!writableCurrencies.includes(baselinePrice.currency)) {
      setPriceForm(currency === baselinePrice.currency
        ? baselinePrice
        : { currency, input: '', output: '', cacheRead: '', cacheCreate: '' });
    } else {
      setPriceForm(current => ({ ...current, currency }));
    }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <ModelAdvancedContent
          title={model.displayName || model.id}
          providerName={providerName}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <ModelAdvancedColumns
            left={<>
              <ModelAdvancedSection title={t('settings.providers.models.advanced.engines')}>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.protocol.upstream')}>ACP</ModelAdvancedRow>
              </ModelAdvancedSection>
              <ModelAdvancedSection
                title={t('settings.providers.models.advanced.defaultEffort')}
                hint={t('settings.providers.models.advanced.defaultEffortHint')}
              >
                {offered.length > 0 && (
                  <SegmentedControl
                    data-setting-id={providersSettings.pluginProviders.id}
                    className="mt-1"
                    fullWidth
                    style={offered.length > 4 ? {
                      display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', borderRadius: 'var(--radius-xl)',
                    } : undefined}
                    optionClassName={offered.length > 4 ? '!min-w-0 px-1' : undefined}
                    aria-label={t('settings.providers.models.advanced.defaultEffort')}
                    options={offered.map(effort => ({ value: effort, label: t(`effortLevels.${effort}`) }))}
                    value={value}
                    disabled={saving}
                    onValueChange={effort => void save(effort)}
                  />
                )}
                {value === null && <p className="py-2 text-13 text-[var(--text-tertiary)]">-</p>}
                {customized && (
                  <ResetGroupButton
                    data-settings-search-action="Restore the plugin's default for this model"
                    className="mt-2"
                    disabled={saving}
                    onClick={() => void save(null)}
                    label={t('settings.providers.models.advanced.restoreDefault')}
                  />
                )}
              </ModelAdvancedSection>
              <ModelAdvancedSection title={t('settings.providers.models.advanced.contextLimit')}>
                {contextWindow === undefined
                  ? <p className="py-2 text-13 text-[var(--text-tertiary)]">-</p>
                  : <p className="py-2 text-13 text-[var(--text-primary)]">
                      {t('settings.providers.models.advanced.contextLimitRoute', {
                        tokens: new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language ?? 'en').format(contextWindow),
                      })}
                    </p>}
                <ModelAdvancedRow label={t('settings.providers.models.advanced.compaction.title')} muted>-</ModelAdvancedRow>
              </ModelAdvancedSection>
              <ModelAdvancedSection title={t('settings.providers.models.advanced.spec')}>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.contextWindow')} muted={officialContextWindow === undefined}>
                  {officialContextWindow ?? '-'}
                </ModelAdvancedRow>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.maxOutput')} muted>-</ModelAdvancedRow>
              </ModelAdvancedSection>
            </>}
            right={<>
              <ModelAdvancedSection title={t('settings.providers.models.advanced.capability')}>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.imageInput')} muted={imageInput === undefined}>
                  {imageInput === undefined ? '-' : t(imageInput
                    ? 'settings.providers.models.advanced.supported'
                    : 'settings.providers.models.advanced.unsupported')}
                </ModelAdvancedRow>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.inputModalities')} muted>-</ModelAdvancedRow>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.outputModalities')} muted>-</ModelAdvancedRow>
                <ModelAdvancedRow label="Fast" muted>-</ModelAdvancedRow>
                <ModelAdvancedRow label={t('newChat.modelSelector.speed.ultrafast')} muted>-</ModelAdvancedRow>
              </ModelAdvancedSection>
              <section
                data-model-price-editor
                className="pt-5"
                aria-busy={priceSaving}
                aria-label={t('settings.providers.models.advanced.pricing')}
                onBlur={(event) => {
                  if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                  if (currencyOpenRef.current) return;
                  if (priceDirty) void savePrice();
                }}
                onKeyDown={(event) => {
                  if (!(event.target instanceof HTMLElement)) return;
                  if (event.nativeEvent.isComposing || event.repeat || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    event.target.blur();
                  } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
                    event.preventDefault();
                    event.target.blur();
                  }
                }}
              >
                <div className="flex min-h-8 items-center justify-between gap-2">
                  <h4 className="text-12 font-medium text-[var(--text-secondary)]">
                    {t('settings.providers.models.advanced.pricing')}
                  </h4>
                  <Button
                    ref={resetPriceButtonRef}
                    variant="secondary"
                    compact
                    type="button"
                    disabled={!onSavePrice || priceSaving || (!savedPrice && !priceDirty)}
                    aria-disabled={priceSaving || undefined}
                    onClick={() => void resetPrice()}
                    data-setting-id={providersSettings.pluginProviders.id}
                  >
                    {t('settings.providers.models.priceOverride.resetShort')}
                  </Button>
                </div>
                {currencies.length > 1 && (
                  <div className="mt-2 flex items-center justify-between gap-4 text-12 text-[var(--text-secondary)]">
                    {t('settings.providers.models.priceOverride.currency')}
                    <Select
                      label={t('settings.providers.models.priceOverride.currency')}
                      size="compact"
                      value={priceForm.currency}
                      disabled={!onSavePrice || priceSaving}
                      onOpenChange={(open) => { currencyOpenRef.current = open; }}
                      onValueChange={(next) => { if (!pricePendingRef.current) changePriceCurrency(next as 'USD' | 'CNY'); }}
                      options={currencies.map(currency => ({ value: currency, label: currency }))}
                    />
                  </div>
                )}
                {([['input', 'input'], ['output', 'output'], ['cacheRead', 'cacheRead'], ['cacheCreate', 'cacheWrite']] as const).map(([field, label]) => (
                  <label key={field} className="flex min-h-[34px] flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[var(--settings-theme-card-border)] py-2 last:border-b-0">
                    <span className="shrink-0 text-13 text-[var(--text-secondary)]">
                      {t('settings.providers.models.priceOverride.' + label)}
                    </span>
                    <span className="ml-auto inline-flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1 text-13 text-[var(--text-primary)]">
                      <span aria-hidden className="shrink-0">{priceForm.currency === 'CNY' ? '¥' : '$'}</span>
                      <input
                        ref={field === 'input' ? primaryPriceInputRef : undefined}
                        data-setting-id={providersSettings.pluginProviders.id}
                        data-model-price-input
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        value={priceForm[field]}
                        placeholder="—"
                        disabled={!onSavePrice}
                        readOnly={priceSaving || !canWriteCurrency}
                        aria-label={t('settings.providers.models.priceOverride.' + label)}
                        onChange={(event) => setPriceForm(current => ({ ...current, [field]: event.target.value }))}
                        style={{ width: `calc(${Math.max(4, priceForm[field].length + 1)}ch + var(--space-2) + 2px)`, maxWidth: '100%' }}
                        className="h-8 min-w-0 shrink-0 rounded-full border border-transparent bg-transparent px-1 text-right text-13 tabular-nums text-[var(--text-primary)] outline-none hover:border-[var(--border-default)] focus:border-[var(--settings-input-border-focus)] focus:ring-2 focus:ring-[var(--focus-ring-soft)] placeholder:text-[var(--text-placeholder)] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                      <span className="shrink-0 whitespace-nowrap text-11 text-[var(--text-tertiary)]">
                        {t('settings.providers.models.advanced.perMtok')}
                      </span>
                    </span>
                  </label>
                ))}
                <p className="mt-2 text-11 text-[var(--text-tertiary)]">
                  {t('settings.providers.models.priceOverride.unit')}
                </p>
                <p className="mt-1 text-11 text-[var(--text-tertiary)]">
                  {t('settings.providers.models.priceOverride.description')}
                </p>
              </section>
              <ModelAdvancedSection title={t('settings.providers.models.advanced.identity')}>
                  <p className="mb-2 break-words text-12 leading-relaxed text-[var(--text-secondary)]">
                    {model.description || (isHydrogen ? t('settings.providers.models.advanced.antigravityHydrogenDescription') : '-')}
                  </p>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.modelId')}>
                  <code className="select-text break-all text-12">{model.id}</code>
                </ModelAdvancedRow>
                <ModelAdvancedRow label={t('settings.providers.models.management.brand')} muted={!brand}>
                  {brand ? localizedBrandName(brand, t) : '-'}
                </ModelAdvancedRow>
                <ModelAdvancedRow label={t('settings.providers.models.advanced.status')} muted>-</ModelAdvancedRow>
              </ModelAdvancedSection>
            </>}
          />
          <ModelAdvancedFooter>
            <Button variant="secondary" size="md" compact type="button" disabled={visibilityBusy || saving || priceSaving}
              data-setting-id={providersSettings.pluginProviders.id} onClick={() => { if (!pricePendingRef.current) onToggle(!enabled); }}>
              {t(enabled ? 'settings.providers.models.disableModel' : 'settings.providers.models.enableModel')}
            </Button>
          </ModelAdvancedFooter>
        </ModelAdvancedContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
