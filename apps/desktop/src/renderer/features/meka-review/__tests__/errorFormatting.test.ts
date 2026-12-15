import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { createIpcError } from '../../../../shared/ipc-errors';
import { formatMekaReviewDetail, formatMekaReviewError, formatMekaReviewTechnicalError, MekaReviewAnalysisError } from '../errorFormatting';
import { SubmitError } from '../../../../shared/meka-submit-error';

const t = ((key: string, fallback?: string) => key.startsWith('ipcError.') ? key : fallback ?? key) as TFunction;

describe('Meka review error formatting', () => {
  it('preserves safe business messages from direct and wrapped IPC errors', () => {
    const message = '所选文件已变化，请重新扫描。';
    const error = createIpcError('MEKA_REVIEW_SELECTION_CHANGED', message);
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error })).toBe(message);
    const wrapped = new Error('Error invoking remote method: Error: ' + error.message);
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error: wrapped })).toBe(message);
  });

  it('shows a readable P4 summary and retains the diagnostic without agent-only instructions', () => {
    const error = new SubmitError({ code: 'P4_TRIGGER_REJECTED', layer: 'p4_cli', stage: 'publish',
      summary: 'The depot trigger rejected the shelf.', cause: { stderrTail: 'RULE-42: //depot/file.ts requires approval' },
      recoverable: true, recoveryStrategy: 'user_action', suggestedActions: ['Run meka_p4_exec status', 'Ask the maintainer to approve the change.'],
    });
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error })).toBe('P4 规则拒绝了这次操作。');
    const details = formatMekaReviewTechnicalError(error);
    expect(details).toContain('RULE-42: //depot/file.ts requires approval');
    expect(details).toContain('Ask the maintainer to approve the change.');
    expect(details).not.toContain('meka_p4_exec');
  });

  it('shows the remote device outage instead of the generic error', () => {
    const error = createIpcError('DEVICE_LINK_DEVICE_OFFLINE', 'Peer offline.');
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error })).toMatch(/离线|DEVICE_LINK_DEVICE_OFFLINE/u);
  });

  it('localizes deadlines and permissions and keeps actionable exception messages', () => {
    expect(formatMekaReviewError(t, 'repos', { status: 'timeout', phase: 'remote_vcs_poll' })).toBe('远程子仓同步超时');
    expect(formatMekaReviewError(t, 'reviewers', { status: 'error', error: '[MEKA_REVIEW_TIMEOUT] timed out' })).toBe('评审人加载超时');
    expect(formatMekaReviewError(t, 'submit', { status: 'error', error: '[PERMISSION_DENIED] raw detail' })).toBe('ipcError.PERMISSION_DENIED');
    expect(formatMekaReviewError(t, 'repos', { status: 'error', error: new Error('Error: socket closed') })).toBe('Error: socket closed');
  });

  it('keeps the actionable analysis detail and normalizes control characters', () => {
    expect(formatMekaReviewError(t, 'aiAnalyze', { status: 'error', error: new MekaReviewAnalysisError('UNAVAILABLE', '请连接模型供应商') })).toBe('请连接模型供应商');
    expect(formatMekaReviewDetail(' 请检查' + String.fromCharCode(10, 9) + '工作区 ')).toBe('请检查\n\t工作区');
    expect(formatMekaReviewDetail('文'.repeat(700))).toHaveLength(700);
  });

  it.each([
    '分支 feature/fix_login 尚有未提交的改动。',
    '仓库 gitlab:group/repo 未授权，请联系 TapTap 项目管理员。',
    '文件 HeroController.cpp 与已登记版本不一致。',
    '记录 14e7cb4c-82ba-4a61-a46c-2eef099e9741 已关联提交 88d07b0c118e5ca1658475285840d467c0f338f3。',
  ])('keeps the complete business error %s', message => {
    expect(formatMekaReviewDetail(message)).toBe(message);
  });

  it('keeps English preflight guidance, codes, and error messages', () => {
    expect(formatMekaReviewDetail('The source branch is behind the target branch.', 'preflight'))
      .toBe('The source branch is behind the target branch.');
    expect(formatMekaReviewDetail('SNAPSHOT_UNAVAILABLE', 'preflight')).toBe('SNAPSHOT_UNAVAILABLE');
    expect(formatMekaReviewDetail('Error: socket closed', 'preflight')).toBe('Error: socket closed');
    expect(formatMekaReviewDetail('读取失败\n    at async resolveFile (index.js:10:3)')).toBe('读取失败');
  });
});
