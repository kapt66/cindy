import type { McpProvider, McpProviderContext } from '@cindy/maker-core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import {
  isMekaHostSubmitRelativePath, isMekaHostSubmitRunId, isMekaJiraKey,
  type MekaHostSubmitArtifact, type MekaHostSubmitFailure, type MekaHostSubmitRunView, type MekaSubmitStatusResult,
} from '../../shared/mekaHostSubmit.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { getActiveDataOwnerPushStamp, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { sessions } from '../localDb/schema.js';
import type { MekaHostSubmitService } from '../meka-submit/mekaSubmitEngine.js';

const mekaSubmitName = 'meka_submit';
const mekaSubmitResponseBudgetMs = 750;
const mekaSubmitTargetLimit = 64;
const mekaId = z.string().min(1).max(128).refine(isMekaHostSubmitRunId);
const mekaText = (max: number) => z.string().max(max)
  .refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const mekaAnalysis = z.strictObject({
  headline: mekaText(300), note: mekaText(1200), hints: z.array(mekaText(300)).max(24), basis: mekaText(300).optional(),
});
const mekaReviewers = z.array(z.string().max(200)).max(20);
const mekaSubmitSchemas = {
  meka_submit_open: z.strictObject({
    touchedFiles: z.array(mekaText(2000).min(1)).max(128).optional(),
    ticketHint: mekaText(2000).optional(), reviewersHint: mekaReviewers.optional(),
    brief: mekaText(1000).optional(), summary: mekaText(3600).optional(), analysis: mekaAnalysis.optional(),
  }),
  meka_submit_status: z.strictObject({ runId: mekaId.optional() }),
  meka_submit_update: z.strictObject({
    runId: mekaId, revision: z.number().int().nonnegative(),
    suggestedTicket: mekaText(64).refine(isMekaJiraKey).optional(),
    suggestedReviewers: mekaReviewers.optional(), suggestedSummary: mekaText(3600).optional(),
    suggestedFiles: z.record(mekaText(512).min(1), z.array(z.string().refine(isMekaHostSubmitRelativePath)).max(128))
      .refine(value => Object.keys(value).length <= mekaSubmitTargetLimit).optional(),
    analysis: mekaAnalysis.optional(), resumeToUser: z.boolean().optional(),
  }),
};
type MekaSubmitTool = keyof typeof mekaSubmitSchemas;

const mekaSubmitDescriptions: Record<MekaSubmitTool, string> = {
  meka_submit_open: 'Open the native submission card for this task. Provide only semantic hints. The host collects workspace facts in the background and waits for the user to confirm.',
  meka_submit_status: 'Read the current native submission draft, progress, or receipt for this task. Does not refresh workspace facts.',
  meka_submit_update: 'Suggest edits to a draft in agent_assist. Use the current runId and revision. suggestedFiles maps target keys to selected relative paths. Set resumeToUser to return control to the user.',
};
const mekaSubmitTools = (Object.keys(mekaSubmitSchemas) as MekaSubmitTool[]).map(name => ({
  name, description: mekaSubmitDescriptions[name],
  inputSchema: { ...z.toJSONSchema(mekaSubmitSchemas[name]), type: 'object' as const },
  annotations: { readOnlyHint: name === 'meka_submit_status', destructiveHint: false },
}));

function mekaProjectSession(context: McpProviderContext): boolean {
  const projectId = context.vendorOptions?.mekaProjectId;
  return typeof projectId === 'string' && projectId.trim().length > 0;
}

function mekaKnownSubmitSession(context: McpProviderContext): boolean {
  return isMekaHostSubmitRunId(context.sessionId) &&
    (mekaProjectSession(context) || !!parsePsbRemoteHostId(context.remoteHostId));
}

function mekaSubmitOwner() {
  const snapshot = getCurrentDbClientSnapshot();
  const stamp = getActiveDataOwnerPushStamp();
  if (!snapshot || snapshot.userId !== stamp.dataOwnerId || isAppSessionBoundaryPending()) return;
  return {
    snapshot,
    isCurrent() {
      const current = getActiveDataOwnerPushStamp();
      return !isAppSessionBoundaryPending() && stamp.dataOwnerId === current.dataOwnerId
        && stamp.ownerGeneration === current.ownerGeneration && snapshot === getCurrentDbClientSnapshot();
    },
  };
}

async function mekaAuthorizedSession(context: McpProviderContext, owner: NonNullable<ReturnType<typeof mekaSubmitOwner>>) {
  const { sessionId, remoteHostId } = context;
  if (!owner.isCurrent() || !isMekaHostSubmitRunId(sessionId)) return;
  if (mekaProjectSession(context)) return sessionId;
  if (remoteHostId && !parsePsbRemoteHostId(remoteHostId)) return;
  try {
    const row = await owner.snapshot.client.drizzle.select({ remoteHostId: sessions.remoteHostId })
      .from(sessions).where(eq(sessions.id, sessionId)).get();
    if (owner.isCurrent() && parsePsbRemoteHostId(row?.remoteHostId)
      && (!remoteHostId || remoteHostId === row?.remoteHostId)) return sessionId;
  } catch {
    // The original account DB can become unavailable while a request is pending.
  }
}

function mekaSubmitResult(payload: object, isError = false) {
  return {
    structuredContent: { ...payload },
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

function mekaSubmitError(code: string, message: string) {
  return mekaSubmitResult({ ok: false, code, message }, true);
}

function mekaReceiptUrl(value: string | undefined): string | undefined {
  if (!value || value.length > 2000) return;
  const url = URL.parse(value);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
  url.search = '';
  url.hash = '';
  return url.href;
}

function mekaArtifact(artifact: MekaHostSubmitArtifact) {
  return {
    reviewId: artifact.reviewId, changeList: artifact.changeList,
    registrationStatus: artifact.registrationStatus,
    url: mekaReceiptUrl(artifact.mergeRequestUrl ?? artifact.artifactUrl),
  };
}

const mekaNextSteps: Record<MekaHostSubmitRunView['status'], string> = {
  collecting: 'return_to_user', ready: 'await_user_confirmation', needs_input: 'return_to_user',
  agent_assist: 'suggest_edits', executing: 'wait_for_host', waiting_dependency: 'return_to_user',
  failed_recoverable: 'return_to_user', outcome_unknown: 'return_to_user', completed: 'done', cancelled: 'done',
};

function mekaFailureSummary(failure: MekaHostSubmitFailure | null | undefined) {
  if (!failure) return undefined;
  return {
    code: failure.code,
    outcomeKnown: failure.outcomeKnown,
    ...(failure.targetKey ? { targetKey: failure.targetKey } : {}),
  };
}

function mekaSnapshot(result: MekaSubmitStatusResult) {
  if (!result.ok) {
    // Provider responses and transport errors can include paths or credentials.
    return mekaSubmitError(result.failure.code, 'The host could not complete this draft operation. Check the native submission card.');
  }
  const run = result.run;
  if (!run) return mekaSubmitResult({ ok: true, run: null, nextStep: 'no_run' });
  const targets = Array.isArray(run.targets) ? run.targets : [];
  const receiptTargets = Array.isArray(run.receipt?.targets) ? run.receipt.targets : [];
  const failure = mekaFailureSummary(run.failure);
  return mekaSubmitResult({
    ok: true, runId: run.runId, status: run.status, revision: run.revision,
    nextStep: mekaNextSteps[run.status], canConfirm: run.canConfirm,
    jiraKey: run.ticket?.key, missingItems: Array.isArray(run.missingItems) ? run.missingItems : [],
    ...(failure ? { failure } : {}),
    targetCount: targets.length,
    targets: targets.slice(0, mekaSubmitTargetLimit).map(target => {
      const targetFailure = mekaFailureSummary(target.failure);
      return {
        targetKey: target.targetKey, kind: target.kind, status: target.status,
        selectedCount: Array.isArray(target.selectedPaths) ? target.selectedPaths.length : 0,
        ...(target.artifact ? { artifact: mekaArtifact(target.artifact) } : {}),
        ...(targetFailure ? { failure: targetFailure } : {}),
      };
    }),
    ...(run.receipt ? { receipt: {
      status: run.receipt.status, jiraKey: run.receipt.jiraKey,
      trackingUrl: mekaReceiptUrl(run.receipt.trackingUrl),
      targets: receiptTargets.slice(0, mekaSubmitTargetLimit).map(target => ({
        targetKey: target.targetKey, status: target.status, ...mekaArtifact(target),
      })),
    } } : {}),
  });
}

export type MekaSubmitService = Pick<MekaHostSubmitService, 'openRun' | 'getSessionSnapshot' | 'applyAgentAssist'>;

export function createMekaSubmitMcpProvider(
  isBootstrap: (context: McpProviderContext) => boolean,
  getService: () => MekaSubmitService | undefined,
): McpProvider {
  return {
    name: mekaSubmitName,
    isEnabled: context => isBootstrap(context) || mekaKnownSubmitSession(context.getSessionContext?.() ?? context),
    toClaudeSdkConfig(context) {
      const boundOwner = context.sessionId ? mekaSubmitOwner() : undefined;
      const requestOwner = () => context.sessionId ? boundOwner : mekaSubmitOwner();
      const server = new McpServer({ name: mekaSubmitName, version: '1.0.0' }, { capabilities: { tools: {} } });
      server.server.setRequestHandler(ListToolsRequestSchema, async () => {
        const owner = requestOwner();
        if (context.sessionId && !owner?.isCurrent()) return { tools: [] };
        const session = context.getSessionContext?.() ?? context;
        if (mekaKnownSubmitSession(session)) return { tools: mekaSubmitTools };
        return { tools: owner && await mekaAuthorizedSession(session, owner) && owner.isCurrent() ? mekaSubmitTools : [] };
      });
      server.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const activeContext = context.getSessionContext?.();
        // The process bridge can supply a startup context for discovery. Only
        // its live request context may authorize a call.
        const sessionContext = activeContext ?? (context.agentKind === 'claude-code' || !context.getSessionContext ? context : undefined);
        const owner = requestOwner();
        const sessionId = owner && sessionContext && await mekaAuthorizedSession(sessionContext, owner);
        if (!owner || !sessionId) return mekaSubmitError('session_unavailable', 'Meka Submit requires an active Meka or PSB workspace task.');
        const identityError = () => mekaSubmitError('identity_unavailable', 'The active account changed.');
        const dispatch = async <T extends object>(schema: z.ZodType<T>,
          invoke: (service: MekaSubmitService, args: T) => Promise<MekaSubmitStatusResult>,
        ) => {
          const args = schema.safeParse(params.arguments ?? {});
          if (!args.success) return mekaSubmitError('invalid_input', 'Arguments do not match this Meka Submit tool schema.');

          const work = Promise.resolve().then(async () => {
            if (!owner.isCurrent()) return identityError();
            const service = getService();
            if (!service) return mekaSubmitError('unavailable', 'Meka Submit is unavailable on this host.');
            const result = await invoke(service, args.data);
            return owner.isCurrent() ? mekaSnapshot(result) : identityError();
          }).catch(() => mekaSubmitError('unavailable', 'Meka Submit could not finish this draft operation. Check the native submission card.'));
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            // The engine owns the in-flight operation. A slow prefill or
            // suggestion refresh can still finish after this acknowledgement.
            return await Promise.race([work, new Promise<ReturnType<typeof mekaSubmitResult>>(resolve => {
              timer = setTimeout(() => resolve(owner.isCurrent() ? mekaSubmitResult({
                ok: true, pending: true, nextStep: 'check_status_if_needed',
                ...('runId' in args.data ? { runId: args.data.runId } : {}),
              }) : identityError()), mekaSubmitResponseBudgetMs);
            })]);
          } finally {
            clearTimeout(timer);
          }
        };

        switch (params.name) {
          case 'meka_submit_open':
            return dispatch(mekaSubmitSchemas.meka_submit_open, (service, args) => service.openRun(sessionId, args));
          case 'meka_submit_status':
            return dispatch(mekaSubmitSchemas.meka_submit_status, (service, args) => service.getSessionSnapshot(sessionId, args.runId));
          case 'meka_submit_update':
            return dispatch(mekaSubmitSchemas.meka_submit_update, (service, args) => service.applyAgentAssist(sessionId, {
              runId: args.runId, revision: args.revision, suggestedTicketKey: args.suggestedTicket,
              suggestedFilesByTarget: args.suggestedFiles, suggestedReviewers: args.suggestedReviewers,
              summary: args.suggestedSummary, analysis: args.analysis, resumeToUser: args.resumeToUser,
            }));
          default:
            return mekaSubmitError('unknown_tool', 'Unknown Meka Submit tool.');
        }
      });
      return { type: 'sdk', name: mekaSubmitName, instance: server };
    },
  };
}
