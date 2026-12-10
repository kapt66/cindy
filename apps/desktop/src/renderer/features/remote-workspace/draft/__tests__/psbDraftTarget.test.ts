import { describe, expect, it } from 'vitest';

import {
  buildPsbDraftTarget,
  consumePsbDraftRouteTarget,
  readPsbDraftRouteTarget,
  readPsbDirectoryName,
} from '../psbDraftTarget';

const BASE_STATE = {
  psbTarget: {
    workspaceId: 'ws-1',
    clientId: 'client-1',
    clientName: '打包机',
    workspaceTitle: 'saga2_project',
    directoryName: 'saga2_project',
  },
};

describe('readPsbDraftRouteTarget', () => {
  it('读取合法交接载荷（工作区级，无 sessionId）', () => {
    expect(readPsbDraftRouteTarget(BASE_STATE)).toEqual({
      workspaceId: 'ws-1',
      clientId: 'client-1',
      clientName: '打包机',
      workspaceTitle: 'saga2_project',
      directoryName: 'saga2_project',
    });
    expect(buildPsbDraftTarget(readPsbDraftRouteTarget(BASE_STATE)!)).toEqual({
      workspaceId: 'ws-1',
      clientId: 'client-1',
      clientName: '打包机',
      workspaceTitle: 'saga2_project',
      directoryName: 'saga2_project',
      sessionId: null,
    });
  });

  it('没有 workspaceId / 形状不成立时整块丢弃（目标必须可占用/建会话）', () => {
    expect(readPsbDraftRouteTarget(null)).toBeNull();
    expect(readPsbDraftRouteTarget({})).toBeNull();
    expect(readPsbDraftRouteTarget({ psbTarget: { clientId: 'c' } })).toBeNull();
    expect(readPsbDraftRouteTarget({ psbTarget: [] })).toBeNull();
  });

  it.each([
    ['含正斜杠的路径', '../etc'],
    ['含反斜杠的路径', 'a\\b'],
    ['只有 .. 的目录', '..'],
    ['含 .. 的目录名', 'a..b'],
    ['绝对路径', '/tmp/x'],
    ['空控制字符', 'a\u0000b'],
  ])('history state 里的脏 directoryName（%s）被丢弃，只保留工作区目标', (_name, dirty) => {
    const target = readPsbDraftRouteTarget({
      psbTarget: { ...BASE_STATE.psbTarget, directoryName: dirty },
    });
    expect(target).not.toBeNull();
    expect(target?.workspaceId).toBe('ws-1');
    expect(target?.directoryName).toBeNull();
  });

  it('超长目录名被丢弃（虚拟目录与日志都不该被一条脏 state 撑爆）', () => {
    expect(readPsbDirectoryName('a'.repeat(256))).toBeNull();
    expect(readPsbDirectoryName('a'.repeat(255))).toBe('a'.repeat(255));
  });
});

describe('consumePsbDraftRouteTarget', () => {
  it('只消费 psbTarget，其它 route state 原样保留（一次性导航指令）', () => {
    const state = { ...BASE_STATE, workspacePrompt: { text: 'hi' } };
    expect(consumePsbDraftRouteTarget(state)).toEqual({ workspacePrompt: { text: 'hi' } });
    expect(consumePsbDraftRouteTarget({ workspacePrompt: 1 })).toEqual({ workspacePrompt: 1 });
    expect(consumePsbDraftRouteTarget(null)).toBeNull();
  });
});
