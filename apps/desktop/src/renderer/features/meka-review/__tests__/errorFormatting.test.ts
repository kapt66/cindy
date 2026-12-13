import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { createIpcError } from '../../../../shared/ipc-errors';
import { formatMekaReviewDetail, formatMekaReviewError, MekaReviewAnalysisError } from '../errorFormatting';

const t = ((key: string, fallback?: string) => key.startsWith('ipcError.') ? key : fallback ?? key) as TFunction;

describe('Meka review error formatting', () => {
  it('preserves safe business messages from direct and wrapped IPC errors', () => {
    const message = '所选文件已变化，请重新扫描。';
    const error = createIpcError('MEKA_REVIEW_SELECTION_CHANGED', message);
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error })).toBe(message);
    const wrapped = new Error('Error invoking remote method: Error: ' + error.message);
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error: wrapped })).toBe(message);
  });

  it('localizes deadlines and permission failures and omits raw internal exceptions', () => {
    expect(formatMekaReviewError(t, 'repos', { status: 'timeout', phase: 'remote_vcs_poll' })).toBe('远程子仓同步超时');
    expect(formatMekaReviewError(t, 'reviewers', { status: 'error', error: '[MEKA_REVIEW_TIMEOUT] timed out' })).toBe('评审人加载超时');
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error: '[PERMISSION_DENIED] raw detail' })).toBe('ipcError.PERMISSION_DENIED');
    expect(formatMekaReviewError(t, 'repos', { status: 'error', error: new Error('private stack trace') })).toBe('ipcError.INTERNAL');
  });

  it('keeps the actionable analysis detail and normalizes control characters', () => {
    expect(formatMekaReviewError(t, 'aiAnalyze', { status: 'error', error: new MekaReviewAnalysisError('UNAVAILABLE', '请连接模型供应商') })).toBe('请连接模型供应商');
    expect(formatMekaReviewDetail(' 请检查' + String.fromCharCode(10, 9) + '工作区 ')).toBe('请检查 工作区');
    expect(formatMekaReviewDetail('文'.repeat(700))).toHaveLength(600);
  });
});
