import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushStampCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { isDeviceLinkRemotePushCurrent } from '@/lib/remoteDataOwnerPushFence';
import type { DataOwnerPushStamp } from '../../../shared/dataOwnerPush';
import {
  isMekaHostSubmitRevision,
  isMekaHostSubmitRunId,
  MEKA_HOST_SUBMIT_LOG_EVENT,
  MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL,
  MEKA_HOST_SUBMIT_UPDATED_EVENT,
  type MekaHostSubmitActionInput,
  type MekaHostSubmitActionResult,
  type MekaHostSubmitGetInput,
  type MekaHostSubmitLogPayload,
  type MekaHostSubmitRunView,
  type MekaHostSubmitUpdatedPayload,
  type MekaSubmitStatusResult,
} from '../../../shared/mekaHostSubmit';

type MekaHostSubmitOwnerRequest = { ownerGeneration: number };
type MekaHostSubmitOwnerEvent<T> = T & { ownerStamp: DataOwnerPushStamp };

/** Narrow preload contract, usable while the host bridge is absent on older clients. */
export interface MekaHostSubmitRendererBridge {
  get(input: MekaHostSubmitGetInput & MekaHostSubmitOwnerRequest): Promise<MekaSubmitStatusResult>;
  action(input: MekaHostSubmitActionInput & MekaHostSubmitOwnerRequest & { sessionId: string }): Promise<MekaHostSubmitActionResult>;
  onUpdated(listener: (event: MekaHostSubmitOwnerEvent<MekaHostSubmitUpdatedPayload>) => void): () => void;
  onLog?(listener: (event: MekaHostSubmitOwnerEvent<MekaHostSubmitLogPayload>) => void): () => void;
}

export interface MekaHostSubmitRemoteBridge {
  invoke(deviceId: string, channel: string, args: unknown[]): Promise<unknown>;
  onRemotePush: NonNullable<Window['electronAPI']['deviceLink']['onRemotePush']>;
}

export type MekaHostSubmitDispatch = (input: MekaHostSubmitActionInput) => Promise<boolean>;

export function getMekaHostSubmitBridge(): MekaHostSubmitRendererBridge | undefined {
  const api = window.electronAPI?.mekaHostSubmit;
  if (typeof api?.get === 'function' && typeof api.action === 'function' && typeof api.onUpdated === 'function') return api;
}

export function getMekaHostSubmitRemoteBridge(): MekaHostSubmitRemoteBridge | undefined {
  const deviceLink = window.electronAPI?.deviceLink;
  if (typeof deviceLink?.invoke === 'function' && typeof deviceLink.onRemotePush === 'function') {
    return deviceLink as MekaHostSubmitRemoteBridge;
  }
}

export interface UseMekaHostSubmitBridgeOptions {
  remoteDeviceId?: string | null;
  readOnly?: boolean;
}

export function useMekaHostSubmitBridge(sessionId: string, options?: UseMekaHostSubmitBridgeOptions) {
  const remoteDeviceId = options?.remoteDeviceId ?? null;
  const readOnly = Boolean(options?.readOnly || remoteDeviceId);
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const api = remoteDeviceId ? undefined : getMekaHostSubmitBridge();
  const remoteApi = remoteDeviceId ? getMekaHostSubmitRemoteBridge() : undefined;
  const subscription = useMemo(
    () => ({ sessionId, remoteDeviceId, readOnly, owner, api, remoteApi }),
    [sessionId, remoteDeviceId, readOnly, owner, api, remoteApi],
  );
  const [snapshot, setSnapshot] = useState<{ subscription: typeof subscription; view: MekaHostSubmitRunView | null } | null>(null);
  const dispatchRef = useRef<MekaHostSubmitDispatch | null>(null);
  const activeSubscription = useRef(subscription);
  activeSubscription.current = subscription;
  const current = snapshot?.subscription === subscription ? snapshot : null;
  const view = current?.view ?? null;
  const hasTransport = Boolean(remoteDeviceId ? remoteApi : api);
  const settled = !hasTransport || current !== null;

  useEffect(() => {
    const { sessionId, remoteDeviceId, readOnly, owner, api, remoteApi } = subscription;
    setSnapshot(null);
    if (!sessionId || !owner.dataOwnerId || (!api && !remoteApi)) return;
    let active = true;
    let latest: MekaHostSubmitRunView | null = null;
    let receivedUpdate = false;
    const isCurrent = () => active && activeSubscription.current === subscription && isDataOwnerGenerationCurrent(owner);
    const apply = (next: MekaHostSubmitRunView) => {
      if (!isCurrent() || next.sessionId !== sessionId || !isMekaHostSubmitRunId(next.runId)
          || !isMekaHostSubmitRevision(next.revision)) return false;
      const previous = latest;
      if (previous && (next.runId === previous.runId
        ? next.revision <= previous.revision
          || ((previous.status === 'completed' || previous.status === 'cancelled') && next.status !== previous.status)
        : next.createdAt < previous.createdAt
          || (next.createdAt === previous.createdAt && next.updatedAt <= previous.updatedAt))) return false;
      latest = next;
      setSnapshot({ subscription, view: next });
      return true;
    };
    const appendLog = (event: MekaHostSubmitLogPayload) => {
      const previous = latest;
      if (!isCurrent() || !previous
          || event.sessionId !== sessionId || event.runId !== previous.runId || event.revision !== previous.revision) return;
      const line = event.line;
      if (previous.executionLogs.some(existing => existing.at === line.at && existing.targetKey === line.targetKey
        && existing.level === line.level && existing.text === line.text)) return;
      const next = { ...previous, executionLogs: [...previous.executionLogs, line] };
      latest = next;
      setSnapshot({ subscription, view: next });
    };

    if (remoteDeviceId && remoteApi) {
      dispatchRef.current = null;
      const unsubscribe = remoteApi.onRemotePush((push, localOwnerStamp) => {
        if (push.deviceId !== remoteDeviceId) return;
        if (!isDeviceLinkRemotePushCurrent(push, localOwnerStamp)) return;
        if (push.channel === MEKA_HOST_SUBMIT_UPDATED_EVENT) {
          const payload = push.payload as Partial<MekaHostSubmitUpdatedPayload> | null;
          if (payload?.run && apply(payload.run)) receivedUpdate = true;
        } else if (push.channel === MEKA_HOST_SUBMIT_LOG_EVENT) {
          const payload = push.payload as Partial<MekaHostSubmitLogPayload> | null;
          if (payload?.line && typeof payload.sessionId === 'string' && typeof payload.runId === 'string'
              && typeof payload.revision === 'number') {
            appendLog(payload as MekaHostSubmitLogPayload);
          }
        }
      });
      void Promise.resolve().then(async () => {
        if (!isCurrent()) return;
        const result = await remoteApi.invoke(remoteDeviceId, MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, [
          { op: 'get', sessionId },
        ]) as MekaSubmitStatusResult | undefined;
        if (!isCurrent()) return;
        if (result?.ok && result.run) apply(result.run);
        else if (!receivedUpdate) setSnapshot({ subscription, view: null });
      }).catch(() => {
        // Older hosts without meka-host-submit:remote-read degrade silently to no card.
        if (isCurrent() && !receivedUpdate) setSnapshot({ subscription, view: null });
      });
      return () => {
        active = false;
        dispatchRef.current = null;
        unsubscribe();
      };
    }

    if (!api) return;
    const unsubscribe = api.onUpdated(event => {
      if (isDataOwnerPushStampCurrent(event.ownerStamp) && apply(event.run)) receivedUpdate = true;
    });
    const unsubscribeLog = api.onLog?.(event => {
      if (isDataOwnerPushStampCurrent(event.ownerStamp)) appendLog(event);
    });
    dispatchRef.current = readOnly ? null : async input => {
      if (!isCurrent() || input.runId !== latest?.runId || input.revision !== latest.revision) return false;
      try {
        const result = await api.action({ ...input, sessionId, ownerGeneration: owner.generation });
        if (!isCurrent() || !result.ok || result.run.runId !== input.runId || result.run.sessionId !== sessionId) return false;
        const applied = apply(result.run);
        return applied || result.run.revision > input.revision;
      } catch {
        return false;
      }
    };
    void Promise.resolve().then(async () => {
      if (!isCurrent()) return;
      const result = await api.get({ sessionId, ownerGeneration: owner.generation });
      if (!isCurrent() || !result.ok) return;
      if (result.run) apply(result.run);
      else if (result.run === null && !receivedUpdate) setSnapshot({ subscription, view: null });
    }).catch(() => {});
    return () => {
      active = false;
      dispatchRef.current = null;
      unsubscribe();
      unsubscribeLog?.();
    };
  }, [subscription]);

  const dispatch: MekaHostSubmitDispatch = async input =>
    !readOnly && activeSubscription.current === subscription && isDataOwnerGenerationCurrent(owner)
      && view?.runId === input.runId && view.revision === input.revision
      ? (await dispatchRef.current?.(input)) ?? false
      : false;
  return { view, dispatch, settled };
}
