import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Workflow } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  parseSharedTaskPeer,
  readSharedTaskMekaReviewRequest,
  SHARED_TASK_MEKA_REVIEW_OP,
  type SharedTaskMekaReviewRequest,
  type SharedTaskMekaReviewResponse,
} from '@cindy/device-link';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration, type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { useSessionCollabAccess } from '@/features/session-collab/SessionCollabHostProvider';
import { toast } from '@/lib/toast';

type ReviewForm = Extract<SharedTaskMekaReviewResponse, { token: string }>;
const REVIEW_OP = SHARED_TASK_MEKA_REVIEW_OP;
const HOST_RECHECK_MS = 15_000;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

const label = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;

function formOf(value: unknown): ReviewForm | null {
  const result = record(value);
  const form = record(result?.form);
  if (!result || !form || typeof result.token !== 'string' || !/^[a-f0-9]{64}$/u.test(result.token) ||
      !label(form.title, 128) || !label(form.submitText, 40) || !label(form.label, 80) ||
      typeof form.maxLength !== 'number' || !Number.isInteger(form.maxLength) ||
      form.maxLength < 3 || form.maxLength > 64) return null;
  return {
    token: result.token,
    form: { title: form.title, submitText: form.submitText, label: form.label, maxLength: form.maxLength },
  };
}

export function SharedMekaReviewButton({ sessionId, deviceId, disabled }: {
  sessionId: string; deviceId?: string | null; disabled: boolean;
}) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const host = deviceId && parseSharedTaskPeer(deviceId)?.role === 'host' ? deviceId : undefined;
  const access = useSessionCollabAccess(host ? sessionId : undefined);
  if (!host || !owner.dataOwnerId || disabled || !access.available || access.accessMode !== 'free') return null;
  return <HostReviewButton key={JSON.stringify([owner.dataOwnerId, owner.generation, host, sessionId])}
    sessionId={sessionId} deviceId={host} owner={owner} access={access} />;
}

function HostReviewButton({ sessionId, deviceId, owner, access }: {
  sessionId: string; deviceId: string; owner: DataOwnerGeneration;
  access: ReturnType<typeof useSessionCollabAccess>;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const lifetime = useRef<AbortController | null>(null);
  const authority = useRef(0);
  const refreshVersion = useRef(0);
  const busy = useRef(false);
  const [title, setTitle] = useState('');
  const [form, setForm] = useState<ReviewForm | null>(null);
  const [jiraKey, setJiraKey] = useState('');
  const [pending, setPending] = useState(false);
  const [runId, setRunId] = useState('');

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); };
  }, []);

  const isCurrent = useCallback((controller: AbortController | null) =>
    controller !== null && lifetime.current === controller && !controller.signal.aborted &&
    isDataOwnerGenerationCurrent(owner), [owner]);
  const invoke = useCallback((request: SharedTaskMekaReviewRequest) =>
    window.electronAPI.maker.mcpApps(sessionId, { ...request, deviceId }), [deviceId, sessionId]);
  const invalidate = useCallback(() => {
    authority.current += 1;
    busy.current = false;
    setPending(false);
    setTitle('');
    setForm(null);
    setJiraKey('');
    setRunId('');
  }, []);
  const refresh = useCallback(async () => {
    const controller = lifetime.current;
    if (!isCurrent(controller)) return;
    const version = ++refreshVersion.current;
    try {
      const result = record(await invoke({ op: REVIEW_OP, action: 'availability' }));
      if (!isCurrent(controller) || refreshVersion.current !== version) return;
      if (result?.available === true && label(result.title, 128)) setTitle(result.title);
      else invalidate();
    } catch {
      if (isCurrent(controller) && refreshVersion.current === version) invalidate();
    }
  }, [invalidate, invoke, isCurrent]);

  useEffect(() => { void refresh(); }, [access, refresh]);
  useEffect(() => {
    const onRefresh = () => { void refresh(); };
    window.addEventListener('focus', onRefresh);
    window.addEventListener('cindy:shared-task-membership-changed', onRefresh);
    return () => {
      window.removeEventListener('focus', onRefresh);
      window.removeEventListener('cindy:shared-task-membership-changed', onRefresh);
    };
  }, [refresh]);
  useEffect(() => {
    if (!title) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refresh();
    }, HOST_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [refresh, title]);

  const run = async (request: SharedTaskMekaReviewRequest) => {
    const controller = lifetime.current;
    const revision = authority.current;
    const current = () => isCurrent(controller) && revision === authority.current;
    if (!current() || busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const result = await invoke(request);
      if (!current()) return;
      if (request.action === 'open') {
        const next = formOf(result);
        if (!next) throw new Error('MCP_APP_SOURCE_UNAVAILABLE');
        setJiraKey('');
        setForm(next);
      } else if (request.action === 'submit') {
        const receipt = record(result);
        if (receipt?.registered !== true || typeof receipt.runId !== 'string' || !/^[\w-]{1,128}$/u.test(receipt.runId))
          throw new Error('MCP_APP_ACTION_FAILED');
        setForm(null);
        setJiraKey('');
        setRunId(receipt.runId);
      }
    } catch {
      if (!current()) return;
      setForm(null);
      setJiraKey('');
      toast.error(t('pluginUi.actionFailed'));
      void refresh();
    } finally {
      if (current()) {
        busy.current = false;
        setPending(false);
      }
    }
  };

  if (!title) return null;
  const submit = form && readSharedTaskMekaReviewRequest({
    op: REVIEW_OP, action: 'submit', token: form.token, jiraKey,
  });
  const closeForm = () => {
    if (busy.current) return;
    setJiraKey('');
    setForm(null);
  };
  return <>
    <Button variant="secondary" tone="quiet" size="sm" compact className="shrink-0 gap-1.5"
      style={WINDOW_NO_DRAG_STYLE} disabled={pending}
      onClick={() => void run({ op: REVIEW_OP, action: 'open' })}>
      <Workflow size={13} aria-hidden />{title}
    </Button>
    {form && <ConfirmDialog open title={form.form.title} loading={pending} confirmDisabled={!submit}
      confirmText={form.form.submitText} onConfirm={() => { if (submit) void run(submit); }}
      onCancel={closeForm} onOpenChange={open => { if (!open) closeForm(); }}
      content={<div className="space-y-1.5">
        <label htmlFor={fieldId}>{form.form.label}</label>
        <Input id={fieldId} value={jiraKey} maxLength={form.form.maxLength} disabled={pending} onChange={setJiraKey} />
      </div>} />}
    {runId && <ConfirmDialog open title={t('newChat.permissionPrompt.mcpComplete')} description={runId}
      showCancel={false} onConfirm={() => setRunId('')} onOpenChange={open => { if (!open) setRunId(''); }} />}
  </>;
}
