/**
 * 「远程工作区 › 远程连接」左栏：服务器管理。
 *
 * ## 它是什么
 *
 * 针对工作区里的 `saga2_server` 检出：构建、启动/停止、查看端口与编译信息、修改启动配置、
 * 把 `127.0.0.1:<agentPort>` 写进 Unity 工程的 `SERVER_CONFIG.txt`。
 *
 * ## 数据与动作边界
 *
 * - 数据全部来自 `useWorkspaceServer`（main → PSB → 客户端）；组件不拼路径、不读 PSB 数据。
 * - 构建 / 启停 / 配置 / 写 Unity 地址共用 `useMekaExecutionTask`；启动在日志窗口显示进度与结果。操作中
 *   2 秒轮询进度，空闲 30 秒刷新状态。
 * - 读状态失败只 toast + 保留上一份状态；面板内不摆临时错误条（用户 2026-11-27 口径：
 *   临时提示不占布局）。只有持久状态与表单校验留在页面里。
 * - stale / 旧 PSB / 非 saga2_server 工作区走统一空态；未占用仍允许点写动作，由
 *   `occupyRequired` 路径弹「确认 → 占用 → 只重试一次」。
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FileText, Play, RefreshCw, Server, Settings2, Square, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { Tip } from '@/components/ui/tooltip';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { formatSessionDuration } from '@/lib/sessionDurationFormat';
import { cn } from '@/lib/utils';

import {
  psbAdminContextCanOperate,
  psbAdminContextIsStale,
  type PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import { PSB_WORKSPACE_SERVER_LIMITS } from '../../../../shared/psb-workspace-server';
import { mekaExecutionLogText, type MekaExecutionTaskReport, type MekaExecutionTaskResult } from '../operations/useMekaExecutionTask';
import { AdminEmptyState } from './AdminEmptyState';
import { MekaWorkspaceServerLogsDialog, type MekaWorkspaceServerStartProgress } from './MekaWorkspaceServerLogsDialog';
import type {
  WorkspaceServerConfigInput,
  WorkspaceServerState,
  WorkspaceServerStatus,
} from './psbWorkspaceServer';
import { useWorkspaceServer, type WorkspaceServerHook } from './useWorkspaceServer';

const EMPTY_VALUE = '—';

const STATUS_LABEL_KEYS: Record<WorkspaceServerState, string> = {
  'not-configured': 'remoteWorkspace.server.statusNotConfigured',
  stopped: 'remoteWorkspace.server.statusStopped',
  starting: 'remoteWorkspace.server.statusStarting',
  running: 'remoteWorkspace.server.statusRunning',
  stopping: 'remoteWorkspace.server.statusStopping',
  building: 'remoteWorkspace.server.statusBuilding',
  failed: 'remoteWorkspace.server.statusFailed',
  unsupported: 'remoteWorkspace.server.statusUnsupported',
};

function useNowTicker(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return now;
}

/** 文言版 locale 不是有效 BCP-47 日历标识，Intl 统一退到对应的现代中文。 */
function intlLocale(locale: string): string {
  if (locale === 'zh-Hant-x-lzh') return 'zh-Hant';
  if (locale === 'zh-Hans-x-lzh') return 'zh-Hans';
  return locale;
}

function formatTimestamp(value: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(intlLocale(locale), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return new Date(value).toISOString();
  }
}

interface ConfigFormState {
  /** 远端事实：只读展示；无 config 时留空，由远端自动分配。 */
  agentPort: string;
  /** 用户显式覆盖的 `host:port`；留空沿用远端 config。 */
  redisAddress: string;
  /** 相对工作区的表格路径；留空使用 saga2_server 默认配置。 */
  datapath: string;
}

function workspaceRootOf(state: WorkspaceServerStatus | null): string | null {
  const checkout = state?.checkout;
  if (!checkout?.path) return null;
  const rel = checkout.relPath.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '');
  if (!rel) return checkout.path;
  const normalized = checkout.path.replace(/\\/gu, '/');
  const marker = `/${rel}`;
  return normalized.endsWith(marker) ? normalized.slice(0, -marker.length) : null;
}

function relativeDatapath(state: WorkspaceServerStatus | null): string {
  const datapath = state?.config?.datapath;
  const root = workspaceRootOf(state);
  if (!datapath || !root) return datapath ?? '';
  const normalized = datapath.replace(/\\/gu, '/');
  const normalizedRoot = root.replace(/\\/gu, '/').replace(/\/+$/u, '');
  return normalized.startsWith(`${normalizedRoot}/`)
    ? normalized.slice(normalizedRoot.length + 1)
    : datapath;
}

function initialForm(state: WorkspaceServerStatus | null): ConfigFormState {
  const config = state?.config;
  return {
    agentPort: config ? String(config.agentPort) : '',
    redisAddress: config ? `${config.redis.host}:${config.redis.port}` : '',
    datapath: relativeDatapath(state),
  };
}

function parsePort(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{1,5}$/u.test(trimmed)) return null;
  const port = Number(trimmed);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
}

function parseRedisAddress(value: string): { readonly host: string; readonly port: number } | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const separator = trimmed.lastIndexOf(':');
  if (separator <= 0) return null;
  const host = trimmed.slice(0, separator).trim();
  const port = parsePort(trimmed.slice(separator + 1));
  if (!host || port === null) return null;
  return { host, port };
}

function Fact({
  label,
  value,
  title,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly title?: string;
  readonly testId?: string;
}) {
  return (
    <div className="min-w-0 border-b border-[var(--border-default)] px-1 pb-2">
      <dt className="text-11 text-[var(--text-secondary)]">{label}</dt>
      <dd
        data-testid={testId}
        title={title}
        className="mt-0.5 min-w-0 break-words text-13 font-medium tabular-nums text-[var(--text-primary)]"
      >
        {value}
      </dd>
    </div>
  );
}

export interface RemoteWorkspaceAdminServerProps {
  readonly context: PsbWorkspaceAdminContext;
  readonly visible: boolean;
  /** 远程连接顶部右栏：只显示状态 / 端口 / Unity 与「详情」浮层，事实不铺满顶部。 */
  readonly compact?: boolean;
}

interface RemoteWorkspaceAdminServerViewProps extends RemoteWorkspaceAdminServerProps {
  readonly server: WorkspaceServerHook;
}

/** 独立入口：自己创建服务器状态 hook（测试 / 其它页面复用）。 */
export function RemoteWorkspaceAdminServer(props: RemoteWorkspaceAdminServerProps) {
  const server = useWorkspaceServer({
    context: props.context,
    visible: props.visible && !psbAdminContextIsStale(props.context),
  });
  return <RemoteWorkspaceAdminServerView {...props} server={server} />;
}

/** 远程连接三栏：由父级共享同一份服务器 hook，客户端地址切换和服务器面板不各读一份。 */
export function RemoteWorkspaceAdminServerView({
  context,
  compact = false,
  server,
  visible,
}: RemoteWorkspaceAdminServerViewProps) {
  const { t, i18n } = useTranslation();
  // stale 时页面只显示降级空态；父级已把 visible 关掉时这里不再重复读。
  const stale = psbAdminContextIsStale(context);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ConfigFormState>(() => initialForm(server.status));
  const [attemptedSave, setAttemptedSave] = useState(false);
  const previousWorkspaceId = useRef(context.workspaceId);
  const mekaOwner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const mekaLogsScope = JSON.stringify([context.workspaceId, mekaOwner.dataOwnerId, mekaOwner.generation]);
  const [mekaLogsOpen, setMekaLogsOpen] = useState<{ scope: string; opener: HTMLButtonElement }>();
  const [mekaStartProgress, setMekaStartProgress] = useState<MekaWorkspaceServerStartProgress & { scope: string }>();
  const mekaLogsButton = useRef<HTMLButtonElement>(null);
  const mekaStartInFlight = useRef<string | null>(null);

  // 父级虽已用 key 重挂，这里仍兜底：直接复用组件（测试 / 其他入口）切工作区时，
  // 未保存的 A 配置、编辑态与校验错误都不能带到 B。
  useEffect(() => {
    if (previousWorkspaceId.current === context.workspaceId) return;
    previousWorkspaceId.current = context.workspaceId;
    setEditing(false);
    setAttemptedSave(false);
    setForm(initialForm(null));
  }, [context.workspaceId]);

  const status = server.status;
  const state = status?.state ?? 'not-configured';
  const canOperate = psbAdminContextCanOperate(context) && !stale;
  const busy = server.busy;
  const running = state === 'running';
  const starting = state === 'starting';
  const stopping = state === 'stopping';
  const building = state === 'building';
  const configurable = state === 'stopped' || state === 'not-configured';
  const hasConfig = status?.config !== null && status?.config !== undefined;
  const now = useNowTicker(running && Boolean(status?.runtime?.startedAt));

  const statusLabel = t(STATUS_LABEL_KEYS[state]);
  const head = status?.checkout?.head ?? status?.build?.head ?? EMPTY_VALUE;
  const port = hasConfig
    ? String(status?.config?.agentPort ?? '')
    : t('remoteWorkspace.server.notConfigured');
  const redis =
    hasConfig && status?.config
      ? `${status.config.redis.host}:${status.config.redis.port}`
      : t('remoteWorkspace.server.notConfigured');
  const datapath = status?.config?.datapath ?? t('remoteWorkspace.server.notConfigured');
  const buildTimeSource = status?.build?.buildTime
    ? Date.parse(status.build.buildTime)
    : status?.build?.finishedAt;
  const buildTime = Number.isFinite(buildTimeSource)
    ? formatTimestamp(buildTimeSource as number, i18n.language)
    : status?.build?.buildTime
      ? status.build.buildTime
      : building
        ? t('remoteWorkspace.server.statusBuilding')
        : EMPTY_VALUE;
  const buildStateLabel =
    status?.build?.state === 'failed'
      ? t('remoteWorkspace.server.statusFailed')
      : status?.build?.state === 'building'
        ? t('remoteWorkspace.server.statusBuilding')
        : null;
  const buildTimeValue = buildStateLabel ? `${buildStateLabel} · ${buildTime}` : buildTime;
  const buildFailureDetail =
    status?.build?.state === 'failed' && status.build.logTail.length > 0
      ? status.build.logTail.join('\n')
      : undefined;
  const uptime = status?.runtime?.startedAt
    ? formatSessionDuration(Math.max(0, now - status.runtime.startedAt), t, {
        minimumSeconds: 0,
        alwaysShowRemainder: true,
        padRemainder: true,
      })
    : status?.runtime?.uptimeMs !== null && status?.runtime?.uptimeMs !== undefined
      ? formatSessionDuration(status.runtime.uptimeMs, t, {
          minimumSeconds: 0,
          alwaysShowRemainder: true,
          padRemainder: true,
        })
      : EMPTY_VALUE;
  const unityValue =
    status?.unity?.value ??
    (status?.unity ? t('remoteWorkspace.server.notConfigured') : EMPTY_VALUE);
  const unityAddress = hasConfig && status?.config ? `127.0.0.1:${status.config.agentPort}` : null;
  const serverAddress = unityAddress ?? EMPTY_VALUE;
  const configFolder = status?.config?.datapath
    ? (status.config.datapath.split(/[\\/]/u).filter(Boolean).at(-1) ?? datapath)
    : t('remoteWorkspace.server.notConfigured');

  const portError =
    attemptedSave && !!status?.config && parsePort(form.agentPort) === null
      ? t('remoteWorkspace.server.validationPort')
      : undefined;
  const redisAddressError =
    attemptedSave &&
    form.redisAddress.trim() !== '' &&
    parseRedisAddress(form.redisAddress) === null
      ? t('remoteWorkspace.server.validationRedisHost')
      : undefined;
  const formInvalid = Boolean(portError || redisAddressError);

  const staleHint = useMemo(
    () => (stale ? t('remoteWorkspace.server.staleHint') : null),
    [stale, t],
  );
  const unoccupiedHint = useMemo(
    () =>
      !context.occupancy.occupied || !context.occupancy.byMe
        ? t('remoteWorkspace.server.unoccupiedHint')
        : null,
    [context.occupancy.byMe, context.occupancy.occupied, t],
  );

  // `failed` 也是「没有在跑」：允许直接重试启动；启动时按需补构建，不单独放构建按钮。
  const buildDisabled = !canOperate || busy || !status || starting || stopping || building;
  // not-configured 也允许启动：远端 start/read 会分配默认配置；缺 config 不再要求先保存。
  const startDisabled =
    !canOperate ||
    busy ||
    status?.supported === false ||
    (state !== 'stopped' && state !== 'failed' && state !== 'not-configured');
  const stopDisabled = !canOperate || busy || (!running && !starting);
  const configureDisabled = !canOperate || busy || !configurable;
  const unityDisabled = !canOperate || busy || !hasConfig || !status?.unity;

  const openMekaLogs = (opener: HTMLButtonElement) => {
    setMekaLogsOpen({ scope: mekaLogsScope, opener });
  };

  const writeUnityAddress = async () => {
    if (!unityAddress) return;
    const result = await server.runAction('set-unity-address', { address: unityAddress });
    if (result?.outcome === 'succeeded') {
      toast.success(
        t('remoteWorkspace.server.unityWritten', {
          path: status?.unity?.configPath ?? t('remoteWorkspace.server.notAvailable'),
          value: unityAddress,
        }),
      );
    }
  };

  const startWithMekaLogs = async (opener: HTMLButtonElement) => {
    if (!visible || startDisabled || mekaStartInFlight.current === mekaLogsScope) return;
    mekaStartInFlight.current = mekaLogsScope;
    openMekaLogs(opener);
    const buildState = status?.build;
    // 没有远端 config 时不先在 Cindy 端拼构建：start 会由远端 ensure 默认配置并启动。
    const needsBuild =
      compact &&
      !!status?.config &&
      (!buildState ||
        buildState.state !== 'succeeded' ||
        (!!buildState.head &&
          !!status?.checkout?.head &&
          buildState.head !== status.checkout.head));
    const requestedAction = t(needsBuild ? 'remoteWorkspace.server.actionBuild' : 'remoteWorkspace.server.actionStart');
    setMekaStartProgress({
      scope: mekaLogsScope,
      message: t('remoteWorkspace.server.operationRequested', { action: requestedAction }),
      lines: [],
    });
    const updateMekaProgress = (
      update: (current: MekaWorkspaceServerStartProgress) => MekaWorkspaceServerStartProgress,
    ) => {
      if (!isDataOwnerGenerationCurrent(mekaOwner)) return;
      setMekaStartProgress((current) => current?.scope === mekaLogsScope
        ? { ...update(current), scope: mekaLogsScope }
        : current);
    };
    const mekaReport = ({ message, progress, log }: MekaExecutionTaskReport) => {
      const line = log ? mekaExecutionLogText(log) : '';
      updateMekaProgress((current) => ({
        ...current,
        message: message ?? current.message,
        progress: progress ?? current.progress,
        lines: line ? [...current.lines.slice(1 - PSB_WORKSPACE_SERVER_LIMITS.maxProgressEvents), line] : current.lines,
      }));
    };
    let result: MekaExecutionTaskResult | undefined;
    try {
      if (needsBuild) result = await server.runAction('build', { mekaReport });
      if (!needsBuild || result?.outcome === 'succeeded') {
        if (needsBuild) updateMekaProgress((current) => ({ ...current, progress: undefined }));
        result = await server.runAction('start', { mekaReport });
      }
      updateMekaProgress((current) => ({
        ...current,
        message: result?.message ?? t('remoteWorkspace.server.operationUnknown'),
        outcome: result?.outcome ?? 'unknown',
      }));
    } finally {
      if (mekaStartInFlight.current === mekaLogsScope) mekaStartInFlight.current = null;
    }
  };

  const openConfig = () => {
    setForm(initialForm(status));
    setAttemptedSave(false);
    setEditing(true);
  };
  const closeConfig = () => {
    setEditing(false);
    setAttemptedSave(false);
  };
  const saveConfig = async () => {
    setAttemptedSave(true);
    const currentConfig = status?.config;
    if (!currentConfig) return;
    // 端口只读，保存沿用远端事实，不由 Cindy 造默认。
    const agentPort = currentConfig.agentPort;
    const explicitRedis = parseRedisAddress(form.redisAddress);
    if (form.redisAddress.trim() !== '' && explicitRedis === null) return;
    const redis = explicitRedis ?? {
      host: currentConfig.redis.host,
      port: currentConfig.redis.port,
    };
    const datapathInput = form.datapath.trim().replace(/^[/\\]+/u, '');
    const workspaceRoot = workspaceRootOf(status);
    const datapath =
      datapathInput === ''
        ? null
        : workspaceRoot
          ? `${workspaceRoot.replace(/[/\\]+$/u, '')}/${datapathInput}`
          : datapathInput;
    const config: WorkspaceServerConfigInput = {
      agentPort,
      redis: {
        host: redis.host,
        port: redis.port,
        // Redis 密码界面已移除；空串明确表示保留现有密码，不误清。
        password: '',
      },
      datapath,
      group: currentConfig.group,
    };
    const result = await server.runAction('configure', { config });
    if (result?.outcome === 'succeeded') {
      setEditing(false);
      setAttemptedSave(false);
      toast.success(t('remoteWorkspace.server.configSaved'));
    }
  };

  if (stale) {
    return (
      <AdminEmptyState
        testId="remote-workspace-admin-server-stale"
        icon={TriangleAlert}
        title={t('remoteWorkspace.server.emptyStaleTitle')}
        hint={staleHint ?? undefined}
      />
    );
  }

  if (!server.bridgeAvailable || server.readState === 'unavailable') {
    return (
      <AdminEmptyState
        testId="remote-workspace-admin-server-unavailable"
        icon={Server}
        title={t('remoteWorkspace.server.emptyUnavailableTitle')}
        hint={t('remoteWorkspace.server.emptyUnavailableHint')}
      />
    );
  }

  if (server.readState === 'unsupported' || (status && !status.supported)) {
    // 有状态对象 = 工作区/客户端明确说「这个工作区没有服务器」；没有状态对象 = 旧 PSB/旧 preload
    // 根本不支持服务器管理。两句话不能共用，否则会把「升级客户端」说成「去建 saga2_server 检出」。
    const unsupportedByWorkspace = status !== null && !status.supported;
    return (
      <AdminEmptyState
        testId="remote-workspace-admin-server-unsupported"
        icon={Server}
        title={t(
          unsupportedByWorkspace
            ? 'remoteWorkspace.server.emptyUnsupportedTitle'
            : 'remoteWorkspace.server.emptyUnavailableTitle',
        )}
        hint={
          status?.reasonZh ??
          t(
            unsupportedByWorkspace
              ? 'remoteWorkspace.server.emptyUnsupportedHint'
              : 'remoteWorkspace.server.emptyUnavailableHint',
          )
        }
      />
    );
  }

  if (server.readState === 'loading' && !status) {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 text-[var(--text-secondary)]">
        <Spinner size={16} />
        <p className="text-12 leading-[1.667]">{t('remoteWorkspace.server.statusLoading')}</p>
      </div>
    );
  }

  if (server.readState === 'failed' && !status) {
    return (
      <AdminEmptyState
        testId="remote-workspace-admin-server-failed"
        icon={TriangleAlert}
        tone="failed"
        title={t('remoteWorkspace.server.emptyLoadFailedTitle')}
        hint={server.readErrorZh ?? t('remoteWorkspace.server.emptyLoadFailedHint')}
        action={
          <Button
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            onClick={() => void server.refresh()}
          >
            <RefreshCw size={13} aria-hidden />
            {t('remoteWorkspace.server.actionRefresh')}
          </Button>
        }
      />
    );
  }

  if (!status) {
    return (
      <AdminEmptyState
        testId="remote-workspace-admin-server-failed"
        icon={TriangleAlert}
        tone="failed"
        title={t('remoteWorkspace.server.emptyLoadFailedTitle')}
        hint={server.readErrorZh ?? t('remoteWorkspace.server.emptyLoadFailedHint')}
        action={
          <Button
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            onClick={() => void server.refresh()}
          >
            <RefreshCw size={13} aria-hidden />
            {t('remoteWorkspace.server.actionRefresh')}
          </Button>
        }
      />
    );
  }

  const facts = (
    <dl
      data-testid="remote-workspace-admin-server-facts"
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-x-5 gap-y-4"
    >
      <Fact
        label={t('remoteWorkspace.server.factState')}
        value={statusLabel}
        testId="remote-workspace-admin-server-fact-state"
      />
      <Fact
        label={t('remoteWorkspace.server.factPort')}
        value={port}
        testId="remote-workspace-admin-server-fact-port"
      />
      <Fact
        label={t('remoteWorkspace.server.factHead')}
        value={head}
        testId="remote-workspace-admin-server-fact-head"
      />
      <Fact
        label={t('remoteWorkspace.server.factBuildTime')}
        value={buildTimeValue}
        title={buildFailureDetail}
        testId="remote-workspace-admin-server-fact-build-time"
      />
      <Fact
        label={t('remoteWorkspace.server.factUptime')}
        value={uptime}
        testId="remote-workspace-admin-server-fact-uptime"
      />
      <Fact
        label={t('remoteWorkspace.server.factRedis')}
        value={redis}
        testId="remote-workspace-admin-server-fact-redis"
      />
      <Fact
        label={t('remoteWorkspace.server.factDatapath')}
        value={datapath}
        title={status.config?.datapath ?? undefined}
        testId="remote-workspace-admin-server-fact-datapath"
      />
      <Fact
        label={t('remoteWorkspace.server.factUnity')}
        value={unityValue}
        title={status.unity?.configPath}
        testId="remote-workspace-admin-server-fact-unity"
      />
    </dl>
  );

  return (
    <div
      data-testid="remote-workspace-admin-server"
      data-server-state={state}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div
        role="group"
        aria-label={t('remoteWorkspace.server.title')}
        className={cn(
          'flex shrink-0 items-center gap-x-1 border-b border-[var(--border-default)] px-2',
          compact ? 'min-h-9 flex-wrap whitespace-nowrap py-1.5' : 'h-9 flex-nowrap overflow-hidden',
        )}
      >
        {!compact ? (
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            data-testid="remote-workspace-admin-server-build"
            disabled={buildDisabled}
            onClick={() => void server.runAction('build')}
          >
            {t('remoteWorkspace.server.actionBuild')}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          compact
          variant="secondary"
          tone="quiet"
          data-testid="remote-workspace-admin-server-start-stop"
          className={compact ? 'px-1 text-10' : undefined}
          disabled={running || starting || stopping ? stopDisabled : startDisabled}
          onClick={(event) => {
            if (running || starting) void server.runAction('stop');
            else void startWithMekaLogs(event.currentTarget);
          }}
        >
          {running || starting ? (
            <Square size={compact ? 10 : 13} aria-hidden />
          ) : (
            <Play size={compact ? 10 : 13} aria-hidden />
          )}
          {running || starting
            ? t('remoteWorkspace.server.actionStop')
            : t('remoteWorkspace.server.actionStart')}
        </Button>
        <Button
          ref={mekaLogsButton}
          type="button"
          size="xs"
          compact
          variant="secondary"
          tone="quiet"
          className={compact ? 'px-1 text-10' : undefined}
          onClick={(event) => openMekaLogs(event.currentTarget)}
        >
          <FileText size={compact ? 10 : 13} aria-hidden />
          {t('remoteWorkspace.server.mekaLogs.action')}
        </Button>
        <Tip
          text={
            !configurable
              ? t('remoteWorkspace.server.configRequiresStop')
              : t('remoteWorkspace.server.actionConfigure')
          }
          side="bottom"
        >
          <span className="inline-flex">
            <Button
              type="button"
              size="xs"
              compact
              variant="secondary"
              tone="quiet"
              data-testid="remote-workspace-admin-server-configure"
              className={compact ? 'px-1 text-10' : undefined}
              aria-pressed={editing}
              disabled={configureDisabled}
              onClick={() => (editing ? closeConfig() : openConfig())}
            >
              <Settings2 size={compact ? 10 : 13} aria-hidden />
              {t('remoteWorkspace.server.actionConfigure')}
            </Button>
          </span>
        </Tip>
        {!compact ? (
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            data-testid="remote-workspace-admin-server-unity"
            disabled={unityDisabled}
            onClick={() => void writeUnityAddress()}
          >
            {t('remoteWorkspace.server.actionWriteUnity')}
          </Button>
        ) : null}
        {compact ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="xs"
                compact
                variant="secondary"
                tone="quiet"
                className="px-1 text-10"
              >
                {t('remoteWorkspace.session.details')}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              side="bottom"
              className="max-h-[70vh] w-[min(420px,calc(100vw-32px))] overflow-y-auto"
            >
              {facts}
            </PopoverContent>
          </Popover>
        ) : null}
        <div className={cn('ml-auto flex min-w-0 items-center gap-1.5', compact && 'max-w-full shrink-0')}>
          {/* 持久状态：状态词 + 需要占用/降级说明；临时错误一律 toast。 */}
          <span
            data-testid="remote-workspace-admin-server-status"
            role="status"
            aria-live="polite"
            className="min-w-0 truncate text-11 text-[var(--text-secondary)]"
            title={statusLabel}
          >
            {statusLabel}
          </span>
          {!compact && unoccupiedHint ? (
            <span
              className="max-w-[220px] truncate text-11 text-[var(--text-tertiary)]"
              title={unoccupiedHint}
            >
              {unoccupiedHint}
            </span>
          ) : null}
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            className={compact ? 'size-6 p-0' : undefined}
            aria-label={t('remoteWorkspace.server.actionRefresh')}
            data-testid="remote-workspace-admin-server-refresh"
            disabled={busy}
            onClick={() => void server.refresh()}
          >
            <RefreshCw size={13} aria-hidden />
          </Button>
        </div>
      </div>
      {server.dialog}
      {visible && mekaLogsOpen?.scope === mekaLogsScope ? (
        <MekaWorkspaceServerLogsDialog
          workspaceId={context.workspaceId}
          mekaOccupancyRevision={server.mekaOccupancyRevision}
          mekaLegacyProcessNames={status.runtime?.services.map(({ name }) => name) ?? []}
          operation={mekaStartProgress?.scope === mekaLogsScope ? mekaStartProgress : undefined}
          onClose={() => setMekaLogsOpen(undefined)}
          restoreFocusTarget={() => {
            if (!isDataOwnerGenerationCurrent(mekaOwner) || previousWorkspaceId.current !== context.workspaceId) return null;
            const { opener } = mekaLogsOpen;
            return opener.isConnected && !opener.disabled ? opener : mekaLogsButton.current;
          }}
        />
      ) : null}
      <div className={compact ? 'p-2.5' : 'min-h-0 flex-1 overflow-y-auto p-2.5'}>
        {compact ? (
          <div data-testid="remote-workspace-admin-server-facts-compact" className="space-y-2">
            <div className="grid grid-cols-2 gap-2 [&>div]:border-b-0 [@container(max-width:560px)]:grid-cols-1">
              <Fact
                label={t('remoteWorkspace.admin.factServerAddress')}
                value={serverAddress}
                testId="remote-workspace-admin-server-fact-address"
              />
              <Fact
                label={t('remoteWorkspace.server.factState')}
                value={statusLabel}
                testId="remote-workspace-admin-server-fact-state"
              />
              <Fact
                label={t('remoteWorkspace.server.factBuildTime')}
                value={buildTimeValue}
                title={buildFailureDetail}
                testId="remote-workspace-admin-server-fact-build-time"
              />
              <Fact
                label={t('remoteWorkspace.admin.factConfigFolder')}
                value={configFolder}
                title={status.config?.datapath ?? undefined}
                testId="remote-workspace-admin-server-fact-config-folder"
              />
            </div>
          </div>
        ) : (
          facts
        )}

        {editing ? (
          <section
            data-testid="remote-workspace-admin-server-config-form"
            aria-label={t('remoteWorkspace.server.actionConfigure')}
            role={compact ? 'dialog' : undefined}
            aria-modal={compact ? true : undefined}
            className={
              compact
                ? 'fixed inset-0 z-[100] m-auto h-fit max-h-[85vh] w-[min(560px,calc(100vw-32px))] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4 shadow-[shadow:var(--shadow-menu)]'
                : 'mt-5 border-t border-[var(--border-default)] pt-4'
            }
          >
            <h3 className="text-13 font-medium text-[var(--text-primary)]">
              {t('remoteWorkspace.server.actionConfigure')}
            </h3>
            <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
              <FormField
                label={t('remoteWorkspace.server.fieldAgentPort')}
                hint={t('remoteWorkspace.server.fieldAgentPortReadonlyHint')}
                error={portError}
              >
                {(control) => (
                  <Input
                    {...control}
                    value={form.agentPort}
                    onChange={() => undefined}
                    readOnly
                    placeholder={
                      status?.config
                        ? undefined
                        : t('remoteWorkspace.server.fieldAgentPortReadonlyHint')
                    }
                    inputMode="numeric"
                    size="sm"
                  />
                )}
              </FormField>
              <FormField
                label={t('remoteWorkspace.server.fieldRedisAddress')}
                hint={t('remoteWorkspace.server.fieldRedisAddressHint')}
                error={redisAddressError}
              >
                {(control) => (
                  <Input
                    {...control}
                    value={form.redisAddress}
                    onChange={(value) =>
                      setForm((current) => ({ ...current, redisAddress: value }))
                    }
                    placeholder={
                      status?.config ? undefined : t('remoteWorkspace.server.fieldRedisAddressHint')
                    }
                    size="sm"
                  />
                )}
              </FormField>
              <FormField
                label={t('remoteWorkspace.server.fieldDatapath')}
                hint={t('remoteWorkspace.server.fieldDatapathRelativeHint')}
              >
                {(control) => (
                  <Input
                    {...control}
                    value={form.datapath}
                    onChange={(value) => setForm((current) => ({ ...current, datapath: value }))}
                    size="sm"
                  />
                )}
              </FormField>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="xs"
                compact
                variant="secondary"
                tone="quiet"
                onClick={closeConfig}
              >
                {t('remoteWorkspace.server.actionCancelConfig')}
              </Button>
              <Button
                type="button"
                size="xs"
                compact
                variant="primary"
                loading={busy}
                allowWhileLoading
                disabled={!canOperate || busy || !configurable || !status?.config}
                onClick={() => void saveConfig()}
              >
                {t('remoteWorkspace.server.actionSaveConfig')}
              </Button>
            </div>
            {formInvalid ? (
              <p className="mt-2 text-12 text-[var(--error-fg)]" role="alert">
                {portError ?? redisAddressError}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
