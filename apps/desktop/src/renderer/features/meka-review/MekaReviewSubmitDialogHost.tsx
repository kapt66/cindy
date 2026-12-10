import { useLayoutEffect, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';

import { subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';

import { MekaReviewDiagnosticsDialog } from './MekaReviewDiagnosticsDialog';
import { MekaReviewSubmitDialog } from './MekaReviewSubmitDialog';
import { subscribeOpenMekaReviewDialog, type OpenMekaReviewDialogPayload } from './openMekaReviewDialog';

export function MekaReviewSubmitDialogHost(): JSX.Element {
  const { t } = useTranslation();
  const [target, setTarget] = useState<OpenMekaReviewDialogPayload | null>(null);
  const [diagnosticsTarget, setDiagnosticsTarget] = useState<OpenMekaReviewDialogPayload | null>(null);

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
      nested={target !== null}
      onClose={() => setDiagnosticsTarget(null)}
    />}
  </>;
}
