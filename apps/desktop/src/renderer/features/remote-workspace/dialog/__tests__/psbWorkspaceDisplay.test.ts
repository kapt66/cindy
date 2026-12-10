import { describe, expect, it } from 'vitest';

import type { PsbRemoteWorkspace } from '../../../../../shared/psb-remote-workspace';
import { makePsbWorkspace } from '../../__tests__/psbTestFixtures';
import { psbWorkspaceCreatedPayload } from '../psbSessionIdentity';
import {
  psbWorkspaceDisplayName,
  psbWorkspaceRowLabels,
  psbWorkspaceTargetDisplayName,
  psbWorkspaceTemplateMachineText,
  shortPsbWorkspaceId,
} from '../psbWorkspaceDisplay';

function labelsFor(workspaces: readonly PsbRemoteWorkspace[]) {
  return psbWorkspaceRowLabels(workspaces);
}

describe('psbWorkspaceRowLabels', () => {
  it('主标题 = 目录名（实例名）；模板名 · 机器名进次要行，模板名不再当主标签', () => {
    const workspace = makePsbWorkspace({
      id: '9c747178aabbccdd',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-3',
      clientName: '打包机',
    });
    const labels = labelsFor([workspace]);
    expect(labels.get(workspace.id)).toEqual({
      name: 'saga2_project-3',
      secondary: 'saga2_project · 打包机',
    });
  });

  it('同一模板的两个实例（同名不同目录）：主标题各自唯一，不追加短 id', () => {
    const first = makePsbWorkspace({
      id: 'aaaabbbbccccdddd',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-3',
      clientName: '打包机',
    });
    const second = makePsbWorkspace({
      id: 'bbbbccccddddeeee',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-4',
      clientName: '打包机',
    });
    const labels = labelsFor([first, second]);
    expect(labels.get(first.id)?.name).toBe('saga2_project-3');
    expect(labels.get(second.id)?.name).toBe('saga2_project-4');
    expect(labels.get(first.id)?.name).not.toContain(shortPsbWorkspaceId(first.id));
    expect(labels.get(first.id)?.name).not.toContain(shortPsbWorkspaceId(second.id));
  });

  it('同一目录出现在两台机器：主标题相同，区分交给次要行的机器名', () => {
    const first = makePsbWorkspace({
      id: '9c747178aabbccdd',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-3',
      clientName: '打包机',
    });
    const second = makePsbWorkspace({
      id: 'dd44ee55ff66',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-3',
      clientName: '设计机-01',
    });
    const labels = labelsFor([first, second]);
    expect(labels.get(first.id)).toEqual({
      name: 'saga2_project-3',
      secondary: 'saga2_project · 打包机',
    });
    expect(labels.get(second.id)).toEqual({
      name: 'saga2_project-3',
      secondary: 'saga2_project · 设计机-01',
    });
  });

  it('目录名缺失（旧数据）回退标题；与主标签重复的模板名不再写第二遍', () => {
    const legacy = makePsbWorkspace({
      id: 'aa11bb22cc33',
      title: '我的项目',
      templateTitle: 'SAGA2 设计',
      directoryName: null,
      clientName: '打包机',
    });
    expect(labelsFor([legacy]).get(legacy.id)).toEqual({
      name: '我的项目',
      secondary: 'SAGA2 设计 · 打包机',
    });

    const templateNamed = makePsbWorkspace({
      id: 'aa11bb22cc44',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: null,
      clientName: '打包机',
    });
    expect(labelsFor([templateNamed]).get(templateNamed.id)).toEqual({
      name: 'saga2_project',
      secondary: '打包机',
    });

    const bare = makePsbWorkspace({
      id: 'aa11bb22cc55',
      title: 'saga2_project',
      templateTitle: null,
      directoryName: null,
      clientName: '',
    });
    expect(labelsFor([bare]).get(bare.id)).toEqual({ name: 'saga2_project', secondary: null });
  });

  it('目录与标题都缺失：主标题退回「机器-短 id」，模板名仍只作次要信息', () => {
    const workspace = makePsbWorkspace({
      id: '9c747178aabbccdd',
      title: '',
      templateTitle: 'SAGA2 设计',
      directoryName: null,
      clientName: '打包机',
    });
    expect(labelsFor([workspace]).get(workspace.id)).toEqual({
      name: '打包机-9c747178…',
      secondary: 'SAGA2 设计',
    });
  });

  it('主标题与次要行都撞：冲突行追加短 id，保证列表里每行可区分', () => {
    const first = makePsbWorkspace({
      id: 'aaaabbbbccccdddd',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-3',
      clientName: '',
    });
    const second = makePsbWorkspace({
      id: 'bbbbccccddddeeee',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-3',
      clientName: '',
    });
    const labels = labelsFor([first, second]);
    expect(labels.get(first.id)?.name).toBe(`saga2_project-3-${shortPsbWorkspaceId(first.id)}`);
    expect(labels.get(second.id)?.name).toBe(`saga2_project-3-${shortPsbWorkspaceId(second.id)}`);
    expect(labels.get(first.id)?.name).not.toBe(labels.get(second.id)?.name);
  });

  it('短 id 前缀也相同时用完整 id 兜底（仍要保证唯一）', () => {
    const first = makePsbWorkspace({
      id: 'sameprefix0001',
      title: 'dup',
      templateTitle: null,
      directoryName: null,
      clientName: '',
    });
    const second = makePsbWorkspace({
      id: 'sameprefix0002',
      title: 'dup',
      templateTitle: null,
      directoryName: null,
      clientName: '',
    });
    const labels = labelsFor([first, second]);
    expect(labels.get(first.id)?.name).not.toBe(labels.get(second.id)?.name);
    expect(labels.get(first.id)?.name).toContain(first.id);
    expect(labels.get(second.id)?.name).toContain(second.id);
  });
});

describe('psbWorkspaceTemplateMachineText', () => {
  it('模板名 · 机器名：去重、去主标签、单行；都缺时 null', () => {
    expect(
      psbWorkspaceTemplateMachineText({
        templateTitle: 'saga2_project',
        clientName: '打包机',
        primaryName: 'saga2_project-3',
      }),
    ).toBe('saga2_project · 打包机');
    expect(
      psbWorkspaceTemplateMachineText({
        templateTitle: '打包机',
        clientName: '打包机',
        primaryName: '打包机',
      }),
    ).toBeNull();
    expect(
      psbWorkspaceTemplateMachineText({
        templateTitle: null,
        clientName: '  ',
        primaryName: 'saga2_project-3',
      }),
    ).toBeNull();
  });
});

describe('psbWorkspaceDisplayName', () => {
  it('目录名（实例名）优先；缺目录名才回退标题 → 机器-短 id → 短 id', () => {
    expect(
      psbWorkspaceDisplayName({
        clientName: '打包机',
        workspaceId: '9c747178aabbccdd',
        workspaceTitle: 'saga2_project',
        directoryName: '  saga2_project-3  ',
      }),
    ).toBe('saga2_project-3');
    expect(
      psbWorkspaceDisplayName({
        clientName: '打包机',
        workspaceId: '9c747178aabbccdd',
        workspaceTitle: ' saga2_project ',
      }),
    ).toBe('saga2_project');
    expect(
      psbWorkspaceDisplayName({ clientName: '打包机', workspaceId: '9c747178aabbccdd' }),
    ).toBe('打包机-9c747178…');
    expect(
      psbWorkspaceDisplayName({
        clientName: ' ',
        workspaceId: '9c747178aabbccdd',
        workspaceTitle: '',
        directoryName: '  ',
      }),
    ).toBe('9c747178…');
    expect(shortPsbWorkspaceId('9c747178')).toBe('9c747178');
    expect(
      psbWorkspaceDisplayName({ clientName: '', workspaceId: '', workspaceTitle: '' }),
    ).toBe('');
  });
});

describe('psbWorkspaceTargetDisplayName', () => {
  it('草稿页 PSB 目标 → 胶囊显示目录名（实例名），模板名不进主标签', () => {
    expect(
      psbWorkspaceTargetDisplayName({
        workspaceId: 'ws-a',
        clientName: '打包机',
        workspaceTitle: 'saga2_project',
        directoryName: 'saga2_project-3',
      }),
    ).toBe('saga2_project-3');
    expect(
      psbWorkspaceTargetDisplayName({
        workspaceId: 'ws-a',
        clientName: '打包机',
        workspaceTitle: 'saga2_project',
        directoryName: null,
      }),
    ).toBe('saga2_project');
  });

  it('选择器交接载荷 → 胶囊同一口径（字段链路：PSB 行 → 载荷 → 显示名）', () => {
    const workspace = makePsbWorkspace({
      id: '9c747178aabbccdd',
      title: 'saga2_project',
      templateTitle: 'saga2_project',
      directoryName: 'saga2_project-3',
      clientName: '打包机',
    });
    expect(psbWorkspaceTargetDisplayName(psbWorkspaceCreatedPayload(workspace))).toBe(
      'saga2_project-3',
    );
  });
});
