import type { Session } from '@/lib/ccAgent.types';

export interface BuildContextUsageCreateOptsInput {
  session:
    | Pick<
        Session,
        | 'agentKind'
        | 'workingDir'
        | 'model'
        | 'orcaRole'
        | 'effort'
        | 'permissionMode'
        | 'remoteHostId'
        | 'sdkSessionId'
      >
    | null
    | undefined;
  fastMode: Session['fastMode'];
  userPrompt: string;
  makerMemoryEnabled: boolean;
  remoteDeviceId: string | null | undefined;
}

export function buildContextUsageCreateOpts({
  session,
  fastMode,
  userPrompt,
  makerMemoryEnabled,
  remoteDeviceId,
}: BuildContextUsageCreateOptsInput) {
  if (!session?.workingDir) return undefined;
  return {
    agentKind: session.agentKind === 'pi' ? ('pi' as const) : ('claude-code' as const),
    workingDir: session.workingDir,
    model: session.model,
    orcaRole: session.orcaRole ?? null,
    effort: session.effort,
    fastMode,
    permissionMode: session.permissionMode,
    userPrompt,
    ...(remoteDeviceId ? {} : { makerMemoryEnabled }),
    displayReasoning: 'summarized' as const,
    ...(session.remoteHostId ? { remoteHostId: session.remoteHostId } : {}),
    ...(session.sdkSessionId ? { resumeSessionId: session.sdkSessionId } : {}),
  };
}
