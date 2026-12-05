import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { isWindowShown, useWindowShown } from '@/hooks/useWindowVisible';
import { PSB_ADMIN_CHANNELS } from '../../../../shared/psb-workspace-admin';
import type {
  MekaWorkspaceServerLogSnapshot,
  MekaWorkspaceServerLogsResult,
} from '../../../../shared/psb-workspace-server';
import { tryGetPsbWorkspaceAdminBridge } from './psbWorkspaceAdminBridge';

const MEKA_LOG_REFRESH_MS = 2_000;
const MEKA_LOG_MAX_BACKOFF_MS = 16_000;
const MEKA_LOG_MAX_TIMER_MS = 2_147_483_647;
const MEKA_LOG_UNSUPPORTED = { kind: 'unsupported' } as const;

type MekaLogFailure = Extract<MekaWorkspaceServerLogsResult, { kind: 'failed' }>;
type MekaLogCatalogue = Exclude<MekaWorkspaceServerLogsResult, { kind: 'ready' }> & { deniedAtRevision?: number } |
  { kind: 'ready'; services: readonly string[] };

/** Only the visible selection holds an in-flight log request. */
export function useMekaWorkspaceServerLogs(
  workspaceId: string, selectedName: string, occupancyRevision: number, mekaSelectService: (name: string) => void,
) {
  const [mekaBridge] = useState(tryGetPsbWorkspaceAdminBridge);
  const readLogs = mekaBridge?.mekaServerLogs;
  const mekaCancel = mekaBridge?.mekaCancelServerLogs;
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const visible = useWindowShown();
  const mekaRefreshMissingService = useRef(false);
  const occupancy = useRef(occupancyRevision);
  occupancy.current = occupancyRevision;
  const [catalogue, setCatalogue] = useState<MekaLogCatalogue>();
  const [detail, setDetail] = useState<{
    service: string;
    snapshot?: MekaWorkspaceServerLogSnapshot;
    failure?: MekaLogFailure['reason'];
  }>();
  const retryAt = useRef(0);
  const service = catalogue?.kind === 'ready' && catalogue.services.includes(selectedName) ? selectedName : undefined;
  const deniedAt = catalogue?.kind === 'failed' && catalogue.reason === 'not-occupied' ? catalogue.deniedAtRevision : undefined;
  const directory = catalogue === undefined ||
    (deniedAt !== undefined && occupancyRevision > deniedAt) ||
    (catalogue.kind === 'failed' && (catalogue.reason === 'unavailable' || catalogue.reason === 'rate-limited'));

  useLayoutEffect(() => {
    setDetail((previous) => visible && previous?.service === service ? previous : undefined);
  }, [service, visible]);

  useLayoutEffect(() => {
    if (!visible || !readLogs || !owner.dataOwnerId || owner.generation <= 0 || (!directory && service === undefined)) return;
    let disposed = false;
    let timer: number | undefined;
    let delay = MEKA_LOG_REFRESH_MS;
    let mekaPendingId: string | undefined;
    const current = () => !disposed && isWindowShown() && isDataOwnerGenerationCurrent(owner);
    const schedule = (waitMs: number) => {
      timer = window.setTimeout(() => void read(), Math.min(waitMs, MEKA_LOG_MAX_TIMER_MS));
    };

    const read = async () => {
      if (!current()) return;
      const cooldown = retryAt.current - Date.now();
      if (cooldown > 0) {
        schedule(cooldown);
        return;
      }

      const requestedOccupancy = occupancy.current;

      const mekaRequestId = crypto.randomUUID();
      mekaPendingId = mekaRequestId;
      const result = await readLogs({
        workspaceId, ownerGeneration: owner.generation, mekaRequestId, ...(service === undefined ? {} : { service }),
      }).catch((error: unknown): MekaWorkspaceServerLogsResult => error instanceof Error &&
        error.message.includes(`No handler registered for '${PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS}'`)
        ? MEKA_LOG_UNSUPPORTED : { kind: 'failed', reason: 'invalid' });
      mekaPendingId = undefined;
      if (!current()) return;

      if (result.kind === 'unsupported') {
        setCatalogue(result);
        setDetail(undefined);
        return;
      }
      if (result.kind === 'failed') {
        if (result.reason === 'unknown-service' && service !== undefined && !mekaRefreshMissingService.current) {
          mekaRefreshMissingService.current = true;
          setCatalogue(undefined);
          setDetail(undefined);
          return;
        }
        if (result.reason === 'auth' || result.reason === 'forbidden' || result.reason === 'not-occupied' ||
            result.reason === 'not-found') {
          setCatalogue({ ...result, deniedAtRevision: requestedOccupancy });
          setDetail(undefined);
          // The workspace may have been occupied while the original directory request was pending.
          if (service === undefined && result.reason === 'not-occupied' && occupancy.current > requestedOccupancy) {
            schedule(0);
          }
          return;
        }
        if (service === undefined) {
          setCatalogue(result);
        } else {
          setDetail((previous) => ({
            service,
            snapshot: (result.reason === 'unavailable' || result.reason === 'rate-limited') &&
              previous?.service === service ? previous.snapshot : undefined,
            failure: result.reason,
          }));
        }
        if (result.reason === 'rate-limited') {
          retryAt.current = result.retryAt;
          schedule(Math.max(MEKA_LOG_REFRESH_MS, retryAt.current - Date.now()));
          return;
        }
        if (result.reason !== 'unavailable') return;
        delay = Math.min(delay * 2, MEKA_LOG_MAX_BACKOFF_MS);
      } else {
        setCatalogue({ kind: 'ready', services: result.services });
        if (!result.selected) {
          if (mekaRefreshMissingService.current) mekaSelectService(result.services[0] ?? '');
          return;
        }
        mekaRefreshMissingService.current = false;
        setDetail({ service: result.selected.service, snapshot: result.selected });
        delay = MEKA_LOG_REFRESH_MS;
      }
      schedule(delay);
    };

    void read();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      if (mekaPendingId) void mekaCancel?.(mekaPendingId).catch(() => undefined);
    };
  }, [directory, mekaCancel, mekaSelectService, owner, readLogs, service, visible, workspaceId]);

  return {
    catalogue: readLogs ? catalogue : MEKA_LOG_UNSUPPORTED,
    detail: service !== undefined && detail?.service === service ? detail : undefined,
    mekaSelectServiceManually(name: string) {
      mekaRefreshMissingService.current = false;
      mekaSelectService(name);
    },
  };
}
