import { useMemo } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { MekaVcsFileDiff } from '../../../../shared/meka-workspace-vcs';

/** 右侧差异面板的状态：父组件负责取数，本组件只渲染与解析。 */
export type MekaVcsDiffPaneState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly diff: MekaVcsFileDiff }
  | { readonly kind: 'error'; readonly message: string };

interface MekaVcsDiffCell {
  readonly lineNumber: number | null;
  readonly text: string;
  readonly tone: 'context' | 'add' | 'delete';
}

type MekaVcsDiffRow =
  | { readonly type: 'hunk'; readonly key: string; readonly header: string }
  | { readonly type: 'line'; readonly key: string; readonly left: MekaVcsDiffCell | null;
      readonly right: MekaVcsDiffCell | null; readonly tone: 'context' | 'add' | 'delete' }
  | { readonly type: 'note'; readonly key: string; readonly text: string };

export interface MekaVcsDiffRendered {
  readonly rows: readonly MekaVcsDiffRow[];
  readonly additions: number;
  readonly deletions: number;
  readonly rowsTruncated: boolean;
}

/** 差异最多渲染多少行（防御：整本文件或畸形输入不应把 DOM 撑爆）。 */
export const MEKA_VCS_DIFF_MAX_ROWS = 2_000;

const HUNK_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/u;

/**
 * 把统一 diff 解析成**并排**行：左旧文件、右新文件，各自带行号。
 *
 * 只做展示所需的解析，不改写 diff 文本：
 * - 文件头（`diff --git` / `index` / `---` / `+++` / mode 行）不进入正文，路径已在面板标题显示；
 * - `@@` 变成 hunk 分隔行；
 * - 删除行只有左格、增加行只有右格，上下文行两侧都有；
 * - `\ No newline at end of file` 保留为 note 行。
 */
export function parseMekaUnifiedDiff(text: string): MekaVcsDiffRendered {
  const lines = text.split(/\r?\n/u);
  const rows: MekaVcsDiffRow[] = [];
  let additions = 0;
  let deletions = 0;
  let oldLine = 0;
  let newLine = 0;
  let truncated = false;
  let inHunk = false;
  for (const [index, raw] of lines.entries()) {
    if (rows.length >= MEKA_VCS_DIFF_MAX_ROWS) {
      truncated = true;
      break;
    }
    const key = 'diff-' + String(index);
    if (raw.startsWith('@@')) {
      const match = HUNK_PATTERN.exec(raw);
      if (!match) {
        rows.push({ type: 'hunk', key, header: raw });
        continue;
      }
      oldLine = Number(match[1]);
      newLine = Number(match[3]);
      inHunk = true;
      rows.push({ type: 'hunk', key, header: raw });
      continue;
    }
    if (raw.startsWith('\\')) {
      rows.push({ type: 'note', key, text: raw });
      continue;
    }
    if (raw.startsWith('+')) {
      if (!inHunk && raw.startsWith('+++')) continue;
      additions += 1;
      rows.push({
        type: 'line', key, tone: 'add', left: null,
        right: { lineNumber: newLine, text: raw.slice(1), tone: 'add' },
      });
      newLine += 1;
      continue;
    }
    if (raw.startsWith('-')) {
      if (!inHunk && raw.startsWith('---')) continue;
      deletions += 1;
      rows.push({
        type: 'line', key, tone: 'delete',
        left: { lineNumber: oldLine, text: raw.slice(1), tone: 'delete' },
        right: null,
      });
      oldLine += 1;
      continue;
    }
    if (raw.startsWith(' ')) {
      rows.push({
        type: 'line', key, tone: 'context',
        left: { lineNumber: oldLine, text: raw.slice(1), tone: 'context' },
        right: { lineNumber: newLine, text: raw.slice(1), tone: 'context' },
      });
      oldLine += 1;
      newLine += 1;
      continue;
    }
    // `diff --git` / `index` / mode / rename 等文件元数据不进入正文；路径由标题承担。
    if (raw === '' || raw.startsWith('diff ') || raw.startsWith('index ') || raw.startsWith('new file mode ') ||
      raw.startsWith('deleted file mode ') || raw.startsWith('old mode ') || raw.startsWith('new mode ') ||
      raw.startsWith('similarity index ') || raw.startsWith('rename from ') || raw.startsWith('rename to ') ||
      raw.startsWith('Binary files ')) {
      continue;
    }
    // 未知行按上下文展示，不丢内容。
    rows.push({
      type: 'line', key, tone: 'context',
      left: { lineNumber: oldLine, text: raw, tone: 'context' },
      right: { lineNumber: newLine, text: raw, tone: 'context' },
    });
    oldLine += 1;
    newLine += 1;
  }
  return { rows, additions, deletions, rowsTruncated: truncated };
}

function MekaVcsDiffLineCell({ cell, side }: { readonly cell: MekaVcsDiffCell | null; readonly side: 'left' | 'right' }) {
  const tone = cell?.tone ?? 'context';
  const background = tone === 'add' ? 'bg-[var(--diff-add-bg)]'
    : tone === 'delete' ? 'bg-[var(--diff-del-bg)]' : '';
  const foreground = tone === 'add' ? 'text-[var(--diff-add-fg)]'
    : tone === 'delete' ? 'text-[var(--diff-del-fg)]' : 'text-[var(--text-primary)]';
  const empty = cell === null && tone === 'context' ? 'bg-[var(--surface)]' : background;
  return <>
    <span data-meka-vcs-diff-line-number={side}
      className={'select-none border-r border-[var(--border-default)] px-1.5 text-right text-[var(--diff-line-num)] ' +
        (tone === 'context' ? 'bg-[var(--surface)]' : background)}>
      {cell?.lineNumber ?? ''}
    </span>
    <span data-meka-vcs-diff-line-text={side}
      className={'min-w-0 whitespace-pre px-2 ' + (cell === null ? empty : background + ' ' + foreground)}>
      {cell?.text ?? ''}
    </span>
  </>;
}

export function MekaVcsDiffPane({ path, state, onClose }: {
  readonly path: string;
  readonly state: MekaVcsDiffPaneState;
  readonly onClose?: () => void;
}) {
  const { t } = useTranslation();
  const diff = state.kind === 'ready' ? state.diff : undefined;
  const parsed = useMemo(() => diff && !diff.binary ? parseMekaUnifiedDiff(diff.text) : undefined, [diff]);
  const title = t('mekaWorkspaceVcs.diff');
  return <section aria-label={title} data-meka-vcs-diff-pane="true"
    className="flex min-h-0 w-[min(56%,760px)] min-w-[320px] shrink-0 flex-col border-l border-[var(--border-default)] bg-[var(--surface)]">
    <header className="flex min-h-8 shrink-0 items-center gap-2 border-b border-[var(--border-default)] px-2.5 py-1">
      <span className="min-w-0 flex-1 truncate text-12 font-medium text-[var(--text-primary)]" title={path}>{path}</span>
      {parsed ? <>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-11 text-[var(--diff-add-fg)]" data-meka-vcs-diff-additions>
          <Plus size={11} aria-hidden="true" />{parsed.additions}
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-11 text-[var(--diff-del-fg)]" data-meka-vcs-diff-deletions>
          <Minus size={11} aria-hidden="true" />{parsed.deletions}
        </span>
      </> : null}
      {onClose ? <Button size="sm" compact variant="secondary" tone="quiet" aria-label={t('mekaWorkspaceVcs.diffClose')}
        onClick={onClose}><X size={13} aria-hidden="true" /></Button> : null}
    </header>
    <div className="min-h-0 flex-1 overflow-auto" data-meka-vcs-diff-scroll="true">
      {state.kind === 'loading' ? <div className="flex items-center gap-2 p-3 text-12 text-[var(--text-secondary)]">
        <Spinner size={14} /><span role="status">{t('mekaWorkspaceVcs.diffLoading')}</span>
      </div> : null}
      {state.kind === 'error' ? <p role="alert" className="p-3 text-12 text-[var(--text-secondary)]">{t(state.message)}</p> : null}
      {diff?.binary ? <p role="status" className="p-3 text-12 text-[var(--text-secondary)]">{t('mekaWorkspaceVcs.diffBinary')}</p> : null}
      {diff && !diff.binary && parsed && parsed.rows.length === 0 ? <p role="status"
        className="p-3 text-12 text-[var(--text-secondary)]">{t('mekaWorkspaceVcs.diffEmpty')}</p> : null}
      {diff && !diff.binary && parsed && parsed.rows.length > 0 ? <>
        <div aria-label={title}
          className="grid w-max min-w-full grid-cols-[2.5rem_minmax(max-content,1fr)_2.5rem_minmax(max-content,1fr)] font-mono text-11 leading-[1.818]">
          {parsed.rows.map((row) => row.type === 'hunk'
            ? <div key={row.key} data-meka-vcs-diff-hunk="true"
              className="col-span-4 border-y border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[var(--text-tertiary)]">
              {row.header}
            </div>
            : row.type === 'note'
              ? <div key={row.key} className="col-span-4 bg-[var(--surface)] px-2 py-0.5 text-[var(--text-tertiary)]">{row.text}</div>
              : <div key={row.key} data-meka-vcs-diff-row={row.tone} className="contents">
                <MekaVcsDiffLineCell cell={row.left} side="left" />
                <MekaVcsDiffLineCell cell={row.right} side="right" />
              </div>)}
        </div>
        {diff.truncated || parsed.rowsTruncated ? <p className="sticky bottom-0 bg-[var(--surface)] px-2.5 py-1 text-11 text-[var(--text-tertiary)]">
          {t('mekaWorkspaceVcs.diffTruncated')}
        </p> : null}
      </> : null}
    </div>
  </section>;
}
