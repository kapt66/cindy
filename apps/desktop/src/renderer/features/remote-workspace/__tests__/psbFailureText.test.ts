import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { psbFailureText } from '../psbFailureText';
import { psbFailureText as barrelPsbFailureText } from '../dialog/psbDialogModel';
import { readPsbFailure } from '../dialog/psbFailure';
import { createIpcError } from '../../../../shared/ipc-errors';

const t = ((key: string, options?: Record<string, unknown>) => {
  if (typeof options?.defaultValue === 'string') {
    return key === 'ipcError.NOT_FOUND' ? 'ipcError.NOT_FOUND' : options.defaultValue;
  }
  const name = options?.name;
  return typeof name === 'string' ? `${key}#${name}` : key;
}) as unknown as TFunction;

describe('psbFailureText（渲染层唯一失败文案出口）', () => {
  it('兼容再导出与根实现是同一个函数（不存在第二份同名实现）', () => {
    expect(barrelPsbFailureText).toBe(psbFailureText);
  });

  it('PSB 失败码走共享单表：可行动文案 + 占用人名插值', () => {
    expect(psbFailureText(t, createIpcError('PSB_WORKSPACE_OCCUPIED_BY_OTHER', '张三'))).toBe(
      'remoteWorkspace.error.occupiedByOther#张三',
    );
    expect(psbFailureText(t, createIpcError('PSB_CLIENT_OFFLINE', '机器离线'))).toBe(
      'remoteWorkspace.error.clientOffline',
    );
    expect(psbFailureText(t, createIpcError('PSB_WORKSPACE_VCS_DIRTY', '有未提交修改'))).toBe(
      'remoteWorkspace.vcs.dirty',
    );
    expect(psbFailureText(t, createIpcError('PSB_WORKSPACE_NOT_OCCUPIED', ''))).toBe(
      'remoteWorkspace.error.occupyRequired',
    );
    expect(psbFailureText(t, createIpcError('PSB_AGENT_SESSION_ACTIVE', '会话正在输出'))).toBe(
      'remoteWorkspace.error.agentSessionActive',
    );
    expect(psbFailureText(t, createIpcError('PSB_TOO_MANY_TUNNELS', '隧道数量已达上限'))).toBe(
      'remoteWorkspace.error.tooManyTunnels',
    );
  });

  it('占用失败拿不到人名时回落无名字的同一句，不会显示未插值的 {{name}}', () => {
    const text = psbFailureText(t, createIpcError('PSB_WORKSPACE_OCCUPIED_BY_OTHER', ''));
    expect(text).toBe('remoteWorkspace.error.workspaceOccupied');
    expect(text).not.toContain('{{name}}');
    expect(
      psbFailureText(t, {
        code: 'PSB_WORKSPACE_OCCUPIED_BY_OTHER',
        messageKey: 'remoteWorkspace.error.occupiedByOther',
        message: null,
        personName: null,
      }),
    ).toBe('remoteWorkspace.error.workspaceOccupied');
  });

  it('结构化失败优先用共享码表，并消费 UI state 里的 personName', () => {
    expect(
      psbFailureText(t, {
        code: 'PSB_WORKSPACE_OCCUPIED_BY_OTHER',
        messageKey: 'remoteWorkspace.error.occupiedByOther',
        message: null,
        personName: '李四',
      }),
    ).toBe('remoteWorkspace.error.occupiedByOther#李四');
  });

  it('本地 IPC 码走仓库统一 ipcError.<CODE> 表', () => {
    expect(psbFailureText(t, createIpcError('NOT_FOUND', '找不到'))).toBe('ipcError.NOT_FOUND');
  });

  it('渲染层不认的码：剥掉 [CODE] 前缀后照实显示可读原文', () => {
    const error = Object.assign(new Error('[WORKSPACE_OCCUPIED_BY_OTHER] 张三'), {
      code: 'WORKSPACE_OCCUPIED_BY_OTHER',
    });
    expect(psbFailureText(t, error)).toBe('张三');
    expect(psbFailureText(t, '[PSB_SOMETHING_NEW] 新失败原因')).toBe('新失败原因');
    expect(
      psbFailureText(
        t,
        new Error(
          "Error invoking remote method 'psb-remote:occupy-workspace': Error: [WORKSPACE_OCCUPIED_BY_OTHER] 张三",
        ),
      ),
    ).toBe('张三');
  });

  it('真正无法归因才落通用文案；诊断原文不会被当成正文展示', () => {
    expect(psbFailureText(t, new Error(' '))).toBe('remoteWorkspace.error.unknown');
    expect(psbFailureText(t, null)).toBe('remoteWorkspace.error.unknown');
    const info = readPsbFailure(new Error('socket hang up'));
    expect(info.code).toBeNull();
    expect(psbFailureText(t, info)).toBe('remoteWorkspace.error.unknown');
  });
});
