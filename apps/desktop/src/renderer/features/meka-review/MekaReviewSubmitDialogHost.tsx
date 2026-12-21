import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { getDataOwnerGeneration, isDataOwnerPushCurrent, isDataOwnerPushStampCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useStableCallback } from '@/hooks/useStableCallback';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';

import { MEKA_PERSON_PICKER_PREFILL_MAX, type MekaPersonPickerRequest, type MekaPickedPerson, type MekaPersonPickerResponse,
  type MekaReviewActionConfirmRequest, type MekaReviewActionConfirmResult, type MekaReviewDesktopSubmitBridge,
  type MekaReviewJiraContextRequest, type MekaReviewOwnerApprovalRequest } from '../../../shared/meka-review-submit';
import type { MekaAutoReviewQuickSetupRequest, MekaAutoReviewSettingsDialogFocus } from '../../../shared/meka-automation-readiness';
import { redactSubmitErrorText } from '../../../shared/meka-submit-error';
import { MekaAutoReviewQuickSetupDialog } from './MekaAutoReviewQuickSetupDialog';
import { MekaAutoReviewSettingsDialog } from './MekaAutoReviewSettingsDialog';
import { MekaReviewConfirmDialog } from './MekaReviewConfirmDialog';
import { MekaReviewActionConfirmDialog } from './MekaReviewActionConfirmDialog';
import { MekaReviewJiraContextDialog } from './MekaReviewJiraContextDialog';
import { MekaReviewDiagnosticsDialog, type MekaReviewDiagnosticsNavigation, type MekaReviewDiagnosticsRecoveryVisit } from './MekaReviewDiagnosticsDialog';
import { MekaProjectPersonPickerDialog } from './MekaReviewReviewerPickerDialog';
import { MekaReviewSubmitDialog } from './MekaReviewSubmitDialog';
import { getActiveMekaReviewSession, resolveActiveMekaReviewTarget } from './activeMekaReviewSession';
import { subscribeOpenMekaReviewDiagnostics, subscribeOpenMekaReviewDialog,
  type OpenMekaReviewDiagnosticsPayload, type OpenMekaReviewDialogPayload } from './openMekaReviewDialog';

function OwnerApprovalDialog({ request, onDismiss }: { request: MekaReviewOwnerApprovalRequest; onDismiss: (approvalId: string) => void }) {
  const { t } = useTranslation();
  const [focusTarget] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.ceil((request.expiresAtMs - Date.now()) / 1000)));
  const [loading, setLoading] = useState(false);
  const responded = useRef(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.max(0, Math.ceil((request.expiresAtMs - Date.now()) / 1000))), 1000);
    const expiration = window.setTimeout(() => onDismiss(request.approvalId), Math.max(0, request.expiresAtMs - Date.now()));
    return () => { window.clearInterval(timer); window.clearTimeout(expiration); };
  }, [onDismiss, request.approvalId, request.expiresAtMs]);
  const respond = async (approved: boolean) => {
    if (responded.current || Date.now() >= request.expiresAtMs) return;
    const send = window.electronAPI?.mekaReviewSubmit?.respondOwnerApproval;
    responded.current = true;
    setLoading(true);
    try {
      if (!send || !(await send({ approvalId: request.approvalId, approved })).accepted) {
        if (active.current) toast.warning(t('mekaReviewSubmit.approvalResponseFailed', '无法发送审批结果'));
      }
    } catch (error) {
      if (active.current) {
        const detail = redactSubmitErrorText(extractIpcError(error)?.message || (error instanceof Error ? error.message : ''));
        toast.error(detail || t('mekaReviewSubmit.approvalResponseFailed', '无法发送审批结果'));
      }
    } finally {
      if (active.current) onDismiss(request.approvalId);
    }
  };
  const sharingLogs = request.action === 'share-diagnostic-logs';
  const restoringShelf = request.action === 'unshelve-review';
  const changelist = /\bCL\s*#?\s*(\d+)\b/i.exec(request.summary)?.[1];
  const action = request.action === 'list-addable-repos'
    ? t('mekaReviewSubmit.approvalActionList', '查看可添加的远程项目')
    : request.action === 'add-repo'
      ? t('mekaReviewSubmit.approvalActionAdd', '添加远程项目')
      : t('mekaReviewSubmit.approvalActionSubmit', '发起提审');
  return <ConfirmDialog
    open
    onOpenChange={(open) => { if (!open) void respond(false); }}
    title={restoringShelf ? t('mekaReviewSubmit.unshelveOwnerTitle', '{{requesterName}} 请求恢复搁置改动', { requesterName: request.requesterName }) : sharingLogs
      ? t('mekaReviewSubmit.approvalLogsTitle', { requesterName: request.requesterName })
      : t('mekaReviewSubmit.approvalOwnerTitle', '{{requesterName}} 在提审窗口请求{{action}}，是否允许？', { requesterName: request.requesterName, action })}
    description={restoringShelf && changelist ? t('mekaReviewSubmit.unshelveOwnerScope', '恢复 CL #{{cl}} 的搁置改动到本机。', { cl: changelist })
      : sharingLogs ? t('mekaReviewSubmit.approvalLogsScope')
      : request.action === 'list-addable-repos' ? action : request.summary}
    descriptionClassName="whitespace-pre-wrap break-words"
    content={<span className="text-12 tabular-nums text-[var(--text-secondary)]">{t('mekaReviewSubmit.approvalCountdown', '剩余 {{seconds}} 秒', { seconds })}</span>}
    confirmText={sharingLogs ? t('mekaReviewSubmit.approvalLogsAllow') : t('mekaReviewSubmit.approvalAllow', '允许')}
    cancelText={t('mekaReviewSubmit.approvalDeny', '拒绝')}
    loading={loading}
    confirmDisabled={seconds === 0}
    restoreFocusTarget={() => focusTarget}
    onConfirm={() => void respond(true)}
  />;
}

function PersonPickerRequestDialog({ request, bridge, onFinish }: {
  request: MekaPersonPickerRequest;
  bridge: MekaReviewDesktopSubmitBridge;
  onFinish(requestId: string, people?: MekaPickedPerson[]): void;
}) {
  const { t } = useTranslation();
  const [focusTarget] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const close = () => onFinish(request.requestId);
  const restoreFocus = (event: Event) => {
    if (focusTarget?.isConnected) {
      event.preventDefault();
      focusTarget.focus();
    }
  };
  return <MekaProjectPersonPickerDialog
    bridge={bridge}
    sessionId={request.sessionId}
    mode={request.mode}
    title={request.title ?? t('mekaReviewSubmit.personPickerTitle', '选择成员')}
    searchPlaceholder={request.searchPlaceholder}
    confirmLabel={request.confirmLabel}
    currentEmail={request.currentEmail}
    selectedEmails={request.selectedEmails}
    maxSelection={request.selectedEmails && MEKA_PERSON_PICKER_PREFILL_MAX}
    purpose="local_check_assignee"
    onClose={close}
    onCloseAutoFocus={restoreFocus}
    onConfirm={selected => onFinish(request.requestId, selected.map(({ email, name }) => ({ email, name: name || email })))}
  />;
}

export function MekaReviewSubmitDialogHost({ navigation }: { navigation?: MekaReviewDiagnosticsNavigation }): JSX.Element {
  const { t } = useTranslation();
  const [target, setTarget] = useState<OpenMekaReviewDialogPayload | null>(null);
  const [diagnosticsTarget, setDiagnosticsTarget] = useState<(OpenMekaReviewDiagnosticsPayload & { nested: boolean; openId: number }) | null>(null);
  const [recoveryVisit, setRecoveryVisit] = useState<(MekaReviewDiagnosticsRecoveryVisit & { target: OpenMekaReviewDiagnosticsPayload }) | null>(null);
  const diagnosticsOpenId = useRef(0);
  const openDiagnostics = useCallback((payload: OpenMekaReviewDiagnosticsPayload, nested: boolean) => {
    setRecoveryVisit(null);
    setDiagnosticsTarget({ ...payload, nested, openId: ++diagnosticsOpenId.current });
  }, []);
  const bridge = window.electronAPI?.mekaReviewSubmit;
  useLayoutEffect(() => bridge?.onToast?.(({ message, variant }, ownerStamp) => {
    if (isDataOwnerPushCurrent(ownerStamp)) toast[variant](message);
  }), [bridge]);
  const pendingPersonPicker = useRef<MekaPersonPickerRequest | null>(null);
  const [personPicker, setPersonPicker] = useState<MekaPersonPickerRequest | null>(null);
  const dismissPersonPicker = useCallback((requestId: string) => {
    if (pendingPersonPicker.current?.requestId !== requestId) return false;
    pendingPersonPicker.current = null;
    setPersonPicker(null);
    return true;
  }, []);
  const finishPersonPicker = useCallback((requestId: string, people: MekaPickedPerson[] = []) => {
    if (dismissPersonPicker(requestId)) void bridge?.respondPersonPicker?.({ requestId, people }).catch(() => undefined);
  }, [bridge, dismissPersonPicker]);
  const respondReviewConfirmation = useCallback(async (response: MekaPersonPickerResponse) => {
    if (pendingPersonPicker.current?.requestId !== response.requestId) return false;
    const reply = await bridge?.respondPersonPicker?.(response).catch(() => undefined);
    if (!reply?.handled) return false;
    return dismissPersonPicker(response.requestId);
  }, [bridge, dismissPersonPicker]);
  useLayoutEffect(() => {
    const offRequested = bridge?.onPersonPickerRequested?.((request, ownerStamp) => {
      if (request.reviewInfo ? !isDataOwnerPushStampCurrent(ownerStamp) : !isDataOwnerPushCurrent(ownerStamp)) {
        void bridge.respondPersonPicker?.({ requestId: request.requestId, people: [] }).catch(() => undefined);
        return;
      }
      pendingPersonPicker.current = request;
      setPersonPicker(request);
    });
    const offDismissed = bridge?.onPersonPickerDismissed?.(({ requestId }) => dismissPersonPicker(requestId));
    const cancel = () => {
      const requestId = pendingPersonPicker.current?.requestId;
      if (requestId) finishPersonPicker(requestId);
    };
    const offOwner = subscribeDataOwnerGeneration(cancel);
    return () => { offRequested?.(); offDismissed?.(); offOwner(); cancel(); };
  }, [bridge, dismissPersonPicker, finishPersonPicker]);

  const pendingActionConfirm = useRef<string | null>(null);
  const [actionConfirm, setActionConfirm] = useState<MekaReviewActionConfirmRequest | null>(null);
  const notifyActionConfirmExpired = useStableCallback(() => toast.warning(t('mekaReviewSubmit.actionConfirmExpired')));
  const dismissActionConfirm = useCallback((requestId: string) => {
    if (pendingActionConfirm.current !== requestId) return false;
    pendingActionConfirm.current = null;
    setActionConfirm(null);
    return true;
  }, []);
  const finishActionConfirm = useCallback((requestId: string, result: MekaReviewActionConfirmResult) => {
    if (dismissActionConfirm(requestId)) void bridge?.respondReviewActionConfirm?.({ requestId, ...result }).catch(() => undefined);
  }, [bridge, dismissActionConfirm]);
  useLayoutEffect(() => {
    const offRequested = bridge?.onReviewActionConfirmRequested?.((request, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp)) {
        void bridge.respondReviewActionConfirm?.({ requestId: request.requestId, cancelled: true }).catch(() => undefined);
        return;
      }
      pendingActionConfirm.current = request.requestId;
      setActionConfirm(request);
    });
    const offDismissed = bridge?.onReviewActionConfirmDismissed?.(({ requestId, timedOut }) => {
      if (dismissActionConfirm(requestId) && timedOut) notifyActionConfirmExpired();
    });
    const cancel = () => {
      if (pendingActionConfirm.current) finishActionConfirm(pendingActionConfirm.current, { cancelled: true });
    };
    const offOwner = subscribeDataOwnerGeneration(cancel);
    return () => { offRequested?.(); offDismissed?.(); offOwner(); cancel(); };
  }, [bridge, dismissActionConfirm, finishActionConfirm, notifyActionConfirmExpired]);

  const pendingJiraContext = useRef<string | null>(null);
  const [jiraContext, setJiraContext] = useState<MekaReviewJiraContextRequest | null>(null);
  useLayoutEffect(() => {
    const dismiss = (id: string) => {
      if (pendingJiraContext.current !== id) return;
      pendingJiraContext.current = null;
      setJiraContext(null);
    };
    const cancel = (id: string) => {
      void bridge?.cancelJiraContext?.(id).catch(() => undefined);
      dismiss(id);
    };
    const offOpen = bridge?.onJiraContextRequested?.((request, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp)) return cancel(request.requestId);
      pendingJiraContext.current = request.requestId;
      setJiraContext(request);
    });
    const offClose = bridge?.onReviewActionConfirmDismissed?.(({ requestId }) => dismiss(requestId));
    const cancelPending = () => {
      if (pendingJiraContext.current) cancel(pendingJiraContext.current);
    };
    const offOwner = subscribeDataOwnerGeneration(cancelPending);
    return () => { offOpen?.(); offClose?.(); offOwner(); cancelPending(); };
  }, [bridge]);

  const pendingQuickSetup = useRef<string | null>(null);
  const [quickSetup, setQuickSetup] = useState<MekaAutoReviewQuickSetupRequest | null>(null);
  const settingsDialogOpenId = useRef(0);
  const [settingsDialog, setSettingsDialog] = useState<{ openId: number; focus?: MekaAutoReviewSettingsDialogFocus } | null>(null);
  const closeSettingsDialog = useCallback(() => setSettingsDialog(null), []);
  const dismissQuickSetup = useCallback((requestId: string) => {
    if (pendingQuickSetup.current !== requestId) return;
    pendingQuickSetup.current = null;
    setQuickSetup(null);
  }, []);
  useLayoutEffect(() => {
    const cancelRequest = (requestId: string) => {
      void bridge?.respondAutoReviewQuickSetup?.({ requestId, action: 'cancel' }).catch(() => undefined);
    };
    const offRequested = bridge?.onAutoReviewQuickSetupRequested?.((request, ownerStamp) => {
      if (!isDataOwnerPushStampCurrent(ownerStamp) || !getDataOwnerGeneration().dataOwnerId) {
        cancelRequest(request.requestId);
        return;
      }
      pendingQuickSetup.current = request.requestId;
      setQuickSetup(request);
    });
    const offDismissed = bridge?.onAutoReviewQuickSetupDismissed?.(({ requestId }) => dismissQuickSetup(requestId));
    const offSettingsDialog = bridge?.onAutoReviewSettingsRequested?.((request, ownerStamp) => {
      if (!isDataOwnerPushStampCurrent(ownerStamp) || !getDataOwnerGeneration().dataOwnerId) return;
      setSettingsDialog({ openId: ++settingsDialogOpenId.current, focus: request?.focus });
    });
    const cancel = () => {
      const requestId = pendingQuickSetup.current;
      if (requestId) { dismissQuickSetup(requestId); cancelRequest(requestId); }
      setSettingsDialog(null);
    };
    const offOwner = subscribeDataOwnerGeneration(cancel);
    return () => { offRequested?.(); offDismissed?.(); offSettingsDialog?.(); offOwner(); cancel(); };
  }, [bridge, dismissQuickSetup]);

  const [approval, setApproval] = useState<MekaReviewOwnerApprovalRequest | null>(null);
  const dismissApproval = useCallback((approvalId: string) => {
    setApproval((current) => current?.approvalId === approvalId ? null : current);
  }, []);

  useLayoutEffect(() => {
    const bridge = window.electronAPI?.mekaReviewSubmit;
    const offRequested = bridge?.onOwnerApprovalRequested?.((request) => {
      if (request.expiresAtMs > Date.now()) setApproval(request);
    });
    const offDismissed = bridge?.onOwnerApprovalDismissed?.(({ approvalId }) => dismissApproval(approvalId));
    const offOwner = subscribeDataOwnerGeneration(() => setApproval(null));
    return () => { offRequested?.(); offDismissed?.(); offOwner(); };
  }, [dismissApproval]);

  useLayoutEffect(() => {
    const open = ({ sessionId, ...payload }: OpenMekaReviewDialogPayload) => {
      const id = sessionId?.trim();
      if (id) {
        setRecoveryVisit(null);
        setDiagnosticsTarget(null);
        setTarget({ ...payload, sessionId: id });
      } else toast.warning(t('mekaReviewSubmit.needActiveReviewSession'));
    };
    const offLocal = subscribeOpenMekaReviewDialog(open);
    const offIpc = window.electronAPI?.mekaReviewSubmit?.onOpenRequested((payload, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp) || !getDataOwnerGeneration().dataOwnerId) return;
      if (payload.source === 'mcp') return;
      const { sessionId, deviceId, resolveActiveSession } = payload;
      if (sessionId && !resolveActiveSession) {
        open({ sessionId, deviceId });
        return;
      }
      const resolved = resolveActiveMekaReviewTarget(getActiveMekaReviewSession());
      if (resolved.ok) {
        open(resolved.payload);
      } else {
        toast.warning(resolved.reason === 'no_active_session'
          ? t('mekaReviewSubmit.needActiveReviewSession')
          : t('mekaReviewSubmit.unsupportedReviewSession'));
      }
    });
    const offLocalDiagnostics = subscribeOpenMekaReviewDiagnostics(payload => {
      setTarget(null);
      openDiagnostics(payload, false);
    });
    const offDiagnostics = window.electronAPI?.mekaReviewSubmit?.onDiagnosticsRequested?.(({ sessionId, deviceId }, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp) || !getDataOwnerGeneration().dataOwnerId) return;
      setTarget(null);
      openDiagnostics({ sessionId: sessionId ?? null, deviceId }, false);
    });
    const offOwner = subscribeDataOwnerGeneration(() => {
      setTarget(null);
      setDiagnosticsTarget(null);
      setRecoveryVisit(null);
    });
    return () => { offLocal(); offIpc?.(); offLocalDiagnostics(); offDiagnostics?.(); offOwner(); };
  }, [openDiagnostics, t]);

  useLayoutEffect(() => {
    if (!navigation || !recoveryVisit) return;
    let arrived = false;
    let settled = false;
    const onNavigate = () => {
      if (settled) return;
      const page = navigation.getPage();
      if (page === recoveryVisit.destination) {
        arrived = true;
        return;
      }
      if (page === recoveryVisit.returnPage && !arrived) return;
      settled = true;
      if (page === recoveryVisit.returnPage) openDiagnostics(recoveryVisit.target, false);
      else setRecoveryVisit(null);
    };
    const unsubscribe = navigation.subscribe(onNavigate);
    onNavigate();
    return unsubscribe;
  }, [navigation, openDiagnostics, recoveryVisit]);

  return <>
    <MekaReviewSubmitDialog
      open={target !== null}
      sessionId={target?.sessionId ?? null}
      deviceId={target?.deviceId}
      onClose={() => setTarget(null)}
      onOpenDiagnostics={() => { if (target) openDiagnostics(target, true); }}
    />
    {diagnosticsTarget && <MekaReviewDiagnosticsDialog
      key={diagnosticsTarget.openId}
      sessionId={diagnosticsTarget.sessionId}
      deviceId={diagnosticsTarget.deviceId}
      navigation={navigation}
      nested={diagnosticsTarget.nested}
      returnFocus={diagnosticsTarget.returnFocus}
      onClose={(reason, visit) => {
        setDiagnosticsTarget(null);
        if ((reason === 'draft' || reason === 'navigate') && diagnosticsTarget.nested) setTarget(null);
        if (visit) {
          const { sessionId, deviceId, returnFocus } = diagnosticsTarget;
          setRecoveryVisit({ ...visit, target: { sessionId, deviceId, returnFocus } });
        }
      }}
    />}
    {approval && <OwnerApprovalDialog key={approval.approvalId} request={approval} onDismiss={dismissApproval} />}
    {quickSetup && bridge?.respondAutoReviewQuickSetup && <MekaAutoReviewQuickSetupDialog key={quickSetup.requestId}
      request={quickSetup} respond={bridge.respondAutoReviewQuickSetup} onClose={dismissQuickSetup} />}
    {settingsDialog && <MekaAutoReviewSettingsDialog key={settingsDialog.openId}
      focus={settingsDialog.focus} onClose={closeSettingsDialog} />}
    {jiraContext && bridge?.loadJiraContext && bridge.saveJiraContext && bridge.cancelJiraContext &&
      <MekaReviewJiraContextDialog key={jiraContext.requestId} request={jiraContext} load={bridge.loadJiraContext}
        save={bridge.saveJiraContext} cancel={bridge.cancelJiraContext}
        onClose={() => {
          if (pendingJiraContext.current === jiraContext.requestId) pendingJiraContext.current = null;
          setJiraContext(current => current?.requestId === jiraContext.requestId ? null : current);
        }} />}
    {bridge && personPicker && (personPicker.reviewInfo
      ? <MekaReviewConfirmDialog key={personPicker.requestId} info={personPicker.reviewInfo} requestId={personPicker.requestId}
        sessionId={personPicker.sessionId} bridge={bridge} onRespond={respondReviewConfirmation} onCancel={() => finishPersonPicker(personPicker.requestId)} />
      : <PersonPickerRequestDialog key={personPicker.requestId} request={personPicker} bridge={bridge} onFinish={finishPersonPicker} />)}
    {bridge && actionConfirm && <MekaReviewActionConfirmDialog key={actionConfirm.requestId} request={actionConfirm}
      bridge={bridge} onFinish={result => finishActionConfirm(actionConfirm.requestId, result)}
      onRelogin={navigation && (() => {
        const page = navigation.getPage();
        navigation.goTo('/add-account', page ? { returnTo: page } : undefined);
      })} />}
  </>;
}
