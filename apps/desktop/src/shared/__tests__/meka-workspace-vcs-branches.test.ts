import { describe, expect, it } from 'vitest';
import {
  parseMekaVcsRevisionResult,
  readMekaVcsRequest,
  type MekaVcsRequest,
} from '../meka-workspace-vcs';

const input = {
  action: 'readGitBranches',
  workspaceId: 'ws-branches',
  repositoryId: 'git:repo',
} as const satisfies MekaVcsRequest;

const head = 'a'.repeat(40);
const feature = 'b'.repeat(40);
const remoteFeature = 'c'.repeat(40);

function payload(branches: readonly unknown[]) {
  return {
    workspaceId: input.workspaceId,
    repositoryId: input.repositoryId,
    view: 'branches',
    status: 'ready',
    head,
    branch: 'develop',
    canSwitch: false,
    branches,
  };
}

describe('parseMekaVcsRevisionResult branches', () => {
  it('keeps old local branches without kind and accepts mixed remote candidates', () => {
    const result = parseMekaVcsRevisionResult(payload([
      { name: 'develop', ref: 'refs/heads/develop', oid: head },
      { name: 'feature/login', ref: 'refs/heads/feature/login', oid: feature, kind: 'local' },
      {
        name: 'origin/feature/login',
        ref: 'refs/remotes/origin/feature/login',
        oid: remoteFeature,
        kind: 'remote',
      },
    ]), input, 'git', undefined, 'bridge');
    expect(result?.kind).toBe('gitBranches');
    if (result?.kind !== 'gitBranches') return;
    expect(result.branches).toEqual([
      { name: 'develop', ref: 'refs/heads/develop', oid: head },
      { name: 'feature/login', ref: 'refs/heads/feature/login', oid: feature },
      {
        name: 'origin/feature/login',
        ref: 'refs/remotes/origin/feature/login',
        oid: remoteFeature,
        kind: 'remote',
      },
    ]);
  });

  it('accepts a remote targetRef for switchGitBranch and keeps local targets unchanged', () => {
    const body = {
      workspaceId: input.workspaceId,
      repositoryId: input.repositoryId,
      action: 'switchGitBranch',
      expectedHead: head,
      expectedBranch: 'develop',
      targetRef: 'refs/remotes/origin/feature/login',
      targetOid: remoteFeature,
    };
    expect(readMekaVcsRequest(body)).toMatchObject({
      action: 'switchGitBranch',
      targetRef: 'refs/remotes/origin/feature/login',
    });
    expect(readMekaVcsRequest({ ...body, targetRef: 'refs/heads/feature/login' })).toMatchObject({
      action: 'switchGitBranch',
      targetRef: 'refs/heads/feature/login',
    });
    expect(readMekaVcsRequest({ ...body, targetRef: 'refs/remotes/origin/HEAD' })).toBeNull();
    expect(readMekaVcsRequest({ ...body, targetRef: 'refs/tags/foo' })).toBeNull();
  });

  it('accepts a remote switch receipt after PSB creates the local tracking branch', () => {
    const operationId = 'd'.repeat(48);
    const receiptInput = {
      action: 'readGitBranchSwitchReceipt',
      workspaceId: input.workspaceId,
      repositoryId: input.repositoryId,
      operationId,
    } as const;
    const result = parseMekaVcsRevisionResult({
      workspaceId: input.workspaceId,
      repositoryId: input.repositoryId,
      operationId,
      status: 'succeeded',
      head: remoteFeature,
      branch: 'feature/login',
    }, receiptInput, 'git', {
      targetRef: 'refs/remotes/origin/feature/login',
      targetOid: remoteFeature,
    }, 'bridge');
    expect(result).toMatchObject({
      kind: 'gitBranchSwitchReceipt',
      status: 'succeeded',
      operationId,
    });
  });

  it('rejects a remote candidate whose ref/name do not match or points at HEAD', () => {
    expect(parseMekaVcsRevisionResult(payload([
      { name: 'origin/feature/login', ref: 'refs/heads/feature/login', oid: feature, kind: 'remote' },
    ]), input, 'git', undefined, 'bridge')).toBeNull();
    expect(parseMekaVcsRevisionResult(payload([
      { name: 'origin/HEAD', ref: 'refs/remotes/origin/HEAD', oid: feature, kind: 'remote' },
    ]), input, 'git', undefined, 'bridge')).toBeNull();
    expect(parseMekaVcsRevisionResult(payload([
      { name: 'origin/feature/login', ref: 'refs/remotes/origin/feature/login', oid: feature, kind: 'other' },
    ]), input, 'git', undefined, 'bridge')).toBeNull();
  });
});
