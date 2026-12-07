import {
  mekaVcsRecord, parseMekaVcsRevisionResult,
  type MekaVcsRequest, type MekaVcsResult, type MekaVcsRevision,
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
  async function invoke(request: Extract<MekaVcsRevisionRequest, { action: 'readRevisionSummary' | 'readRevisionHistory' | 'readGitBranches' }>): Promise<MekaVcsResult> {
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
          partial: reply.truncated, canSwitch: canSwitch && reply.canSwitch,
        } } : mekaReadFailure(reply);
      },
    } satisfies Pick<MekaVcsRevisionOperations, 'branches'> : {}),

  };
}
