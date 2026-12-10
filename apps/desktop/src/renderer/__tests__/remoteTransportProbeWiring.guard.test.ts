import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (relative: string): string =>
  readFileSync(resolve(__dirname, relative), 'utf8').replace(/\r\n/g, '\n');

const decisionSource = read('../lib/remoteCodexModelHost.ts');
const hookSource = read('../hooks/useSshCodexProviders.ts');
const draftRouteSource = read('../features/cc-agent/NewMakerDraftRoute.tsx');
const chatInputSource = read('../components/new-chat/ChatInput.tsx');
const selectionSource = read('../features/cc-agent/sshSessionModelSelection.ts');
const errorBannerSource = read('../components/chat/ErrorBanner.tsx');
const mainHandlerSource = read('../../main/remote-ssh/index.ts');
const routingSource = read('../../main/maker-host/remote-session-routing.ts');

describe('SSH-only 模型清单探针的接线', () => {
  it('唯一判据模块仍是 transport 品牌类型与两个入口判据的唯一定义处', () => {
    expect(decisionSource).toContain('export type SshRemoteHostId = string &');
    expect(decisionSource).toContain('export function asSshRemoteHostId(');
    expect(decisionSource).toContain('export function resolveRemoteCodexModelHostId(');
    expect(decisionSource).toContain('export function resolveSshCodexCatalogHostId(');
    expect(decisionSource).toContain('MCPR_REMOTE_HOST_PREFIX');
    expect(decisionSource).toContain('PSB_REMOTE_HOST_PREFIX');
    expect(decisionSource).not.toMatch(/startsWith\(\s*['"]mcpr:/);
    expect(decisionSource).not.toMatch(/startsWith\(\s*['"]psb:/);
  });

  it('主进程分类器与渲染层镜像判据引用同一批 shared 前缀常量（第三种 transport 不得漏镜像）', () => {
    expect(routingSource).toContain('MCPR_REMOTE_HOST_PREFIX');
    expect(routingSource).toContain('PSB_REMOTE_HOST_PREFIX');
    expect(routingSource).toContain("export type RemoteSessionTransport = 'local' | 'ssh' | 'mcpr' | 'psb';");
    expect(routingSource).not.toMatch(/startsWith\(\s*['"](?:mcpr|psb):/);
  });

  it('钩子入口只接受品牌类型，且发 IPC 前做运行时复核', () => {
    expect(hookSource).toContain('hostId?: SshRemoteHostId | null');
    expect(hookSource).toContain("from '@/lib/remoteCodexModelHost'");
    expect(hookSource).toContain('const sshHostId = asSshRemoteHostId(hostId);');
    expect(hookSource).toContain('.listCodexModels(sshHostId)');
  });

  it('新建任务草稿只为真 SSH 目标建目录，不再把 mcpr / device-link 目标当 SSH 主机', () => {
    expect(draftRouteSource).toContain('resolveSshCodexCatalogHostId({');
    expect(draftRouteSource).not.toMatch(/sshDraftHostId\s*=\s*!catalogDeviceId\s*\?/);
    expect(draftRouteSource).not.toMatch(/useSshCodexProviders\(\s*effectiveRemoteHostId/);
  });

  it('ChatInput 的两条路径都先过判据', () => {
    expect(chatInputSource).toContain('resolveRemoteCodexModelHostId({');
    expect(chatInputSource).toContain('resolveSshCodexCatalogHostId({');
    expect(chatInputSource).not.toMatch(/sshCodexCatalogOverride \?\? \(sshHostId/);
    expect(chatInputSource).not.toMatch(/sshHostId \? mergeSshCodexCatalog/);
  });

  it('会话模型选择的单入口只经唯一判据接触 SSH-only 探针', () => {
    expect(selectionSource).toContain("from '@/lib/remoteCodexModelHost'");
    expect(selectionSource).toContain('asSshRemoteHostId(');
    expect(selectionSource).not.toMatch(/startsWith\(\s*['"](?:mcpr|psb):/);
    expect(draftRouteSource).toContain('loadSshSessionModelSelection(');
    expect(draftRouteSource).not.toContain('remoteSsh.listCodexModels(');
  });

  it('SSH 专属的「同步 Codex 登录」只对真 SSH 主机成立', () => {
    expect(errorBannerSource).toContain('const sshRemoteHostId = asSshRemoteHostId(remoteHostId);');
    expect(errorBannerSource).toContain(
      'isCodexRemoteAuthMissing = isCodexAuthMissing && sshRemoteHostId != null;',
    );
    expect(errorBannerSource).not.toMatch(/remoteSsh\.(?:checkCodexAuth|syncCodexAuth)\(remoteHostId/);
  });

  it('主进程 LIST_CODEX_MODELS 先分类再读，非 SSH 抛 INVALID_PARAMS（第二道保险）', () => {
    const handlerStart = mainHandlerSource.indexOf(
      'ipcMain.handle(REMOTE_SSH_INVOKE.LIST_CODEX_MODELS',
    );
    expect(handlerStart).toBeGreaterThan(0);
    const handler = mainHandlerSource.slice(handlerStart, handlerStart + 4000);
    const classify = handler.indexOf('classifyRemoteSessionTransport(');
    const readList = handler.indexOf('readSshCodexModelList(');
    expect(classify).toBeGreaterThan(0);
    expect(classify).toBeLessThan(readList);
    expect(handler).toContain("'INVALID_PARAMS'");
  });
});
