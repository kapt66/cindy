import { randomUUID } from 'node:crypto';
import { createIpcError } from '../../shared/ipc-errors.js';
import {
  MEKA_WORKSPACE_RELEASE_MODES,
  MEKA_WORKSPACE_RELEASE_RESOURCE_KINDS,
  MEKA_WORKSPACE_RELEASE_RUN_STATES,
  type MekaWorkspaceReleaseExpected,
  type MekaWorkspaceReleaseFailure,
  type MekaWorkspaceReleaseOccupancy,
  type MekaWorkspaceReleaseResource,
  type MekaWorkspaceReleaseRun,
  type ReadMekaWorkspaceReleaseRequest,
  type ReadMekaWorkspaceReleaseResult,
  type ReleaseMekaWorkspaceWithTeardownRequest,
  type ReleaseMekaWorkspaceWithTeardownResult,
} from '../../shared/meka-workspace-release.js';
import { PSB_CINDY_ROUTES } from '../../shared/psb-remote-workspace.js';
import { redact } from '../log-upload/redact.js';

const MEKA_CONFIRMATION_LIMIT = 64;
const MEKA_CONFIRMATION_TTL_MS = 5 * 60_000;
const MEKA_RELEASE_CONFLICT_CODES = [
  'RELEASE_CONFIRM_REQUIRED', 'RELEASE_IN_PROGRESS', 'RELEASE_BLOCKED',
  'WORKSPACE_RESIDUAL_UNRESOLVED', 'OCCUPANCY_CHANGED',
] as const;

type MekaReleaseSnapshot = Omit<Extract<ReadMekaWorkspaceReleaseResult, { kind: 'ready' }>, 'confirmationId'>;
type MekaReleaseScope = {
  confirmation: { id: string; expiresAt: number; snapshot: MekaReleaseSnapshot } | null;
  attempt?:
    | { phase: 'pending' | 'unknown'; snapshot: MekaReleaseSnapshot }
    | { phase: 'accepted'; releaseId: string; expected: MekaWorkspaceReleaseExpected };
};
type MekaReleaseHttpResult =
  | { status: number; data: unknown; error: unknown }
  | 'auth' | 'scope-changed' | 'unavailable' | 'invalid';

interface MekaReleaseTransport {
  scope(workspaceId: string): string | null;
  request(path: string, canSend: () => boolean, expected?: MekaWorkspaceReleaseExpected): Promise<MekaReleaseHttpResult>;
}

function mekaReleaseRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function mekaReleaseId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function mekaReleaseNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function mekaReleaseText(value: unknown, max = 512): string | null {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  return redact(value);
}

export function mekaLegacyReleaseConflict(code: string, message: string | null): string | null {
  if (!mekaReleaseMember(MEKA_RELEASE_CONFLICT_CODES, code)) return null;
  const detail = mekaReleaseText(message);
  return detail ? `${code}: ${detail}` : code;
}

function mekaReleaseMember<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function mekaReleaseExpected(value: unknown): MekaWorkspaceReleaseExpected | null {
  const row = mekaReleaseRecord(value);
  if (!row) return null;
  const { personId, occupiedAt } = row;
  if (personId === null && occupiedAt === null) return { personId, occupiedAt };
  return mekaReleaseId(personId) && mekaReleaseNumber(occupiedAt) ? { personId, occupiedAt } : null;
}

export function readMekaWorkspaceReleasePayload(value: unknown): ReadMekaWorkspaceReleaseRequest | null {
  const row = mekaReleaseRecord(value);
  if (!row || Object.keys(row).some((key) => key !== 'workspaceId' && key !== 'expectedReleaseId')) return null;
  const { workspaceId, expectedReleaseId } = row;
  if (!mekaReleaseId(workspaceId)) return null;
  return expectedReleaseId === undefined ? { workspaceId }
    : mekaReleaseId(expectedReleaseId) ? { workspaceId, expectedReleaseId } : null;
}

export function readMekaWorkspaceReleaseConfirmation(value: unknown): ReleaseMekaWorkspaceWithTeardownRequest | null {
  const row = mekaReleaseRecord(value);
  if (!row || Object.keys(row).some((key) =>
    key !== 'workspaceId' && key !== 'expected' && key !== 'confirmationId')) return null;
  const { workspaceId, confirmationId } = row;
  const raw = mekaReleaseRecord(row.expected);
  if (!raw || Object.keys(raw).length !== 2) return null;
  const expected = mekaReleaseExpected(raw);
  return mekaReleaseId(workspaceId) && mekaReleaseId(confirmationId) && expected
    ? { workspaceId, confirmationId, expected } : null;
}

function mekaReleaseOccupancy(value: unknown): MekaWorkspaceReleaseOccupancy | null {
  const row = mekaReleaseRecord(value);
  const expected = mekaReleaseExpected(value);
  if (!row || !expected) return null;
  const { isMine, canRelease } = row;
  const name = mekaReleaseText(row.name, 128);
  if (name === null || typeof isMine !== 'boolean' || typeof canRelease !== 'boolean' ||
      (isMine && !canRelease) || (expected.personId === null && canRelease)) return null;
  return { ...expected, name, isMine, canRelease };
}

function mekaReleaseResources(value: unknown): readonly MekaWorkspaceReleaseResource[] | null {
  if (!Array.isArray(value) || value.length > 16) return null;
  const resources: MekaWorkspaceReleaseResource[] = [];
  for (const item of value) {
    const row = mekaReleaseRecord(item);
    if (!row) return null;
    const { kind, state, count } = row;
    const kindZh = mekaReleaseText(row.kindZh, 128);
    const reasonZh = mekaReleaseText(row.reasonZh);
    if (!mekaReleaseMember(MEKA_WORKSPACE_RELEASE_RESOURCE_KINDS, kind) || kindZh === null ||
        (state !== 'cleared' && state !== 'pending' && state !== 'unknown') ||
        !mekaReleaseNumber(count)) return null;
    resources.push({ kind, kindZh, state, count, reasonZh });
  }
  return resources;
}

function mekaReleaseRun(value: unknown, workspaceId: string): MekaWorkspaceReleaseRun | null {
  const row = mekaReleaseRecord(value);
  if (!row || row.workspaceId !== workspaceId) return null;
  const { releaseId, mode, state, startedAt, heartbeatAt, finishedAt, elapsedMs, residualCount, clientOnline } = row;
  const phase = mekaReleaseText(row.phase, 32);
  const phaseZh = mekaReleaseText(row.phaseZh);
  const actorName = mekaReleaseText(row.actorName, 128);
  const resources = mekaReleaseResources(row.resources);
  if (!mekaReleaseId(releaseId) || !mekaReleaseMember(MEKA_WORKSPACE_RELEASE_MODES, mode) ||
      !mekaReleaseMember(MEKA_WORKSPACE_RELEASE_RUN_STATES, state) ||
      !mekaReleaseNumber(startedAt) || !mekaReleaseNumber(heartbeatAt) ||
      (finishedAt !== null && !mekaReleaseNumber(finishedAt)) ||
      (state === 'running') !== (finishedAt === null) ||
      !mekaReleaseNumber(elapsedMs) || !mekaReleaseNumber(residualCount) ||
      typeof clientOnline !== 'boolean' || !phase || !phaseZh || actorName === null || !resources) return null;
  return { workspaceId, releaseId, mode, state, startedAt, heartbeatAt, finishedAt, elapsedMs, residualCount,
    clientOnline, phase, phaseZh, actorName, resources, errorZh: mekaReleaseText(row.errorZh) };
}

function mekaReleaseFailure(
  error: unknown, workspaceId: string, status: number,
): MekaWorkspaceReleaseFailure {
  const row = mekaReleaseRecord(error);
  const details = mekaReleaseRecord(row?.details);
  const code = row?.code;
  if (status === 401) return { code: 'AUTH_REQUIRED' };
  if (status === 403) return { code: 'FORBIDDEN' };
  if (status === 404) return { code: 'NOT_FOUND' };
  if (status !== 409) return { code: 'REQUEST_REJECTED' };
  if (details?.workspaceId !== workspaceId) return { code: 'INVALID_RESPONSE' };
  if (code === 'CLIENT_OFFLINE' && details.code === code) return { code };
  if (details.code !== code) return { code: 'INVALID_RESPONSE' };
  switch (code) {
    case 'RELEASE_CONFIRM_REQUIRED': {
      const resources = mekaReleaseResources(details.resources);
      const loss = details.lossZh;
      if (resources && Array.isArray(loss) && loss.length <= 16) {
        const lossZh = loss.map((line) => mekaReleaseText(line));
        if (lossZh.every((line) => line !== null)) return { code, resources, lossZh };
      }
      break;
    }
    case 'RELEASE_IN_PROGRESS':
      return { code, releaseId: mekaReleaseId(details.releaseId) ? details.releaseId : null,
        actorName: mekaReleaseText(details.actorName, 128),
        startedAt: mekaReleaseNumber(details.startedAt) ? details.startedAt : null,
        elapsedMs: mekaReleaseNumber(details.elapsedMs) ? details.elapsedMs : null,
        phase: mekaReleaseText(details.phase, 32) };
    case 'RELEASE_BLOCKED': {
      const { releaseId } = details;
      const resources = mekaReleaseResources(details.resources);
      const reasonZh = mekaReleaseText(details.reasonZh);
      const phase = mekaReleaseText(details.phase, 32);
      if (mekaReleaseId(releaseId) && resources && reasonZh && phase) {
        return { code, releaseId, resources, reasonZh, phase };
      }
      break;
    }
    case 'WORKSPACE_RESIDUAL_UNRESOLVED': {
      const items = mekaReleaseResources(details.items);
      const nextZh = mekaReleaseText(details.nextZh);
      if (items && nextZh) return { code, items, nextZh };
      break;
    }
    case 'OCCUPANCY_CHANGED':
      return { code, occupancy: mekaReleaseOccupancy(details.occupancy) };
    default:
      return { code: 'REQUEST_REJECTED' };
  }
  return { code: 'INVALID_RESPONSE' };
}

function mekaReleaseRejected(reason: MekaWorkspaceReleaseFailure) {
  return { kind: 'rejected', reason } as const;
}

function mekaReleaseAbsentRoute(status: number, error: unknown, method: string, path: string): boolean {
  const row = mekaReleaseRecord(error);
  return status === 404 && row?.code === 'NOT_FOUND' && row.message === `No route for ${method} ${path}.`;
}

function mekaReleaseRejectedByServer(status: number, error: unknown): boolean {
  const code = mekaReleaseRecord(error)?.code;
  switch (status) {
    case 400: return code === 'BAD_REQUEST' || code === 'VALIDATION_FAILED';
    case 401: return code === 'AUTH_REQUIRED' || code === 'AUTH_INVALID' || code === 'AUTH_EXPIRED';
    case 403: return code === 'FORBIDDEN' || code === 'IDENTITY_NOT_LINKED';
    case 404: return code === 'NOT_FOUND';
    case 409: return mekaReleaseMember(MEKA_RELEASE_CONFLICT_CODES, code) || code === 'CLIENT_OFFLINE';
    default: return false;
  }
}

function mekaReleaseSameLock(left: MekaWorkspaceReleaseExpected, right: MekaWorkspaceReleaseExpected): boolean {
  return left.personId === right.personId && left.occupiedAt === right.occupiedAt;
}

function mekaReleaseSameRun(left: MekaReleaseSnapshot, right: MekaReleaseSnapshot): boolean {
  return left.release?.releaseId === right.release?.releaseId &&
    left.release?.state === right.release?.state && left.release?.mode === right.release?.mode;
}

function mekaReleaseResourceFacts(snapshot: MekaReleaseSnapshot) {
  const signature = (items: readonly MekaWorkspaceReleaseResource[]) =>
    items.map(({ kind, state, count }) => JSON.stringify([kind, state, count])).sort();
  return JSON.stringify([signature(snapshot.release?.resources ?? []), signature(snapshot.residuals)]);
}

function mekaReleaseMode(snapshot: MekaReleaseSnapshot): MekaWorkspaceReleaseRun['mode'] | null {
  if (snapshot.release?.state === 'running') return null;
  if (snapshot.occupancy.canRelease) return snapshot.occupancy.isMine ? 'release' : 'admin-release';
  if (snapshot.occupancy.personId === null && snapshot.canRetry && snapshot.residuals.length > 0) return 'reconcile';
  return null;
}

export function createMekaWorkspaceRelease(transport: MekaReleaseTransport) {
  const scopes = new Map<string, MekaReleaseScope>();

  async function readMekaReleaseSnapshot(
    workspaceId: string, canSend: () => boolean,
  ): Promise<MekaReleaseSnapshot | Exclude<ReadMekaWorkspaceReleaseResult, { kind: 'ready' }>> {
    const path = PSB_CINDY_ROUTES.mekaWorkspaceOccupancy(workspaceId);
    const answer = await transport.request(path, canSend);
    if (answer === 'scope-changed' || !canSend()) return mekaReleaseRejected({ code: 'SCOPE_CHANGED' });
    if (answer === 'auth') return mekaReleaseRejected({ code: 'AUTH_REQUIRED' });
    if (answer === 'unavailable') return mekaReleaseRejected({ code: 'UNAVAILABLE' });
    if (answer === 'invalid') return mekaReleaseRejected({ code: 'INVALID_RESPONSE' });
    if (mekaReleaseAbsentRoute(answer.status, answer.error, 'GET', path)) return { kind: 'unsupported' };
    if (answer.status >= 500) return mekaReleaseRejected({ code: 'UNAVAILABLE' });
    if (answer.status !== 200) return mekaReleaseRejected(mekaReleaseFailure(answer.error, workspaceId, answer.status));
    const row = mekaReleaseRecord(answer.data);
    if (!row || row.workspaceId !== workspaceId) return mekaReleaseRejected({ code: 'INVALID_RESPONSE' });
    const occupancy = mekaReleaseOccupancy(row.occupancy);
    const release = mekaReleaseRun(row.release, workspaceId);
    const residuals = mekaReleaseResources(row.residuals);
    if (!occupancy || (!release && row.release !== null) || !residuals ||
        residuals.some((resource) => resource.state === 'cleared') ||
        typeof row.canRetry !== 'boolean') return mekaReleaseRejected({ code: 'INVALID_RESPONSE' });
    return { kind: 'ready', workspaceId, occupancy, release, residuals, canRetry: row.canRetry };
  }

  return {
    async readMekaWorkspaceRelease(input: ReadMekaWorkspaceReleaseRequest): Promise<ReadMekaWorkspaceReleaseResult> {
      const key = transport.scope(input.workspaceId);
      if (!key) return mekaReleaseRejected({ code: 'AUTH_REQUIRED' });
      const canSend = () => transport.scope(input.workspaceId) === key;
      const snapshot = await readMekaReleaseSnapshot(input.workspaceId, canSend);
      if (snapshot.kind !== 'ready') return snapshot;
      if (input.expectedReleaseId !== undefined) {
        if (snapshot.release?.releaseId !== input.expectedReleaseId) {
          return mekaReleaseRejected({ code: 'RELEASE_CHANGED' });
        }
        const scope = scopes.get(key);
        if (scope?.attempt?.phase === 'accepted' && scope.attempt.releaseId === input.expectedReleaseId &&
            snapshot.release.state !== 'running') delete scope.attempt;
        return { ...snapshot, confirmationId: null };
      }
      let scope = scopes.get(key);
      if (scope?.attempt?.phase === 'accepted') {
        const { expected, releaseId } = scope.attempt;
        if ((snapshot.release?.releaseId === releaseId && snapshot.release.state !== 'running') ||
            !mekaReleaseSameLock(expected, snapshot.occupancy)) {
          delete scope.attempt;
        } else if (snapshot.release?.releaseId !== releaseId) {
          return mekaReleaseRejected({ code: 'RELEASE_CHANGED' });
        }
      }
      if (scope?.attempt?.phase === 'unknown' &&
          mekaReleaseSameLock(scope.attempt.snapshot.occupancy, snapshot.occupancy) &&
          mekaReleaseSameRun(scope.attempt.snapshot, snapshot)) {
        return mekaReleaseRejected({ code: 'OUTCOME_UNKNOWN' });
      }
      if (scope?.attempt?.phase === 'unknown') delete scope.attempt;
      if (mekaReleaseMode(snapshot) === null || scope?.attempt) return { ...snapshot, confirmationId: null };
      if (!scope && scopes.size >= MEKA_CONFIRMATION_LIMIT) {
        for (const [oldKey, oldScope] of scopes) {
          if (!oldScope.attempt) { scopes.delete(oldKey); break; }
        }
        if (scopes.size >= MEKA_CONFIRMATION_LIMIT) return { ...snapshot, confirmationId: null };
      }
      if (!scope) {
        scope = { confirmation: null };
        scopes.set(key, scope);
      }
      const previous = scope.confirmation;
      if (previous && previous.expiresAt > Date.now() && mekaReleaseSameRun(previous.snapshot, snapshot) &&
          mekaReleaseSameLock(previous.snapshot.occupancy, snapshot.occupancy) &&
          mekaReleaseResourceFacts(previous.snapshot) === mekaReleaseResourceFacts(snapshot) &&
          mekaReleaseMode(previous.snapshot) === mekaReleaseMode(snapshot)) {
        return { ...snapshot, confirmationId: previous.id };
      }
      scope.confirmation = { id: randomUUID(), expiresAt: Date.now() + MEKA_CONFIRMATION_TTL_MS, snapshot };
      return { ...snapshot, confirmationId: scope.confirmation.id };
    },

    async prepareMekaTaskRelease(input: ReleaseMekaWorkspaceWithTeardownRequest) {
      const key = transport.scope(input.workspaceId);
      const scope = key ? scopes.get(key) : undefined;
      const confirmation = scope?.confirmation;
      const stale = () => createIpcError('PRECONDITION_FAILED', 'MEKA_TASK_CONFIRMATION_STALE');
      const mode = input.expected.personId === null ? 'reconcile' : 'release';
      if (!key || !scope || !confirmation || confirmation.id !== input.confirmationId ||
          !mekaReleaseSameLock(confirmation.snapshot.occupancy, input.expected) ||
          mekaReleaseMode(confirmation.snapshot) !== mode) throw stale();
      const current = () => transport.scope(input.workspaceId) === key && !scope.attempt &&
        scopes.get(key) === scope && scope.confirmation === confirmation && confirmation.expiresAt > Date.now();
      if (!current()) throw stale();
      const snapshot = await readMekaReleaseSnapshot(input.workspaceId, current);
      if (snapshot.kind !== 'ready' || !mekaReleaseSameLock(snapshot.occupancy, input.expected) ||
          !mekaReleaseSameRun(confirmation.snapshot, snapshot) || mekaReleaseMode(snapshot) !== mode ||
          mekaReleaseResourceFacts(confirmation.snapshot) !== mekaReleaseResourceFacts(snapshot) ||
          !current()) throw stale();
      const attempt = { phase: 'unknown', snapshot } as const;
      return {
        canSend() {
          if (!current()) return false;
          scope.confirmation = null;
          // A lost receipt must not authorize a second write against the same occupancy and run.
          scope.attempt = attempt;
          return true;
        },
        mekaOnRejected() {
          if (scope.attempt === attempt) delete scope.attempt;
        },
      };
    },

    async releaseMekaWorkspaceWithTeardown(input: ReleaseMekaWorkspaceWithTeardownRequest):
      Promise<ReleaseMekaWorkspaceWithTeardownResult> {
      const key = transport.scope(input.workspaceId);
      if (!key) return mekaReleaseRejected({ code: 'AUTH_REQUIRED' });
      const scope = scopes.get(key);
      const confirmation = scope?.confirmation;
      if (!scope || scope.attempt || !confirmation || confirmation.id !== input.confirmationId ||
          confirmation.expiresAt <= Date.now() || !mekaReleaseSameLock(confirmation.snapshot.occupancy, input.expected)) {
        return mekaReleaseRejected({ code: 'STALE_CONFIRMATION' });
      }
      scope.confirmation = null;
      scope.attempt = { phase: 'pending', snapshot: confirmation.snapshot };
      const canSend = () => transport.scope(input.workspaceId) === key;
      const finish = (result: ReleaseMekaWorkspaceWithTeardownResult) => {
        if (result.kind === 'unknown') scope.attempt = { phase: 'unknown', snapshot: confirmation.snapshot };
        else if (result.kind === 'accepted') {
          scope.attempt = { phase: 'accepted', releaseId: result.releaseId, expected: input.expected };
        }
        else delete scope.attempt;
        return result;
      };
      const snapshot = await readMekaReleaseSnapshot(input.workspaceId, canSend);
      if (snapshot.kind !== 'ready') return finish(snapshot);
      if (!mekaReleaseSameLock(snapshot.occupancy, input.expected)) {
        return finish(mekaReleaseRejected({ code: 'OCCUPANCY_CHANGED', occupancy: snapshot.occupancy }));
      }
      if (!mekaReleaseSameRun(confirmation.snapshot, snapshot)) {
        return finish(mekaReleaseRejected({ code: 'RELEASE_CHANGED' }));
      }
      const mode = mekaReleaseMode(snapshot);
      if (mode === null || mode !== mekaReleaseMode(confirmation.snapshot)) {
        return finish(mekaReleaseRejected({ code: 'FORBIDDEN' }));
      }
      const path = PSB_CINDY_ROUTES.mekaWorkspaceRelease(input.workspaceId);
      const answer = await transport.request(path, canSend, input.expected);
      if (answer === 'scope-changed') return finish(mekaReleaseRejected({ code: 'SCOPE_CHANGED' }));
      if (answer === 'auth') return finish(mekaReleaseRejected({ code: 'AUTH_REQUIRED' }));
      if (!canSend() || typeof answer === 'string') return finish({ kind: 'unknown' });
      if (mekaReleaseAbsentRoute(answer.status, answer.error, 'POST', path)) return finish({ kind: 'unsupported' });
      const row = mekaReleaseRecord(answer.data);
      if (answer.status === 200 && row?.workspaceId === input.workspaceId) {
        const occupancy = mekaReleaseOccupancy(row.occupancy);
        const release = mekaReleaseRun(row.release, input.workspaceId);
        const residuals = row.residuals === undefined ? [] : mekaReleaseResources(row.residuals);
        const matches = release && release.releaseId !== snapshot.release?.releaseId &&
          release.state === 'succeeded' && release.mode === mode;
        if (occupancy?.personId === null && residuals && residuals.every((item) => item.state !== 'cleared') &&
            (matches || row.release === undefined)) {
          return finish({ kind: 'settled', workspaceId: input.workspaceId, occupancy, release, residuals });
        }
      }
      if (answer.status === 202 && row?.workspaceId === input.workspaceId) {
        const { releaseId, attached } = row;
        const resources = mekaReleaseResources(row.resources);
        if (mekaReleaseId(releaseId) && releaseId !== snapshot.release?.releaseId && row.state === 'releasing' &&
            typeof attached === 'boolean' && row.mode === mode && resources) {
          return finish({ kind: 'accepted', workspaceId: input.workspaceId, releaseId, attached, mode, resources });
        }
      }
      if (mekaReleaseRejectedByServer(answer.status, answer.error)) {
        const failure = mekaReleaseFailure(answer.error, input.workspaceId, answer.status);
        if (failure.code !== 'INVALID_RESPONSE') return finish(mekaReleaseRejected(failure));
      }
      return finish({ kind: 'unknown' });
    },
  };
}
