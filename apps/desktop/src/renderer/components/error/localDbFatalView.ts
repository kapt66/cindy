import { UPDATE_APPLY_EXHAUSTED_ERROR_CODE } from '../../../shared/updateErrorCodes';

export type LocalDbFatalView =
  | 'install-update'
  | 'preparing-update'
  | 'apply-exhausted'
  | 'no-update'
  | 'retry-local-db'
  | 'init-failed'
  | 'corrupt'
  | 'runtime-corrupt';

export type UpdateStatusValue = UpdateStatusPayload['status'];

export function resolveLocalDbFatalView(
  status: UpdateStatusValue | undefined,
  code?: string,
  updateErrorCode?: string,
): LocalDbFatalView {
  if (code === 'DB_RUNTIME_CORRUPT') return 'runtime-corrupt';
  if (status === 'error' && updateErrorCode === UPDATE_APPLY_EXHAUSTED_ERROR_CODE) {
    return 'apply-exhausted';
  }
  if (code === 'DB_SCHEMA_LOCKED') return 'retry-local-db';
  if (code === 'DB_CORRUPT_NO_BACKUP') return 'corrupt';
  if (code === 'DB_INIT_FAILED') return 'init-failed';
  switch (status) {
    case 'ready':
      return 'install-update';
    case 'checking':
    case 'downloading':
    case 'superseding':
      return 'preparing-update';
    default:
      return 'no-update';
  }
}
