import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { isDataOwnerPushCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';

import type { MekaPersonPickerRequest, MekaPickedPerson, MekaReviewDesktopSubmitBridge,
  MekaReviewOwnerApprovalRequest, MekaReviewReviewerOption } from '../../../shared/meka-review-submit';
import { MekaReviewDiagnosticsDialog, type MekaReviewDiagnosticsNavigation } from './MekaReviewDiagnosticsDialog';
import { MekaPersonPickerDialog, reviewerEmail } from './MekaReviewReviewerPickerDialog';
import { MekaReviewSubmitDialog } from './MekaReviewSubmitDialog';
import { useMekaReviewAsyncTasks } from './asyncTasks';
import { subscribeOpenMekaReviewDialog, type OpenMekaReviewDialogPayload } from './openMekaReviewDialog';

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
  const action = request.action === 'list-addable-repos'
    ? t('mekaReviewSubmit.approvalActionList', '查看可添加的远程项目')
    : request.action === 'add-repo'
      ? t('mekaReviewSubmit.approvalActionAdd', '添加远程项目')
      : t('mekaReviewSubmit.approvalActionSubmit', '发起提审');
  return <ConfirmDialog
    open
    onOpenChange={(open) => { if (!open) void respond(false); }}
    title={t('mekaReviewSubmit.approvalOwnerTitle', '{{requesterName}} 在提审窗口请求{{action}}，是否允许？', { requesterName: request.requesterName, action })}
    description={request.action === 'list-addable-repos' ? action : request.summary}
    descriptionClassName="whitespace-pre-wrap break-words"
    content={<span className="text-12 tabular-nums text-[var(--text-secondary)]">{t('mekaReviewSubmit.approvalCountdown', '剩余 {{seconds}} 秒', { seconds })}</span>}
    confirmText={t('mekaReviewSubmit.approvalAllow', '允许')}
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
  const [people, setPeople] = useState<MekaReviewReviewerOption[]>();
  const [focusTarget] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const cancelRequest = useCallback((requestId: string) => bridge.cancel({ requestId }), [bridge]);
  const tasks = useMekaReviewAsyncTasks(cancelRequest);
  const load = useCallback(() => {
    void tasks.run('reviewers', ({ request: run }) => run(requestId => bridge.listReviewers({
      requestId, sessionId: request.sessionId,
    })), ({ items }) => setPeople([...new Map(items.map(person => [reviewerEmail(person), person])).values()]));
  }, [bridge, request.sessionId, tasks]);
  useLayoutEffect(load, [load]);

  return <MekaPersonPickerDialog
    people={people}
    tasks={tasks}
    mode={request.mode}
    title={request.title ?? t('mekaReviewSubmit.personPickerTitle', '选择成员')}
    searchPlaceholder={request.searchPlaceholder}
    confirmLabel={request.confirmLabel}
    currentEmail={request.currentEmail}
    onRetry={load}
    onClose={() => onFinish(request.requestId)}
    onCloseAutoFocus={event => {
      if (focusTarget?.isConnected) {
        event.preventDefault();
        focusTarget.focus();
      }
    }}
    onConfirm={selected => onFinish(request.requestId, selected.map(({ email, name }) => ({ email, name: name || email })))}
  />;
}

export function MekaReviewSubmitDialogHost({ navigation }: { navigation?: MekaReviewDiagnosticsNavigation }): JSX.Element {
  const { t } = useTranslation();
  const [target, setTarget] = useState<OpenMekaReviewDialogPayload | null>(null);
  const [diagnosticsTarget, setDiagnosticsTarget] = useState<OpenMekaReviewDialogPayload | null>(null);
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
  useLayoutEffect(() => {
    const offRequested = bridge?.onPersonPickerRequested?.((request, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp)) {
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
    const open = ({ sessionId, deviceId }: OpenMekaReviewDialogPayload) => {
      const id = sessionId?.trim();
      if (id) setTarget({ sessionId: id, deviceId });
      else toast.warning(t('mekaReviewSubmit.needEligibleSession', '请先切换到可提审的 Meka 任务'));
    };
    const offLocal = subscribeOpenMekaReviewDialog(open);
    const offIpc = window.electronAPI?.mekaReviewSubmit?.onOpenRequested((payload) => {
      open({ ...payload, sessionId: payload.sessionId ?? null });
    });
    const offDiagnostics = window.electronAPI?.mekaReviewSubmit?.onDiagnosticsRequested?.(({ sessionId, deviceId }) => {
      setDiagnosticsTarget({ sessionId: sessionId ?? null, deviceId });
    });
    const offOwner = subscribeDataOwnerGeneration(() => {
      setTarget(null);
      setDiagnosticsTarget(null);
    });
    return () => { offLocal(); offIpc?.(); offDiagnostics?.(); offOwner(); };
  }, [t]);

  return <>
    <MekaReviewSubmitDialog
      open={target !== null}
      sessionId={target?.sessionId ?? null}
      deviceId={target?.deviceId}
      onClose={() => setTarget(null)}
      onOpenDiagnostics={() => { if (target) setDiagnosticsTarget(target); }}
    />
    {diagnosticsTarget && <MekaReviewDiagnosticsDialog
      key={JSON.stringify([diagnosticsTarget.sessionId, diagnosticsTarget.deviceId ?? null])}
      sessionId={diagnosticsTarget.sessionId}
      deviceId={diagnosticsTarget.deviceId}
      navigation={navigation}
      nested={target !== null}
      onClose={() => setDiagnosticsTarget(null)}
    />}
    {approval && <OwnerApprovalDialog key={approval.approvalId} request={approval} onDismiss={dismissApproval} />}
    {bridge && personPicker && <PersonPickerRequestDialog key={personPicker.requestId} request={personPicker} bridge={bridge} onFinish={finishPersonPicker} />}
  </>;
}
