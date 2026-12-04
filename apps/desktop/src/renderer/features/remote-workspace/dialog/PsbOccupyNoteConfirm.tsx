/**
 * 占用确认里的工作区备注输入（弹窗与草稿页共用）。
 *
 * 备注直接复用 PSB 工作区 note；输入框只负责本地编辑，确认时由调用方读取 ref 中的最新值。
 * 空串表示不覆盖已有备注，所以调用方发送请求时不要带空 note。
 */

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export const PSB_WORKSPACE_NOTE_MAX = 30;

function limitNote(value: string): string {
  const codePoints = Array.from(value);
  return codePoints.length > PSB_WORKSPACE_NOTE_MAX
    ? codePoints.slice(0, PSB_WORKSPACE_NOTE_MAX).join('')
    : value;
}

export function PsbOccupyNoteField({
  initialNote,
  onChange,
}: {
  readonly initialNote: string;
  readonly onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(() => limitNote(initialNote));
  const update = useCallback(
    (next: string) => {
      const limited = limitNote(next);
      setValue(limited);
      onChange(limited);
    },
    [onChange],
  );
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-12 font-medium text-[var(--text-primary)]" htmlFor="psb-occupy-note">
          {t('remoteWorkspace.dialog.noteLabel')}
        </label>
        <span className="text-11 tabular-nums text-[var(--text-secondary)]">
          {Array.from(value).length}/{PSB_WORKSPACE_NOTE_MAX}
        </span>
      </div>
      <Input
        id="psb-occupy-note"
        data-testid="psb-occupy-note-input"
        value={value}
        onChange={update}
        placeholder={t('remoteWorkspace.dialog.notePlaceholder')}
        maxLength={PSB_WORKSPACE_NOTE_MAX}
        size="sm"
      />
      {value ? (
        <div className="flex justify-end">
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            data-testid="psb-occupy-note-clear"
            onClick={() => update('')}
          >
            {t('remoteWorkspace.dialog.noteClear')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 共用的占用确认流程：打开确认框、托管备注输入、返回用户确认结果与要发送的 note。
 * 调用方仍负责在确认后调用 `confirmOccupy(note)`。
 */
export function usePsbOccupyConfirmation() {
  const { t } = useTranslation();
  const noteRef = useRef('');
  return useCallback(
    async ({
      confirm,
      workspaceName,
      initialNote,
    }: {
      readonly confirm: (options: {
        title: string;
        description: string;
        content?: ReactNode;
        confirmText: string;
        cancelText: string;
      }) => Promise<boolean>;
      readonly workspaceName: string;
      readonly initialNote: string;
    }): Promise<{ readonly confirmed: boolean; readonly note: string }> => {
      noteRef.current = limitNote(initialNote.trim());
      const confirmed = await confirm({
        title: t('remoteWorkspace.dialog.confirmOccupy.title', { name: workspaceName }),
        description: t('remoteWorkspace.dialog.confirmOccupy.body'),
        content: (
          <PsbOccupyNoteField
            initialNote={noteRef.current}
            onChange={(next) => {
              noteRef.current = next;
            }}
          />
        ),
        confirmText: t('remoteWorkspace.dialog.confirmOccupy.confirm'),
        cancelText: t('remoteWorkspace.dialog.confirmOccupy.cancel'),
      });
      return {
        confirmed,
        note: confirmed ? noteRef.current.trim() : '',
      };
    },
    [t],
  );
}
