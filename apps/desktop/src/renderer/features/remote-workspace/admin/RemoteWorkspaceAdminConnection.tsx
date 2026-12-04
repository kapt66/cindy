/**
 * 「远程工作区 › 远程连接」分类的页面主体：上下分栏（顶部服务器管理 + 客户端/串流控制，底部串流画面）。
 *
 * 数据全部来自**工作区级**桥（`psbWorkspaceAdminBridge.ts`，契约正本
 * `shared/psb-workspace-admin.ts`）：
 *   - 工作区信息（客户端 / 工作区 / 目录 / 占用 / 桌面会话）来自 `adminContext` 的宿主；
 *   - 启动 / 停止 / 状态按 `workspaceId` 操作；主进程走 PSB 的**工作区级服务接口**
 *     `stream/subscribe` 拿**桌面访问会话** id 订阅串流（**不建 Agent 会话**；旧 PSB 才过渡
 *     回退到内部会话），用户任务是否结束、是否还存在都不影响这里的按钮。
 *
 * ## 结构（2026-11-26 独立审查 r4 收口）
 *
 * 组件只负责**渲染与接线**，状态机 / HUD / 全屏分别由三个 hook 持有：
 *
 *   - `useAdminStreamSession`：显式联合状态（idle / starting / connecting / waiting-frame /
 *     streaming / stopping / error）、事件订阅、启动 / 停止、自动重试、可见性释放、跨窗口
 *     收敛与卸载令牌；
 *   - `useStreamHud`：「串流信息」HUD 的开关与最近 1s 采样；
 *   - `useFullscreen`：全屏状态与切换（浏览器是唯一事实）。
 *
 * 画面里的本地 UI（详情浮层 / HUD / 全屏退出按钮）与输入 / 光标两个既有 hook 不变。
 *
 * ## 布局
 *
 * 1. 上下分栏：顶部左半是客户端控制菜单（客户端/工作区信息 + 启动/停止/详情），右半由页面
 *    注入 `leading`（服务器控制菜单）；顶部下面单独一整行是串流控制菜单（串流信息 / 只读状态 /
 *    状态文案 / 全屏）；底部是占满剩余高度的画面。
 * 2. 画面：`flex-1 min-h-0` 的 canvas 容器，等比铺满、容器自己 `overflow-hidden`，不产生第二层
 *    滚动条；未启动 / 等待时在画面上叠可聚焦的空态说明。
 *
 * **临时提示一律不占布局**（2026-11-27 用户口径：「不要有临时提示信息固定存在并影响布局」）：
 * 启动过程和失败原因在执行窗口内；观看中的串流错误 / 停止失败 / 被 PSB 关闭的原因经全局 toast（
 * `@/lib/toast`，`ToastContainer` 绝对定位、自动消失）呈现，**不再**在控制条下方渲染
 * `border-b` + `shrink-0` 的内联条。布局里只保留**持久状态**：控制条上的「串流未启动 /
 * 正在启动桌面访问… / 已连接等待画面 / 串流中」、详情浮层字段与画面本身。
 *
 * **详情是浮层，不占布局**：点「详情」在按钮下方弹 Popover（分辨率 / 编码 / 帧率 / 最近
 * 错误 / `reasonCode` / `desktopSession`），Esc、点外部或再点按钮关闭；打开与关闭都不改变
 * 控制条高度、不让画面位移。
 *
 * **串流信息**：控制条里的「串流信息」开关打开后，画面右上角浮出性能 HUD（半透明深色
 * chrome，可关闭）：分辨率、编码/解码器、最近 1s FPS、最近 1s 码率、解码耗时 avg/p95、丢帧、
 * 解码队列、连接状态。数据来自本端收到的帧数/字节数 + `psbStreamPlayer` 的解码统计；没有 /
 * 读不到的字段显示「—」，不编造。HUD 是浮层，不改变布局。
 *
 * **全屏是极简模式**：进入全屏后页面 chrome 全部由原生全屏隐藏，画面里只保留右下角一个全屏
 * 切换图标按钮（带 Tip / Esc 提示），Esc 或按钮退出；控制条只存在于非全屏。已开启的「串流
 * 信息」HUD 在全屏下仍显示在右上角。全屏与工作区可用性绑定，不依赖会话状态。
 *
 * **进入页面不自动启动**（2026-11-26 用户口径）：不再因为远端 `desktopSession:running` /
 * `status.active` 自动 `adminStreamStart`，一律由用户点「启动」明确开始；页面进入时保持
 * 「串流未启动」空占位（HUD 字段为「—」）。**只有页签不可见 / 关闭 / 切工作区时才自动释放**
 * 观看名额（先补释放键鼠；PSB 每工作区观看名额有限，见产品正本 §2.4、工程契约 §5）；切到
 * 版本控制 / 设置分类**不释放**（面板保活，回来仍是同一场串流）。
 *
 * **「工作区访问没在运行」给可行动 toast，不是「操作失败」，也不占布局**：PSB 0.1.180 的订阅
 * 409 带 `details.code='NO_RUNNING_SESSION'` + `details.state`；main 按状态翻成三条 IPC 码
 * （`PSB_NO_RUNNING_SESSION_IPC_CODES`），本组件据此显示：
 *   - `none` / `stopped` / `failed`：toast 说明「请先在 PSB 网页该工作区的『远程控制』启动访问」，
 *     并把「在网页启动访问」作为 toast 上的动作按钮（复用 `openWebWorkspace`，main 解析
 *     `webUrl` 后系统浏览器打开）；
 *   - `starting`：说明访问正在启动（Unity / 虚拟桌面还没就绪），并**自动重试一次**（约 2s，
 *     不循环）；`stopping`：说明正在结束，等它落定。
 * PSB 的中文原话作为 toast 的第二行诊断；正文是本地化文案——两者都不再落到通用「操作失败」。
 *
 * **启动时 main 先 ensure 桌面访问**（CINDY-RW-17）：等待期间控制条显示「正在启动桌面访问…」，
 * 不再显示「正在连接串流」（那会让用户以为本端连接卡住）。工作区空闲未占用时 main 返回
 * `PSB_WORKSPACE_NOT_OCCUPIED`，本组件**直接弹「占用工作区」确认框**（没有内联错误条）：确认 →
 * 显式占用 → 自动重试同一次启动；取消 → 不占用、不启动、不留常驻错误，只把状态收回未启动。
 *
 * **「已连接」与「有画面」是两个状态**：`connecting` 只表示本端订阅已建立（「启动」成功、
 * 按钮切「停止」），`streaming` **只由本端收到的 `frame` 事件**进入。PSB 的 `active` 表示
 * 「那台机器此刻有没有采集」，既不是「本端有画面」，也不能反过来把已经在播的画面切回未启动；
 * 它只留在 `status` 里供提示 / 详情使用。启动成功到首帧之间面板显示「已连接，等待画面…」。
 *
 * **停止 / 关闭 / 错误立即清空画面（含停止失败）**：`adminStreamStop` reject 时同样无条件
 * 复位「未订阅 / 未流式」并 `clearPicture()`，只留一条中性可行动 toast（停止失败不留冻结帧、
 * 不留「串流中 / 停止」按钮）；`closed` / 错误断开 / 切工作区 / 卸载路径一致。成功路径不留
 * 上一轮的提示，避免旧原因挂在新状态上。
 *
 * **可交互观看**：画面在订阅建立后接受键鼠 / 滚轮输入，指针进入画面即由远端接管（位置同步
 * 到远端机器）；全屏时键鼠全部转发到远端并拦住宿主默认行为（只留 F5 / F11 / F12、
 * Ctrl+Shift+I/J/C 给宿主自救）。输入经**工作区级** `adminStreamInput` 发到同一条串流 WS；
 * 该通道缺失（旧 preload）时降级成「只读观看」并如实标注；上行失败经节流提示后回到未启动。
 *
 * **宿主光标形状同步**：PSB 把客户端上报的宿主光标作为 `stream.cursor` 文本帧转发，main
 * 校验后推 `PsbStreamEvent{type:'cursor'}`；本组件交给 `usePsbStreamCursor` 把形状（`name`）
 * 映射成 **CSS 关键字**写到 **canvas（画面区域）**，外观永远是宿主本机指针风格。只有鼠标停在
 * 画面区域时才同步；离开画面立即恢复宿主默认，HUD / 全屏退出按钮 / 控制条这些本地 UI 不受
 * 影响。停止 / closed / 错误 / 切工作区 / 卸载恢复宿主默认光标。
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { Cast, Eye, Link2, Minimize2, MousePointerClick, Play, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tip } from '@/components/ui/tooltip';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  getDataOwnerGeneration,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { useMekaExecutionTask } from '../operations/useMekaExecutionTask';
import { RemoteWorkspaceAdminServerView } from './RemoteWorkspaceAdminServer';
import { useWorkspaceServer } from './useWorkspaceServer';

import {
  psbAdminContextActionBlockedKey,
  psbAdminContextIsStale,
  type PsbWorkspaceAdminContext,
  type PsbWorkspaceAdminStreamStatus,
} from '../../../../shared/psb-workspace-admin';
import {
  createPsbStreamPlayer,
  type PsbStreamPlayer,
  type PsbStreamPlayerStats,
} from '../stream/psbStreamPlayer';
import {
  adminStreamPhaseConnected,
  adminStreamStartDisabled,
  adminStreamStopDisabled,
  useAdminStreamSession,
} from './useAdminStreamSession';
import { useFullscreen } from './useFullscreen';
import { useStreamHud } from './useStreamHud';
import { tryGetPsbWorkspaceAdminBridge } from './psbWorkspaceAdminBridge';
import { usePsbStreamCursor } from './usePsbStreamCursor';
import { usePsbStreamInteraction } from './usePsbStreamInteraction';

/** 详情里没有值时的占位（不编造数据）。 */
const EMPTY_VALUE = '—';

function mekaObserveStreamCanvas(
  canvas: HTMLCanvasElement,
  onPaint: () => void,
): HTMLCanvasElement {
  return new Proxy(canvas, {
    get(target, key) {
      if (key !== 'getContext') return Reflect.get(target, key, target);
      return (kind: '2d') => {
        const context = target.getContext(kind);
        if (!context) return null;
        return new Proxy(context, {
          get(contextTarget, contextKey) {
            const value = Reflect.get(contextTarget, contextKey, contextTarget);
            if (typeof value !== 'function') return value;
            if (contextKey !== 'drawImage') return value.bind(contextTarget);
            return (...args: unknown[]) => {
              Reflect.apply(value, contextTarget, args);
              onPaint();
            };
          },
        });
      };
    },
    set(target, key, value) {
      return Reflect.set(target, key, value, target);
    },
  });
}

/**
 * 「为什么现在没有画面」的引导文案。
 *
 * 机器判断按 PSB 的 `reasonCode` / `desktopSession`（结构化字段），不解析中文；中文原话
 * （`lastErrorZh`）只在没有结构化归因时兜底显示。`null` 一律当「未知」，不显示
 * 「没有桌面会话」这种会把网络抖动说成事实的句子。
 */
function streamReasonHintKey(
  context: PsbWorkspaceAdminContext,
  status: PsbWorkspaceAdminStreamStatus | null,
): string | null {
  const reasonCode = status?.reasonCode ?? context.reasonCode;
  const desktopSession = status?.desktopSession ?? context.desktopSession;
  if (reasonCode === 'CLIENT_NO_STREAMING' || status?.capability === false) {
    return 'remoteWorkspace.session.streamUnsupported';
  }
  if (reasonCode === 'NO_DESKTOP_SESSION' || desktopSession === 'none') {
    return 'remoteWorkspace.admin.streamReasonNoDesktop';
  }
  if (reasonCode === 'CAPTURE_NOT_READY' || desktopSession === 'starting') {
    return 'remoteWorkspace.admin.streamReasonCaptureNotReady';
  }
  return null;
}

/** 桌面会话三态 → 本地化短词；`null` = 未知（显示占位，不猜 `none`）。 */
function desktopSessionLabel(
  t: ReturnType<typeof useTranslation>['t'],
  state: PsbWorkspaceAdminContext['desktopSession'],
): string {
  if (state === 'none') return t('remoteWorkspace.admin.desktopSessionNone');
  if (state === 'starting') return t('remoteWorkspace.admin.desktopSessionStarting');
  if (state === 'running') return t('remoteWorkspace.admin.desktopSessionRunning');
  return EMPTY_VALUE;
}

interface MekaAdminStreamConnectionProps {
  readonly context: PsbWorkspaceAdminContext;
  readonly active?: boolean;
  readonly shellVisible?: boolean;
}

export function RemoteWorkspaceAdminConnection(props: MekaAdminStreamConnectionProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  return (
    <MekaAdminStreamConnection
      key={JSON.stringify([owner.dataOwnerId, owner.generation, props.context.workspaceId])}
      {...props}
    />
  );
}

function MekaAdminStreamConnection({
  context,
  active,
  shellVisible,
}: MekaAdminStreamConnectionProps) {
  const { t } = useTranslation();
  const bridge = tryGetPsbWorkspaceAdminBridge();
  const workspaceId = context.workspaceId;
  const panelVisible = active !== false && shellVisible !== false;
  // 服务器状态只读一份：顶部右栏服务器面板与左栏「切换服务器」共用。
  const server = useWorkspaceServer({
    context,
    visible: panelVisible && !psbAdminContextIsStale(context),
  });
  /**
   * stale（固定信息来自本机快照 / 工作区已不可见）：串流是工作区写操作，启动前先给可行动
   * 原因，而不是把一次注定失败的 PSB 请求变成一条不可读的错误。画面区照旧渲染 —— 页头与
   * 降级原因由 panel 负责，这里只负责「点启动时说清楚为什么不行」。
   */
  const stale = psbAdminContextIsStale(context);
  const blockedActionKey = stale ? psbAdminContextActionBlockedKey(context) : null;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<PsbStreamPlayer | null>(null);
  const mekaStreamButtonRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const [playerUnavailable, setPlayerUnavailable] = useState(false);
  const [unityPlaymodeBusy, setUnityPlaymodeBusy] = useState<'start' | 'stop' | null>(null);
  const mekaVisible = active !== false && shellVisible !== false;
  const [mekaConfirming, setMekaConfirming] = useState(false);
  const mekaResumeTask = useRef<(() => void) | null>(null);
  const confirmMekaOccupancy = useCallback(async (confirm: () => Promise<boolean>) => {
    flushSync(() => setMekaConfirming(true));
    try {
      return await confirm();
    } finally {
      if (mountedRef.current) {
        await new Promise<void>((resolve) => {
          mekaResumeTask.current = resolve;
          setMekaConfirming(false);
        });
      }
    }
  }, []);

  /**
   * `t` 的最新引用：订阅 / 定时器里的文案按当下语言取，但**不因语言切换重订阅 / 重开播**
   * （旧实现把 `t` 放进事件订阅依赖，切语言就重挂监听）。
   */
  const translateRef = useRef(t);
  translateRef.current = t;
  const translate = useCallback(() => translateRef.current, []);

  const hudRef = useRef<ReturnType<typeof useStreamHud> | null>(null);

  /**
   * 串流会话状态机。首帧到达时：送进播放器 + 计入 HUD 的 1s 窗口（HUD hook 在下面创建，
   * 通过 ref 取，避免 hook 间循环依赖）。
   */
  const session = useAdminStreamSession({
    bridge,
    workspaceId,
    // 确认占用弹窗的标题用页头同源的工作区名（不让 hook 再读一遍上下文）。
    workspaceName: context.title,
    blockedActionKey,
    contextViewerSessionId: context.viewerSessionId,
    visible: mekaVisible,
    confirmMekaOccupancy,
    onFrame: (payload) => {
      playerRef.current?.push(payload);
      hudRef.current?.recordFrame(payload.byteLength);
    },
    onClearPicture: () => {
      playerRef.current?.clear();
      hudRef.current?.reset();
    },
    translate,
  });
  const { phase, status, failure, viewerSessionIdRef } = session;
  const mekaStartTask = useMekaExecutionTask({
    scopeKey: workspaceId,
    presentation: 'dialog',
    title: t('remoteWorkspace.session.start'),
    visible: mekaVisible && !mekaConfirming,
    autoCloseOnSuccess: true,
    cancel: { disabledReason: t('mekaWorkspaceExecution.cannotTerminate') },
    restoreFocusTarget: () => mekaStreamButtonRef.current,
  });
  const { trigger: triggerMekaStart } = mekaStartTask;
  useEffect(() => {
    if (mekaConfirming || !mekaResumeTask.current) return;
    if (mekaVisible) void triggerMekaStart(session.start);
    const resume = mekaResumeTask.current;
    mekaResumeTask.current = null;
    resume();
  }, [mekaConfirming, mekaVisible, session.start, triggerMekaStart]);
  useEffect(() => () => mekaResumeTask.current?.(), []);
  const hud = useStreamHud({ playerRef, phase });
  hudRef.current = hud;
  const fullscreen = useFullscreen(stageRef);

  // 播放器：canvas 挂载后创建；WebCodecs 缺席时 playerUnavailable → 空态里说明不支持。
  //
  // 依赖刻意留空、`t` 走 `translateRef`：否则观看中切换界面语言会让 effect 重跑并 dispose 当前
  // 播放器，新实例再也拿不到上一次的 config（画面空白，必须手动停 / 再启动才恢复）。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const player = createPsbStreamPlayer(
      mekaObserveStreamCanvas(canvas, session.reportMekaFramePainted),
      {
        onFailure: (playerFailure) => {
          if (!mountedRef.current) return;
          const translateNow = translateRef.current;
          session.reportFailure(
            translateNow('remoteWorkspace.session.streamFailed', {
              message:
                playerFailure === 'unsupported'
                  ? translateNow('remoteWorkspace.session.streamUnsupported')
                  : translateNow('remoteWorkspace.error.unknown'),
            }),
          );
        },
      },
    );
    if (!player) {
      setPlayerUnavailable(true);
      return undefined;
    }
    setPlayerUnavailable(false);
    playerRef.current = player;
    return () => {
      playerRef.current = null;
      player.dispose();
    };
  }, [session.reportFailure, session.reportMekaFramePainted]);

  // 键鼠交互（可交互观看）：输入归一 / 全屏捕获 / 释放策略都在 hook 里，这里只消费状态。
  // 上行失败 → 会话 hook 节流提示并回 idle（旧实现静默吞掉，「鼠标不动了」无任何反馈）。
  const interaction = usePsbStreamInteraction({
    workspaceId,
    stageRef,
    canvasRef,
    streaming: phase === 'streaming',
    remoteSize: { width: status?.width ?? null, height: status?.height ?? null },
    fullscreen: fullscreen.isFullscreen,
    onSendError: session.reportInputError,
  });

  // 宿主光标形状：订阅建立后跟随远端**形状**，但只把 CSS 关键字写到 canvas（画面区域）、由
  // 本机主题渲染外观；指针离开画面立即恢复宿主默认。停止 / closed / 错误 / 切工作区 / 卸载回默认。
  usePsbStreamCursor({
    bridge,
    canvasRef,
    stageRef,
    viewerSessionIdRef,
    active: adminStreamPhaseConnected(phase),
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * 全屏切换：进入成功后把焦点放回画面并尽力申请 Keyboard Lock（不支持则降级，不影响事件级
   * 捕获）；`fullscreenchange` 里 `usePsbStreamInteraction` 还会幂等重试一次。
   */
  const toggleFullscreen = useCallback(async () => {
    const entered = await fullscreen.toggle();
    if (!entered) return;
    try {
      stageRef.current?.focus({ preventScroll: true });
    } catch {
      // 元素已移除：焦点留在原处不影响事件级捕获（document 监听）。
    }
    interaction.requestKeyboardLock();
  }, [fullscreen, interaction]);

  const playing = adminStreamPhaseConnected(phase);
  const unavailable = !bridge || playerUnavailable;
  const startDisabled = adminStreamStartDisabled({
    bridgeReady: Boolean(bridge),
    playerAvailable: !playerUnavailable,
    capable: status?.capability ?? true,
    phase,
  });
  const stopDisabled = adminStreamStopDisabled({ bridgeReady: Boolean(bridge), phase });

  /* ------------------------------ 展示字段 ------------------------------ */

  const reasonHintKey = streamReasonHintKey(context, status);
  const psbHint = status?.lastErrorZh?.trim() || context.lastErrorZh?.trim() || null;
  // `starting` = 正在等 PSB 把桌面访问拉起到 running（CINDY-RW-17：main 的启动串流会先
  // ensure 访问，Unity / 虚拟桌面冷启动可能要几十秒）。这里必须说「正在启动桌面访问」，
  // 而不是「正在连接串流」——后者会让用户以为本端连接卡住、反复点「启动」。
  const overlayText = unavailable
    ? t('remoteWorkspace.session.streamUnsupported')
    : phase === 'starting'
      ? t('remoteWorkspace.admin.streamAccessStarting')
      : phase === 'connecting' || phase === 'waiting-frame'
        ? t('remoteWorkspace.session.streamWaiting')
        : t('remoteWorkspace.session.streamIdle');
  const mekaPrerequisite = phase === 'error' ? failure?.mekaPrerequisiteKey : undefined;
  const mekaWebAccessAction = phase === 'error' && failure?.offerOpenWeb === true;
  const overlayHint = mekaPrerequisite
    ? t(mekaPrerequisite)
    : mekaWebAccessAction
      ? failure.text
      : unavailable || playing || phase === 'starting'
        ? null
        : reasonHintKey
          ? t(reasonHintKey)
          : psbHint || t('remoteWorkspace.admin.streamStartHint');
  const statusText =
    phase === 'streaming'
      ? t('remoteWorkspace.session.streamLive')
      : phase === 'starting'
        ? t('remoteWorkspace.admin.streamAccessStarting')
        : phase === 'connecting' || phase === 'waiting-frame'
          ? t('remoteWorkspace.session.streamWaiting')
          : t('remoteWorkspace.session.streamIdle');
  const resolution =
    status?.width != null && status.height != null
      ? `${status.width} × ${status.height}`
      : EMPTY_VALUE;
  const encoder = status?.encoder?.trim() || EMPTY_VALUE;
  const fps = status?.fps != null ? `${status.fps} fps` : EMPTY_VALUE;
  const lastError = status?.lastErrorZh?.trim() || context.lastErrorZh?.trim() || EMPTY_VALUE;
  const reasonCode = status?.reasonCode ?? context.reasonCode ?? EMPTY_VALUE;
  const desktopSession = desktopSessionLabel(t, status?.desktopSession ?? context.desktopSession);
  const fullscreenLabel = fullscreen.isFullscreen
    ? t('remoteWorkspace.admin.exitFullscreen')
    : t('remoteWorkspace.admin.enterFullscreen');
  const inputState = interaction.capture
    ? 'captured'
    : interaction.interactive
      ? 'interactive'
      : 'readonly';
  const inputLabel =
    inputState === 'captured'
      ? t('remoteWorkspace.admin.inputCaptured')
      : inputState === 'interactive'
        ? t('remoteWorkspace.admin.inputInteractive')
        : t('remoteWorkspace.admin.inputReadOnly');
  // 全屏接管时键鼠自救组合随平台不同：Windows/Linux 是 Ctrl+Shift，macOS 是 Cmd+Alt。
  const capturedHintKey =
    window.electronAPI?.platform === 'darwin'
      ? 'remoteWorkspace.admin.inputCapturedHintMac'
      : 'remoteWorkspace.admin.inputCapturedHintWindows';
  const inputHint =
    inputState === 'captured'
      ? t(capturedHintKey)
      : inputState === 'interactive'
        ? t('remoteWorkspace.admin.inputInteractiveHint')
        : t('remoteWorkspace.admin.inputReadOnlyHint');
  const inputHintId = `remote-workspace-admin-stream-input-hint-${workspaceId}`;

  /* ------------------------------ 串流信息 HUD ------------------------------ */

  const hudPlayerStats: PsbStreamPlayerStats | null = hud.snapshot?.playerStats ?? null;
  const hudCodec =
    [status?.encoder?.trim(), hudPlayerStats?.codec?.trim()].filter(Boolean).join(' / ') ||
    EMPTY_VALUE;
  const hudFps = hud.snapshot?.fps != null ? `${Math.round(hud.snapshot.fps)} fps` : EMPTY_VALUE;
  const hudBitrate =
    hud.snapshot?.mbps != null ? `${hud.snapshot.mbps.toFixed(2)} Mbps` : EMPTY_VALUE;
  const hudDecode =
    hudPlayerStats?.decodeLatencyAvgMs != null
      ? `${hudPlayerStats.decodeLatencyAvgMs.toFixed(1)} ms${
          hudPlayerStats.decodeLatencyP95Ms != null
            ? ` (p95 ${hudPlayerStats.decodeLatencyP95Ms.toFixed(1)} ms)`
            : ''
        }`
      : EMPTY_VALUE;
  const hudDropped = hudPlayerStats ? String(hudPlayerStats.droppedFrames) : EMPTY_VALUE;
  const hudQueue = hudPlayerStats ? String(hudPlayerStats.queueDepth) : EMPTY_VALUE;

  /* -------------------------------- 控制条 -------------------------------- */

  type UnityMode = 'local' | 'intranet' | 'custom';
  const unityStatus = server.status?.unity as
    (NonNullable<typeof server.status>['unity'] & { readonly mode?: UnityMode }) | null | undefined;
  const unityValue = unityStatus?.value ?? null;
  const unityMode = unityStatus?.mode ?? null;
  const unityLocalAddress = server.status?.config
    ? `127.0.0.1:${String(server.status.config.agentPort)}`
    : null;
  const unityModeLabel =
    unityMode === 'local'
      ? t('remoteWorkspace.admin.serverLocal')
      : unityMode === 'intranet'
        ? t('remoteWorkspace.admin.serverIntranet')
        : unityMode === 'custom'
          ? t('remoteWorkspace.admin.serverCustom')
          : t('remoteWorkspace.admin.factServerAddress');
  const unityReadFailed = server.readErrorZh !== null || server.readState === 'failed';
  const unityAddressText = unityReadFailed
    ? t('remoteWorkspace.server.readFailed')
    : unityStatus && unityValue !== null
      ? `${unityModeLabel}（${unityValue}）`
      : EMPTY_VALUE;
  const switchUnityServer = async (mode: 'local' | 'intranet') => {
    if (!unityLocalAddress || server.busy || stale) return;
    const result =
      mode === 'local'
        ? await server.runAction('set-unity-address', { address: unityLocalAddress })
        : await server.runAction('clear-unity-address');
    if (result?.outcome === 'succeeded') {
      toast.success(t('remoteWorkspace.admin.switchServerDone'));
      // 地址只认最新远端 read；动作回执里的 status 不作为展示事实。
      await server.refresh();
    } else if (result?.outcome) {
      toast.warning(t('remoteWorkspace.admin.switchServerFailed'));
      await server.refresh();
    }
  };

  const unityPlaymodeBusyRef = useRef(false);
  const unityPlaymodeDisabledReason = stale
    ? t('remoteWorkspace.admin.unityPlayModeStale')
    : !context.occupancy.byMe
      ? t('remoteWorkspace.admin.unityPlayModeNotOccupied')
      : !bridge?.unityPlaymode || !server.status || server.status.supported === false
        ? t('remoteWorkspace.admin.unityPlayModeUnavailable')
        : unityPlaymodeBusy
          ? t('remoteWorkspace.admin.unityPlayModeBusy')
          : null;

  const runUnityPlaymode = async (action: 'start' | 'stop') => {
    if (unityPlaymodeDisabledReason || unityPlaymodeBusyRef.current || !bridge?.unityPlaymode) {
      return;
    }
    unityPlaymodeBusyRef.current = true;
    setUnityPlaymodeBusy(action);
    try {
      const result = await bridge.unityPlaymode({ workspaceId, action });
      if (result.kind === 'completed') {
        toast.success(
          result.reasonZh ||
            t(
              action === 'start'
                ? 'remoteWorkspace.admin.unityPlayModeStarted'
                : 'remoteWorkspace.admin.unityPlayModeStopped',
            ),
        );
        await server.refresh();
      } else {
        toast.error(result.reasonZh || t('remoteWorkspace.admin.unityPlayModeFailed'));
      }
    } catch (error) {
      const reason = error instanceof Error && error.message.trim() ? error.message.trim() : '';
      toast.error(reason || t('remoteWorkspace.admin.unityPlayModeFailed'));
    } finally {
      unityPlaymodeBusyRef.current = false;
      setUnityPlaymodeBusy(null);
    }
  };

  const clientControls = (
    <div
      data-testid="remote-workspace-admin-client-controls"
      className="flex min-w-0 flex-nowrap items-center gap-1"
    >
      <Tip
        text={unityPlaymodeDisabledReason ?? t('remoteWorkspace.admin.unityPlayModeHint')}
        side="bottom"
      >
        <span className="inline-flex">
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            className="px-1 text-10"
            loading={unityPlaymodeBusy === 'start'}
            disabled={unityPlaymodeDisabledReason !== null}
            data-testid="remote-workspace-admin-unity-start"
            onClick={() => void runUnityPlaymode('start')}
          >
            <Play size={10} aria-hidden />
            {t('remoteWorkspace.admin.startUnity')}
          </Button>
        </span>
      </Tip>
      <Tip
        text={unityPlaymodeDisabledReason ?? t('remoteWorkspace.admin.unityPlayModeHint')}
        side="bottom"
      >
        <span className="inline-flex">
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            className="px-1 text-10"
            loading={unityPlaymodeBusy === 'stop'}
            disabled={unityPlaymodeDisabledReason !== null}
            data-testid="remote-workspace-admin-unity-stop"
            onClick={() => void runUnityPlaymode('stop')}
          >
            <Square size={10} aria-hidden />
            {t('remoteWorkspace.admin.stopUnity')}
          </Button>
        </span>
      </Tip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            className="px-1 text-10"
            aria-label={`${t('remoteWorkspace.admin.switchServer')}: ${unityModeLabel}`}
            disabled={!unityLocalAddress || server.busy || stale}
          >
            <Link2 size={10} aria-hidden />
            {unityModeLabel}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => void switchUnityServer('local')}>
            {t('remoteWorkspace.admin.serverLocal')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void switchUnityServer('intranet')}>
            {t('remoteWorkspace.admin.serverIntranet')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const controls = (
    <div
      data-testid="remote-workspace-admin-stream-controls"
      role="group"
      aria-label={t('remoteWorkspace.admin.streamInfo')}
      className="flex w-full flex-nowrap items-center gap-1 overflow-hidden"
    >
      {/* 启停串流放在串流画面顶部的控制行；客户端管理只保留 Unity PlayMode 与服务器切换。 */}
      {!mekaStartTask.busy && (playing || phase === 'stopping') ? (
        <Button
          ref={mekaStreamButtonRef}
          type="button"
          size="xs"
          compact
          variant="secondary"
          tone="quiet"
          disabled={stopDisabled}
          aria-busy={phase === 'stopping'}
          onClick={() => session.stop()}
        >
          {t('remoteWorkspace.session.stop')}
        </Button>
      ) : (
        <Button
          ref={mekaStreamButtonRef}
          type="button"
          size="xs"
          compact
          variant="secondary"
          tone="quiet"
          disabled={!mekaStartTask.busy && startDisabled}
          loading={mekaStartTask.busy}
          allowWhileLoading
          onClick={() => void triggerMekaStart(session.start)}
        >
          {t('remoteWorkspace.session.start')}
        </Button>
      )}
      {/* 串流信息：右上角性能 HUD 的开关（HUD 是浮层，开合不改变控制条 / 画面布局）。 */}
      <Button
        type="button"
        size="xs"
        compact
        variant="secondary"
        tone="quiet"
        data-testid="remote-workspace-admin-stream-info-toggle"
        aria-pressed={hud.open}
        aria-controls={hud.open ? 'remote-workspace-admin-stream-info' : undefined}
        onClick={hud.toggle}
      >
        {t('remoteWorkspace.admin.streamInfo')}
      </Button>
      <div className="ml-auto flex w-full min-w-0 flex-nowrap items-center justify-end gap-1 [@container(min-width:561px)]:w-auto">
        {/* 可交互 / 只读：让用户知道「现在鼠标键盘属于远端」而不是本地。
            键盘焦点也能到它（span 挂 tabIndex + Tip 在 focus 时打开），小屏 / 读屏用户
            不会因为它是纯文本就拿不到这条说明。 */}
        <Tip text={inputHint} side="bottom">
          <span
            tabIndex={0}
            role="note"
            aria-describedby={inputHintId}
            data-testid="remote-workspace-admin-stream-input-state"
            data-input-state={inputState}
            className={cn(
              'flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm text-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
              interaction.interactive
                ? 'text-[var(--text-secondary)]'
                : 'text-[var(--text-tertiary)]',
            )}
          >
            {interaction.interactive ? (
              <MousePointerClick size={11} aria-hidden />
            ) : (
              <Eye size={11} aria-hidden />
            )}
            {inputLabel}
          </span>
        </Tip>
        <span id={inputHintId} className="sr-only">
          {inputHint}
        </span>
        <span
          data-testid="remote-workspace-admin-stream-status"
          role="status"
          aria-live="polite"
          title={statusText}
          className="min-w-0 truncate text-11 text-[var(--text-secondary)]"
        >
          {statusText}
        </span>
        <Tip text={fullscreenLabel} side="bottom">
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            aria-label={fullscreenLabel}
            aria-pressed={fullscreen.isFullscreen}
            onClick={() => void toggleFullscreen()}
          >
            {/* 用户口径：控制条上要能直接读到「全屏 / 退出全屏」，不做纯图标按钮；
                尺寸与同排的启动 / 停止 / 详情一致（xs = 24px）。 */}
            {fullscreenLabel}
          </Button>
        </Tip>
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col [container-type:inline-size]">
      {/* 上下分栏：上面是服务器管理 + 客户端/串流控制（高度有限，内部各自滚动），下面是串流画面。
          页面本身不滚动；更多配置走按钮弹窗，提示走 toast，都不改变这里的高度。 */}
      <div
        data-testid="remote-workspace-admin-connection-controls"
        className="flex shrink-0 flex-row overflow-hidden border-b border-[var(--border-default)] [@container(max-width:560px)]:flex-col"
      >
        <section
          data-testid="remote-workspace-admin-client-column"
          className="flex min-h-0 w-1/2 min-w-0 flex-col overflow-hidden [@container(max-width:560px)]:w-full [@container(max-width:560px)]:border-b [@container(max-width:560px)]:border-[var(--border-default)]"
        >
          <div className="flex h-9 shrink-0 flex-nowrap items-center gap-1 overflow-hidden border-b border-[var(--border-default)] px-2">
            {clientControls}
          </div>
          <dl className="grid min-w-0 grid-cols-2 gap-2 p-2.5 text-11">
            <div className="min-w-0">
              <dt className="text-[var(--text-secondary)]">
                {t('remoteWorkspace.admin.factServerAddress')}
              </dt>
              <dd
                data-testid="remote-workspace-admin-client-server-address"
                className="mt-0.5 break-words text-13 font-medium text-[var(--text-primary)]"
              >
                {unityAddressText}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[var(--text-secondary)]">
                {t('remoteWorkspace.admin.clientUnityPlatform')}
              </dt>
              <dd
                data-testid="remote-workspace-admin-client-unity-platform"
                className="mt-0.5 break-words text-13 font-medium text-[var(--text-primary)]"
              >
                Linux
              </dd>
            </div>
          </dl>
        </section>
        <aside
          data-testid="remote-workspace-admin-server-column"
          className="flex min-h-0 w-1/2 min-w-0 flex-col overflow-hidden border-l border-[var(--border-default)] [@container(max-width:560px)]:w-full [@container(max-width:560px)]:border-b [@container(max-width:560px)]:border-l-0 [@container(max-width:560px)]:border-[var(--border-default)]"
        >
          <RemoteWorkspaceAdminServerView
            server={server}
            context={context}
            compact
            visible={panelVisible}
          />
        </aside>
      </div>
      <div
        data-testid="remote-workspace-admin-stream-controls-row"
        className="flex shrink-0 flex-nowrap items-center overflow-hidden border-b border-[var(--border-default)] px-2 py-1.5"
      >
        {controls}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {mekaStartTask.dialog}
        {/* 临时提示（失败 / 被关闭）一律走全局 toast（绝对定位、自动消失、不参与布局）：
          用户明确要求「不要有临时提示信息固定存在并影响布局」。这里只保留**持久状态**：
          控制条上的串流未启动 / 等待画面文案、详情浮层与画面本身。 */}
        <div
          ref={stageRef}
          data-testid="remote-workspace-admin-stream-stage"
          data-fullscreen={fullscreen.isFullscreen ? 'true' : undefined}
          data-interactive={interaction.interactive ? 'true' : undefined}
          data-stream-keyboard-lock={interaction.keyboardLock}
          // 画面可操作时可聚焦：被动态的键盘转发只认「画面自身持有焦点」；键盘焦点进来时画一圈
          // 焦点环（旧实现 `outline-none` 后没有任何可见焦点，键盘用户找不到画面）。
          tabIndex={interaction.interactive ? 0 : undefined}
          aria-label={interaction.interactive ? inputLabel : undefined}
          className={cn(
            'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[hsl(var(--surface-hsl))] outline-none',
            'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]',
            // 全屏时浏览器把本容器铺满屏幕。
            fullscreen.isFullscreen && 'h-full w-full',
          )}
        >
          <canvas
            ref={canvasRef}
            aria-hidden
            data-testid="remote-workspace-admin-stream-canvas"
            data-has-picture={phase === 'streaming' ? 'true' : 'false'}
            // 画面「铺满可用区域并按比例缩放」：`w-full h-full` 让 canvas 的 CSS 盒子等于舞台，
            // `object-contain` 负责留黑边；不能用 `max-w/max-h` 的原生尺寸盒——远端分辨率不是
            // 屏幕分辨率时，盒子会按帧尺寸落成（大于舞台就被 `overflow-hidden` 裁掉，小于舞台就
            // 不放大），两端都表现为「显示不全」。指针映射仍按 `object-contain` 的实际内容矩形
            // 计算（`fitContentIntoRect`），坐标不受黑边影响。
            className={cn('h-full w-full object-contain', phase !== 'streaming' && 'hidden')}
          />
          {/* 串流信息 HUD：右上角浮层（半透明深色 chrome，复用 lightbox-toolbar 语义 token），
            不参与布局；全屏下同样显示。 */}
          {hud.open ? (
            <div
              id="remote-workspace-admin-stream-info"
              data-testid="remote-workspace-admin-stream-info"
              role="group"
              aria-label={t('remoteWorkspace.admin.streamInfo')}
              className="pointer-events-auto absolute right-2 top-2 z-20 w-[252px] cursor-default rounded-xl border border-[var(--lightbox-toolbar-border)] bg-[var(--lightbox-toolbar-bg)] p-2.5 text-11 leading-[1.455] text-[var(--lightbox-toolbar-fg)] shadow-[shadow:var(--shadow-menu)] backdrop-blur-sm"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--lightbox-toolbar-fg-hover)]">
                  {t('remoteWorkspace.admin.streamInfo')}
                </span>
                <Tip text={t('remoteWorkspace.admin.streamInfoClose')} side="left">
                  <button
                    type="button"
                    aria-label={t('remoteWorkspace.admin.streamInfoClose')}
                    onClick={hud.close}
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-[var(--lightbox-toolbar-fg)] transition-colors hover:bg-[var(--lightbox-toolbar-hover-bg)] hover:text-[var(--lightbox-toolbar-fg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <X size={12} aria-hidden />
                  </button>
                </Tip>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                <dt>{t('remoteWorkspace.session.detailResolution')}</dt>
                <dd className="text-right text-[var(--lightbox-toolbar-fg-hover)]">{resolution}</dd>
                <dt>{t('remoteWorkspace.admin.streamInfoCodec')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-codec"
                  className="truncate text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudCodec}
                </dd>
                <dt>{t('remoteWorkspace.session.detailFps')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-fps"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudFps}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoBitrate')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-bitrate"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudBitrate}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoDecodeTime')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-decode"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudDecode}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoDropped')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-dropped"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudDropped}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoQueue')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-queue"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudQueue}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoConnection')}</dt>
                <dd className="text-right text-[var(--lightbox-toolbar-fg-hover)]">{statusText}</dd>
              </dl>
            </div>
          ) : null}
          {phase !== 'streaming' ? (
            // 空态说明可聚焦：键盘 / 读屏用户能停在画面上读到「为什么没有画面」与下一步。
            <div
              data-testid="remote-workspace-admin-stream-overlay"
              tabIndex={0}
              role="status"
              className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 rounded-sm px-4 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]"
            >
              <Cast size={22} className="text-[var(--text-tertiary)]" aria-hidden />
              <p className="text-12 leading-[1.667] text-[var(--text-secondary)]">{overlayText}</p>
              {overlayHint ? (
                <p
                  role={mekaPrerequisite ? 'status' : undefined}
                  className={cn(
                    'max-w-[360px] break-words text-11 leading-[1.455]',
                    mekaPrerequisite
                      ? 'text-[var(--text-secondary)]'
                      : 'text-[var(--text-tertiary)]',
                  )}
                >
                  {overlayHint}
                </p>
              ) : null}
              {mekaWebAccessAction ? (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={session.openWebForAccess}
                >
                  {t('remoteWorkspace.admin.streamAccessOpenWeb')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {/* 全屏极简：页面 chrome / 控制条都由原生全屏隐藏，只留右下角一个退出按钮
            （PSB 网页同款；Esc 也能退出）。 */}
          {fullscreen.isFullscreen ? (
            <Tip text={t('remoteWorkspace.admin.exitFullscreenEsc')} side="left">
              <Button
                type="button"
                size="md"
                variant="secondary"
                tone="quiet"
                aria-label={fullscreenLabel}
                className="absolute bottom-3 right-3 z-20 w-8 cursor-default px-0"
                onClick={() => void toggleFullscreen()}
              >
                <Minimize2 size={15} aria-hidden />
              </Button>
            </Tip>
          ) : null}
        </div>
      </div>
    </div>
  );
}
