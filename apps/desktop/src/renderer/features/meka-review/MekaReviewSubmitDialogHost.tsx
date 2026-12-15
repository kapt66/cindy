import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { isDataOwnerPushCurrent, isDataOwnerPushStampCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useStableCallback } from '@/hooks/useStableCallback';
import { toast } from '@/lib/toast';

import type { MekaPersonPickerRequest, MekaPickedPerson, MekaPickedJira, MekaReviewActionConfirmRequest,
  MekaReviewActionConfirmResult, MekaReviewDesktopSubmitBridge, MekaReviewOwnerApprovalRequest } from '../../../shared/meka-review-submit';
import { useMekaReviewAsyncTasks } from './asyncTasks';
import { MekaReviewJiraPickerDialog } from './MekaReviewJiraPickerDialog';
import { MekaReviewActionConfirmDialog } from './MekaReviewActionConfirmDialog';
import { MekaReviewDiagnosticsDialog, type MekaReviewDiagnosticsNavigation, type MekaReviewDiagnosticsRecoveryVisit } from './MekaReviewDiagnosticsDialog';
import { MekaProjectPersonPickerDialog } from './MekaReviewReviewerPickerDialog';
import { MekaReviewSubmitDialog } from './MekaReviewSubmitDialog';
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
    } catch {
      if (active.current) toast.error(t('mekaReviewSubmit.approvalResponseFailed', '无法发送审批结果'));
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
  onFinish(requestId: string, people?: MekaPickedPerson[], jira?: MekaPickedJira): void;
}) {
  const { t } = useTranslation();
  const [focusTarget] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const info = request.reviewInfo;
  const [jira, setJira] = useState<MekaPickedJira>();
  const [reviewers, setReviewers] = useState(info?.selectedReviewers);
  const cancel = useCallback((requestId: string) => bridge.cancel({ requestId }), [bridge]);
  const tasks = useMekaReviewAsyncTasks(cancel);
  const close = () => onFinish(request.requestId);
  const restoreFocus = (event: Event) => {
    if (focusTarget?.isConnected) {
      event.preventDefault();
      focusTarget.focus();
    }
  };
  const twoSteps = info?.needJira && info.needReviewers;
  if (info?.needJira && !jira) {
    return <MekaReviewJiraPickerDialog
      bridge={bridge}
      sessionId={request.sessionId}
      tasks={tasks}
      projectKey={info.projectKey ?? info.selectedJiraKey?.split('-')[0]}
      selectedJiraKey={info.selectedJiraKey}
      twoSteps={twoSteps}
      summary={info.summary}
      onClose={close}
      onCloseAutoFocus={restoreFocus}
      onSelect={({ key, summary }) => {
        if (twoSteps) setJira({ key, summary });
        else onFinish(request.requestId, [], { key, summary });
      }}
    />;
  }
  const title = info ? t('mekaReviewSubmit.reviewerPickerTitle', '选择评审人')
    : request.title ?? t('mekaReviewSubmit.personPickerTitle', '选择成员');
  return <MekaProjectPersonPickerDialog
    bridge={bridge}
    sessionId={request.sessionId}
    mode={request.mode}
    title={twoSteps ? title + ' (2/2)' : title}
    summary={info?.summary}
    jiraKey={jira?.key ?? info?.selectedJiraKey}
    onReselectJira={twoSteps ? selected => {
      setReviewers(selected.map(person => person.email));
      setJira(undefined);
    } : undefined}
    selectedReviewers={reviewers}
    requireSelection={info?.needReviewers}
    searchPlaceholder={request.searchPlaceholder}
    confirmLabel={request.confirmLabel}
    currentEmail={request.currentEmail}
    purpose={request.discipline === 'all' ? 'local_check_assignee' : 'reviewers'}
    onClose={close}
    onCloseAutoFocus={restoreFocus}
    onConfirm={selected => onFinish(request.requestId, selected.map(({ email, name }) => ({ email, name: name || email })), jira)}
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
  const finishPersonPicker = useCallback((requestId: string, people: MekaPickedPerson[] = [], jira?: MekaPickedJira) => {
    if (dismissPersonPicker(requestId)) void bridge?.respondPersonPicker?.({ requestId, people, ...(jira && { jira }) }).catch(() => undefined);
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
      } else toast.warning(t('mekaReviewSubmit.needEligibleSession', '请先切换到可提审的 Meka 任务'));
    };
    const offLocal = subscribeOpenMekaReviewDialog(open);
    const offIpc = window.electronAPI?.mekaReviewSubmit?.onOpenRequested((payload) => {
      if (payload.source !== 'mcp') open({ ...payload, sessionId: payload.sessionId ?? null });
    });
    const offLocalDiagnostics = subscribeOpenMekaReviewDiagnostics(payload => {
      setTarget(null);
      openDiagnostics(payload, false);
    });
    const offDiagnostics = window.electronAPI?.mekaReviewSubmit?.onDiagnosticsRequested?.(({ sessionId, deviceId }) => {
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
      updateTarget={target?.updateTarget}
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
    {bridge && personPicker && <PersonPickerRequestDialog key={personPicker.requestId} request={personPicker} bridge={bridge} onFinish={finishPersonPicker} />}
    {bridge && actionConfirm && <MekaReviewActionConfirmDialog key={actionConfirm.requestId} request={actionConfirm}
      bridge={bridge} onFinish={result => finishActionConfirm(actionConfirm.requestId, result)}
      onRelogin={navigation && (() => {
        const page = navigation.getPage();
        navigation.goTo('/add-account', page ? { returnTo: page } : undefined);
      })} />}
  </>;
}
