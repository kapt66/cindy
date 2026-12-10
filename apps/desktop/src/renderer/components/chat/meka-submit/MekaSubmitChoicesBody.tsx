import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import type { MekaFlowChoiceOption, MekaFlowChoices } from '../../../../shared/mekaSubmitFlow';

export interface MekaSubmitChoicesBodyHandle {
  selectedIds: () => string[];
  selectedCount: () => number;
}

export interface MekaSubmitChoicesBodyProps {
  choices: MekaFlowChoices;
  disabled?: boolean;
  onSelectionChange?: (selected: readonly string[]) => void;
}

const mekaChoiceRow = 'flex h-7 w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-lg pr-2 text-13 transition-colors text-foreground hover:bg-sidebar-item-hover has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-[var(--focus-ring)]';
const mekaChoiceRowChecked = 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground';
const mekaChoiceMeta = 'min-w-0 truncate pl-2 text-12 text-[var(--cmd-palette-item-meta)]';

function mekaInitialSingleSelection(choices: MekaFlowChoices): ReadonlySet<string> {
  const available = choices.options.filter(option => !option.disabled);
  const marked = choices.options.find(option => option.selected);
  const only = available.length === 1 ? available[0] : undefined;
  const picked = only ?? marked;
  return picked ? new Set([picked.id]) : new Set();
}

export const MekaSubmitChoicesBody = forwardRef<MekaSubmitChoicesBodyHandle, MekaSubmitChoicesBodyProps>(
  function MekaSubmitChoicesBody({ choices, disabled = false, onSelectionChange }, ref) {
    const { t } = useTranslation();
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => choices.mode === 'multi'
      ? new Set(choices.options.filter(option => option.selected).map(option => option.id))
      : mekaInitialSingleSelection(choices));
    const selectedRef = useRef(selected);
    selectedRef.current = selected;

    const currentSelectedIds = useCallback(
      () => choices.options.filter(option => selectedRef.current.has(option.id)).map(option => option.id),
      [choices.options],
    );

    useImperativeHandle(ref, () => ({
      selectedIds: currentSelectedIds,
      selectedCount: () => currentSelectedIds().length,
    }), [currentSelectedIds]);

    useEffect(() => {
      onSelectionChange?.(currentSelectedIds());
    }, [onSelectionChange, currentSelectedIds, selected]);

    function toggleChoice(id: string, checked: boolean) {
      setSelected(previous => {
        const next = new Set(previous);
        if (checked) next.add(id);
        else next.delete(id);
        return next;
      });
    }

    function selectSingleChoice(id: string) {
      setSelected(new Set([id]));
    }

    return (
      <div className="flex min-w-0 flex-col gap-2 px-3 py-2.5 [@media(max-height:399.98px)]:gap-1.5 [@media(max-height:399.98px)]:px-2 [@media(max-height:399.98px)]:py-2">
        {choices.note ? (
          <p className="whitespace-pre-wrap text-12 leading-relaxed text-[var(--text-secondary)]">{choices.note}</p>
        ) : null}
        {choices.options.length ? (
          <ul role="list" aria-label={t('mekaSubmitFlow.choicesLabel')} className="flex min-w-0 flex-col gap-1">
            {choices.options.map(option => optionRow(option))}
          </ul>
        ) : (
          <p role="status" className="text-12 text-[var(--text-secondary)]">{t('mekaSubmitFlow.choicesEmpty')}</p>
        )}
      </div>
    );

    function optionRow(option: MekaFlowChoiceOption) {
      const checked = selected.has(option.id);
      if (choices.mode === 'single') {
        const rowDisabled = disabled || !!option.disabled;
        return (
          <li key={option.id}>
            <button
              type="button"
              disabled={rowDisabled}
              aria-pressed={checked}
              data-meka-choice-row=""
              data-meka-choice-id={option.id}
              title={option.detail ? `${option.label} · ${option.detail}` : option.label}
              className={cn(mekaChoiceRow, 'cursor-pointer pl-2 text-left disabled:cursor-not-allowed disabled:opacity-60',
                checked && mekaChoiceRowChecked)}
              onClick={() => selectSingleChoice(option.id)}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-4 shrink-0 place-items-center rounded-full border',
                  checked ? 'border-[var(--text-primary)]' : 'border-[var(--border-default)]',
                )}
              >
                {checked ? <span className="size-2 rounded-full bg-[var(--text-primary)]" /> : null}
              </span>
              <span className="min-w-0 truncate">{option.label}</span>
              {option.detail ? <span className={mekaChoiceMeta}>{option.detail}</span> : null}
            </button>
          </li>
        );
      }
      return (
        <li key={option.id}>
          <label
            className={cn(mekaChoiceRow, 'cursor-pointer pl-2', checked && mekaChoiceRowChecked,
              (disabled || option.disabled) && 'cursor-not-allowed opacity-60')}
            title={option.detail ? `${option.label} · ${option.detail}` : option.label}
          >
            <Checkbox
              checked={checked}
              disabled={disabled || !!option.disabled}
              onChange={event => toggleChoice(option.id, event.currentTarget.checked)}
              aria-label={option.label}
            />
            <span className="min-w-0 truncate">{option.label}</span>
            {option.detail ? <span className={mekaChoiceMeta}>{option.detail}</span> : null}
          </label>
        </li>
      );
    }
  },
);
