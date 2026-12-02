import type {
  ConversationSearchRequest,
  ConversationSearchResponse,
} from '../../shared/conversationSearch';
import type { Session } from '@/lib/ccAgent.types';
import { ApiError } from '@/lib/httpClient';
import { extractIpcError } from '@/utils/ipcError';
import {
  emptyConversationSearchResponse,
  filterResultsByRequestFilters,
  LEGACY_REMOTE_SESSION_LIST_LIMIT,
  remoteIndexedSearchIgnoredWorkingDirs,
  mergeConversationSearchFanout,
  remoteResultsFromFanoutPages,
  requestForOrigin,
  searchCachedSessionsByTitle,
  stampRemoteSearchResponse,
  type ConversationSearchOrigin,
} from './conversationSearchFanout';
import type { ConversationSearchResultItem } from '../../shared/conversationSearch';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import {
  enforceExplicitConversationSearchResponse,
  remoteConversationSearchRequest,
  type ConversationSearchResponse as SharedConversationSearchResponse,
  type ConversationSearchResultItem as SharedConversationSearchResultItem,
} from '@cindy/maker-shared/conversation-search';
import { SESSION_SOURCES, type SessionSource } from '../../shared/sessionSource';

/**
 * 跨端搜索契约的权威类型在 `@cindy/maker-shared/conversation-search`（上游把这份纯函数与
 * 类型收敛到了共享包）。本仓 renderer 侧的 `shared/conversationSearch.ts` 是带 Meka 旧值
 * 兼容（`workspaceKind: 'meka'`）与更窄 `source` 联合的历史副本，两者不能互相赋值。
 * 远端索引结果的边界在这里做一次**显式投影**（不用 `as` 糊类型）：
 *   - 上行：远端页按共享包类型调用 `enforceExplicitConversationSearchResponse`；
 *   - 下行：把共享包结果映射回 renderer 契约；`'meka'` 旧 kind 保持原值（WL-3.6），
 *     未知 `source`（旧宿主可能给任意字符串/null）按运行时注册表校验，非法值丢弃。
 */
const SESSION_SOURCE_SET: ReadonlySet<string> = new Set(SESSION_SOURCES);

function isSessionSource(value: string | null | undefined): value is SessionSource {
  return typeof value === 'string' && SESSION_SOURCE_SET.has(value);
}

function toLocalResultItem(
  item: SharedConversationSearchResultItem,
): ConversationSearchResultItem {
  return {
    ...item,
    session: {
      ...item.session,
      workspaceKind: item.session.workspaceKind,
      source: isSessionSource(item.session.source) ? item.session.source : undefined,
    },
  };
}

function toLocalConversationSearchResponse(
  response: SharedConversationSearchResponse,
): ConversationSearchResponse {
  return {
    ...(response.querySyntaxVersion != null
      ? { querySyntaxVersion: response.querySyntaxVersion }
      : {}),
    query: response.query,
    results: response.results.map(toLocalResultItem),
    vectorUsed: response.vectorUsed,
    vectorSkipReason: response.vectorSkipReason,
    poolCapped: response.poolCapped,
    ...(response.remoteResults
      ? { remoteResults: response.remoteResults.map(toLocalResultItem) }
      : {}),
  };
}

function wrap<T>(p: Promise<T>): Promise<T> {
  return p.catch((err: unknown) => {
    const ipcError = extractIpcError(err);
    if (ipcError) {
      throw new ApiError(ipcError.code, 0, ipcError.message);
    }
    if (err instanceof Error) {
      throw new ApiError('UNKNOWN', 0, err.message);
    }
    throw new ApiError('UNKNOWN', 0, String(err));
  });
}

export interface ConversationSearchFanoutDeps {
  origins: ConversationSearchOrigin[];
  searchLocal: (request: ConversationSearchRequest) => Promise<ConversationSearchResponse>;
  invokeRemote: (deviceId: string, channel: string, args: unknown[]) => Promise<unknown>;
  listCachedRemoteSessions: (deviceId: string) => Session[];
}

export async function searchConversationsAcrossOrigins(
  request: ConversationSearchRequest,
  deps: ConversationSearchFanoutDeps & {
    reuseRemoteResults?: ConversationSearchResultItem[];
  },
): Promise<ConversationSearchResponse> {
  const query = request.query.trim();
  if (!query) return emptyConversationSearchResponse('');
  const reuseRemote = deps.reuseRemoteResults != null;
  const origins = reuseRemote
    ? deps.origins.filter((origin) => origin.kind === 'local')
    : deps.origins;
  if (origins.length === 0 && !reuseRemote) return emptyConversationSearchResponse(query);

  const pages = await Promise.all(
    origins.map((origin) => searchOneOrigin(request, origin, deps)),
  );
  const present = pages.filter((page): page is ConversationSearchResponse => page !== null);
  if (reuseRemote) {
    if (origins.length > 0 && present.length === 0) {
      throw new ApiError('UNKNOWN', 0, 'conversation search failed');
    }
    present.push({
      query,
      results: deps.reuseRemoteResults ?? [],
      vectorUsed: false,
      vectorSkipReason: null,
      poolCapped: false,
    });
  }
  if (present.length === 0) {
    throw new ApiError('UNKNOWN', 0, 'conversation search failed');
  }
  const merged = mergeConversationSearchFanout(
    present,
    request.limit ?? 24,
    request.sortBy ?? 'relevance',
  );
  return {
    ...merged,
    remoteResults: remoteResultsFromFanoutPages(present),
  };
}

async function searchOneOrigin(
  request: ConversationSearchRequest,
  origin: ConversationSearchOrigin,
  deps: ConversationSearchFanoutDeps,
): Promise<ConversationSearchResponse | null> {
  const originRequest = requestForOrigin(request, origin);
  if (origin.kind === 'local') {
    try {
      return await deps.searchLocal(originRequest);
    } catch {
      return null;
    }
  }

  const searchMirror = () => searchCachedSessionsByTitle(
    deps.listCachedRemoteSessions(origin.deviceId),
    originRequest,
    origin.projectTasksOnly,
  );
  if (!origin.connected) {
    return finalizeRemoteResponse(
      searchMirror(),
      origin,
      originRequest,
    );
  }

  try {
    const remoteRequest = remoteConversationSearchRequest(originRequest);
    const response = await searchRemoteIndexed(origin.deviceId, remoteRequest, deps.invokeRemote);
    if (remoteIndexedSearchIgnoredWorkingDirs(response, origin.workingDirs)) {
      return finalizeRemoteResponse(
        await searchRemoteLegacyByTitle(origin, originRequest, deps),
        origin,
        originRequest,
      );
    }
    const page = finalizeRemoteResponse(response, origin, originRequest);
    // A host can fill its directory page with ordinary dialogues. Once that
    // happens we cannot prove later project results were absent.
    if (origin.projectTasksOnly && response.results.length >= (remoteRequest.limit ?? 24)
        && page.results.length < response.results.length) {
      return { ...page, poolCapped: true };
    }
    return page;
  } catch (error) {
    if (isDeviceLinkNotConnected(error)) {
      return finalizeRemoteResponse(
        searchMirror(),
        origin,
        originRequest,
      );
    }
    if (isChannelNotAllowed(error)) {
      return finalizeRemoteResponse(
        await searchRemoteLegacyByTitle(origin, originRequest, deps),
        origin,
        originRequest,
      );
    }
    return finalizeRemoteResponse(
      searchMirror(),
      origin,
      originRequest,
    );
  }
}

async function searchRemoteIndexed(
  deviceId: string,
  request: ConversationSearchRequest,
  invokeRemote: ConversationSearchFanoutDeps['invokeRemote'],
): Promise<ConversationSearchResponse> {
  const response = await invokeRemote(deviceId, 'local-db:conversations:search', [request]);
  // IPC 返回值是 unknown；远端页与共享包共用同一份线上契约，边界投到共享包类型后再做
  // 「旧宿主显式语法」收敛（上游唯一实现），最后投影回 renderer 契约（见上方注释）。
  const sharedResponse = response as SharedConversationSearchResponse;
  return toLocalConversationSearchResponse(
    enforceExplicitConversationSearchResponse(sharedResponse, request),
  );
}

async function searchRemoteLegacyByTitle(
  origin: Extract<ConversationSearchOrigin, { kind: 'remote' }>,
  request: ConversationSearchRequest,
  deps: ConversationSearchFanoutDeps,
): Promise<ConversationSearchResponse> {
  try {
    const sessions = await listRemoteSessions(origin.deviceId, request, deps.invokeRemote);
    return searchCachedSessionsByTitle(sessions, request, origin.projectTasksOnly);
  } catch {
    return searchCachedSessionsByTitle(deps.listCachedRemoteSessions(origin.deviceId), request, origin.projectTasksOnly);
  }
}

async function listRemoteSessions(
  deviceId: string,
  request: ConversationSearchRequest,
  invokeRemote: ConversationSearchFanoutDeps['invokeRemote'],
): Promise<Session[]> {
  const status =
    request.filters?.status === 'active' || request.filters?.status === 'archived'
      ? request.filters.status
      : 'all';
  return (await invokeRemote(deviceId, 'local-db:sessions:list', [
    LEGACY_REMOTE_SESSION_LIST_LIMIT,
    status,
  ])) as Session[];
}

function finalizeRemoteResponse(
  response: ConversationSearchResponse,
  origin: Extract<ConversationSearchOrigin, { kind: 'remote' }>,
  originRequest: ConversationSearchRequest,
): ConversationSearchResponse {
  return filterResultsByRequestFilters(
    stampRemoteSearchResponse(response, {
      deviceId: origin.deviceId,
      deviceName: origin.deviceName,
    }),
    originRequest,
    origin.projectTasksOnly,
  );
}

function isChannelNotAllowed(error: unknown): boolean {
  const code = extractIpcError(error)?.code ?? (error instanceof ApiError ? error.code : null);
  if (code === 'DEVICE_LINK_CHANNEL_NOT_ALLOWED') return true;
  return error instanceof Error && /CHANNEL_NOT_ALLOWED/.test(error.message);
}

function isDeviceLinkNotConnected(error: unknown): boolean {
  const code = extractIpcError(error)?.code ?? (error instanceof ApiError ? error.code : null);
  return code === 'DEVICE_LINK_NOT_CONNECTED';
}

export function searchConversations(
  request: ConversationSearchRequest,
  options?: {
    origins?: ConversationSearchOrigin[];
    reuseRemoteResults?: ConversationSearchResultItem[];
  },
): Promise<ConversationSearchResponse> {
  return searchConversationsAcrossOrigins(request, {
    origins: options?.origins ?? [
      {
        kind: 'local',
        sessionIds: request.filters?.sessionIds ?? null,
        workingDirs: request.filters?.workingDirs ?? null,
      },
    ],
    reuseRemoteResults: options?.reuseRemoteResults,
    searchLocal: (next) => wrap(window.electronAPI.localDb.conversations.search(next)),
    invokeRemote: (deviceId, channel, args) =>
      window.electronAPI.deviceLink.invoke(deviceId, channel, args),
    listCachedRemoteSessions: (deviceId) =>
      remoteProjectsStore
        .getVisibleMergedRemoteSessions()
        .filter((session) => session.deviceLinkDeviceId === deviceId),
  });
}
