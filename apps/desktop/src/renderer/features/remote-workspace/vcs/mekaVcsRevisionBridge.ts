import {
  mekaVcsRecord, parseMekaVcsRevisionResult,
  type MekaVcsBranchEvent, type MekaVcsRequest, type MekaVcsResult, type MekaVcsRevision,
  type MekaVcsRevisionRequest, type MekaVcsRepository,
} from '../../../../shared/meka-workspace-vcs';
import type {
  MekaGitCheckout, MekaRevisionEntry, MekaVcsRevisionOperations, MekaVcsRevisionRead,
} from './MekaVcsRevisionView';

function mekaCheckout(branch?: string | null): MekaGitCheckout {
  return branch === undefined ? { kind: 'unknown' } :
    branch === null ? { kind: 'detached' } : { kind: 'named', name: branch };
}

function mekaEntry(entry: MekaVcsRevision): MekaRevisionEntry {
  return { id: entry.id, title: entry.title, author: entry.author, date: entry.committedAt };
}

function mekaReadFailure(result: MekaVcsResult): MekaVcsRevisionRead<never> {
  const reason = 'errorZh' in result && typeof result.errorZh === 'string' && result.errorZh.trim()
    ? result.errorZh
    : undefined;
  return {
    kind: result.kind === 'mekaReadUnsupported' ? 'unsupported'
      : result.kind === 'mekaReadTimeout' ? 'timeout' : result.kind === 'unavailable' ? 'unavailable' : 'failed',
    ...(reason ? { reason } : {}),
  };
}

export function createMekaVcsRevisionOperations(
  workspaceId: string, repository: Pick<MekaVcsRepository, 'id' | 'kind'>, canSwitch: boolean,
  call: (request: MekaVcsRequest) => Promise<MekaVcsResult>,
): MekaVcsRevisionOperations {
  async function invoke(request: MekaVcsRevisionRequest): Promise<MekaVcsResult> {
    const input = { ...request, workspaceId };
    if (request.repositoryId !== repository.id) return { kind: 'readFailed' };
    const reply = mekaVcsRecord(await call(input));
    if (!reply) return { kind: 'readFailed' };
    const { kind, ...data } = reply;
    let raw: Record<string, unknown>;
    switch (kind) {
      case 'revisionSummary': raw = { ...data, view: 'summary', status: 'ready' }; break;
      case 'revisionHistory': raw = { ...data, view: 'history', status: 'ready' }; break;
      case 'gitBranches': {
        const { canSwitch, ...fields } = data;
        if (typeof canSwitch !== 'boolean') return { kind: 'readFailed' };
        const result = parseMekaVcsRevisionResult({ ...fields, view: 'branches', status: 'ready' }, input, repository.kind);
        return result?.kind === 'gitBranches' ? { ...result, canSwitch } : { kind: 'readFailed' };
      }
      case 'gitBranchSwitchAccepted': raw = data; break;
      case 'gitBranchSwitchCancelRequested':
        return request.action === 'cancelGitBranchSwitch' && data.workspaceId === workspaceId &&
          data.repositoryId === repository.id && data.operationId === request.operationId
          ? { kind, workspaceId, repositoryId: repository.id, operationId: request.operationId }
          : { kind: 'unknown' };
      case 'gitBranchSwitchReceipt': {
        if (request.action !== 'readGitBranchSwitchReceipt' || data.workspaceId !== workspaceId ||
          data.repositoryId !== repository.id || data.operationId !== request.operationId ||
          !/^[a-f0-9]{48}$/u.test(request.operationId) ||
          (data.status !== 'pending' && data.status !== 'succeeded' && data.status !== 'rejected' && data.status !== 'unknown')) {
          return { kind: 'unknown' };
        }
        const after = request.after ?? 0;
        if (!Array.isArray(data.events) || data.events.length > 3 || typeof data.cancelRequested !== 'boolean' ||
          typeof data.canCancel !== 'boolean') return { kind: 'unknown' };
        const events: MekaVcsBranchEvent[] = [];
        for (const [index, item] of data.events.entries()) {
          const row = mekaVcsRecord(item);
          if (!row || row.sequence !== after + index + 1 ||
            (row.code !== 'scope-verified' && row.code !== 'checkout-ready' && row.code !== 'result-observed')) {
            return { kind: 'unknown' };
          }
          events.push({ sequence: after + index + 1, code: row.code });
        }
        if (data.nextAfter !== after + events.length) return { kind: 'unknown' };
        return { kind, workspaceId, repositoryId: repository.id, operationId: request.operationId, status: data.status,
          events, nextAfter: data.nextAfter, cancelRequested: data.cancelRequested, canCancel: data.canCancel };
      }
      case 'rejected': {
        // 保留 main/PSB 的具体失败原因，UI 不能吞成笼统的「版本信息不可用」。
        const reason = typeof data.errorZh === 'string' && data.errorZh.trim() ? data.errorZh : undefined;
        return { kind, ...(reason ? { errorZh: reason } : {}) };
      }
      case 'stale':
      case 'unknown':
      case 'readFailed':
      case 'unavailable':
      case 'mekaReadUnsupported':
      case 'mekaReadTimeout': return { kind };
      default: return { kind: 'readFailed' };
    }
    if ((request.action === 'switchGitBranch' && kind !== 'gitBranchSwitchAccepted') ||
      request.action === 'readGitBranchSwitchReceipt' || request.action === 'cancelGitBranchSwitch') return { kind: 'unknown' };
    return parseMekaVcsRevisionResult(raw, input, repository.kind) ?? { kind: 'readFailed' };
  }
  return {
    summary: async (repositoryId) => {
      const reply = await invoke({ action: 'readRevisionSummary', repositoryId });
      return reply.kind === 'revisionSummary' ? { kind: 'ready', value: {
        repositoryKind: repository.kind, status: 'current', entry: mekaEntry(reply.head),
        ...(repository.kind === 'git' ? { checkout: mekaCheckout(reply.branch) } : {}),
      } } : mekaReadFailure(reply);
    },
    history: async (repositoryId, cursor) => {
      const reply = await invoke({ action: 'readRevisionHistory', repositoryId, ...(cursor ? { cursor } : {}) });
      return reply.kind === 'revisionHistory' ? { kind: 'ready', value: {
        entries: reply.entries.map(mekaEntry), next: reply.nextCursor, partial: reply.truncated,
      } } : mekaReadFailure(reply);
    },
    ...(repository.kind === 'git' ? {
      branches: async (repositoryId) => {
        const reply = await invoke({ action: 'readGitBranches', repositoryId });
        return reply.kind === 'gitBranches' ? { kind: 'ready', value: {
          current: reply.head, checkout: mekaCheckout(reply.branch),
          branches: reply.branches.map(({ name, ref, oid, kind }) => ({
            name, ref, revision: oid, ...(kind === 'remote' ? { kind: 'remote' as const } : {}),
          })),
          partial: reply.truncated, canSwitch: reply.canSwitch,
        } } : mekaReadFailure(reply);
      },
    } satisfies Pick<MekaVcsRevisionOperations, 'branches'> : {}),
    ...(canSwitch && repository.kind === 'git' ? {
      switchBranch: async (repositoryId, change) => {
        const reply = await invoke({ action: 'switchGitBranch', repositoryId, ...change });
        return reply.kind === 'gitBranchSwitchAccepted' ? { kind: 'accepted', operationId: reply.operationId }
          : { kind: reply.kind === 'stale' || reply.kind === 'rejected' ? reply.kind : 'unknown' };
      },
      receipt: async (repositoryId, operationId, after) => {
        const reply = await invoke({ action: 'readGitBranchSwitchReceipt', repositoryId, operationId, ...(after ? { after } : {}) });
        return reply.kind === 'gitBranchSwitchReceipt' && reply.events && reply.nextAfter !== undefined
          ? { kind: 'receipt', status: reply.status, events: reply.events, after: reply.nextAfter,
            canCancel: reply.canCancel === true, cancelRequested: reply.cancelRequested === true }
          : { kind: 'unknown' };
      },
      cancelBranch: async (repositoryId, operationId) =>
        (await invoke({ action: 'cancelGitBranchSwitch', repositoryId, operationId })).kind === 'gitBranchSwitchCancelRequested',
    } satisfies Pick<MekaVcsRevisionOperations, 'switchBranch' | 'receipt' | 'cancelBranch'> : {}),
  };
}
