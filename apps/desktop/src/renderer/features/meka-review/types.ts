import type { TFunction } from 'i18next';

import type {
  MekaReviewRepoKind,
  MekaReviewSubmitBridge,
} from '../../../shared/meka-review-submit';

export interface MekaReviewPickerProps {
  bridge: MekaReviewSubmitBridge;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

export const REVIEWERS_MAX = 20;
export const PICKER_PANEL =
  'modal-panel fixed inset-0 z-modal-nested m-auto flex h-fit max-h-[min(620px,calc(100vh-32px))] w-[min(600px,calc(100vw-32px))] flex-col overflow-hidden focus:outline-none';
export const PICKER_TITLE = 'text-18 font-medium text-[var(--text-primary)]';
export const PICKER_FOOTER =
  'flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-default)] px-5 py-3';

export function repoKindLabel(t: TFunction, kind: MekaReviewRepoKind): string {
  switch (kind) {
    case 'p4':
      return t('mekaReviewSubmit.repoKindP4', 'P4');
    case 'git_root':
      return t('mekaReviewSubmit.repoKindGitRoot', 'Git 根仓');
    case 'git_submodule':
      return t('mekaReviewSubmit.repoKindGitSubmodule', 'Git 子仓');
  }
}

export function cancelReviewRequest(bridge: MekaReviewSubmitBridge, requestId: string): void {
  void bridge.cancel({ requestId }).catch(() => undefined);
}
