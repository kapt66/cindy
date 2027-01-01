import { MEKA_SUBMIT_PROVIDER_ID } from '../mcp-integrations/mekaVcsMcpCore.js';
import { mekaDefaultRoleId, type MekaRoleMcpEntry } from '../../shared/meka-projects.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import type { MakerSessionCreateOpts } from '../maker-ipc/sessionRequest.js';
import {
  resolveMekaPlatformRuntimeSkills,
  resolveMekaRuntimeConfig,
  type MekaRuntimeConfig,
  type MekaRuntimeSkill,
} from '../meka-projects/runtimeConfig.js';
import {
  hasMekaSkillSnapshotEntries,
  materializeMekaSkillSnapshot,
  type MekaSkillSnapshot,
} from '../meka-projects/skillSnapshot.js';
import { prepareMekaRuntimeMcp } from '../mcp-integrations/meka-runtime-mcp.js';
import { createLogger } from '../logger.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { emptyMekaRuntimeResult } from './mekaApplyPlan.js';
import {
  MEKA_SESSION_PROMPT_MARKER,
  mekaProjectReferencesPrompt,
  mekaSessionPrompt,
  roleContextPrompt,
} from './mekaPrompts.js';
import { getMekaSessionPromptSource } from './mekaSessionPromptSource.js';
import {
  createMekaPromptSegment,
  type AppliedMekaRuntimeConfig,
  type ApplyMekaRuntimeConfigDeps,
  type MekaInjectionInput,
  type MekaInjectionPlan,
  type MekaInlineMcpConfig,
  type MekaNativeSkillMount,
  type MekaPromptSegment,
  type MekaPromptSegmentId,
  type MekaPsbWorkspaceContext,
  type MekaSessionBindingPatch,
  type MekaSessionWorkspaceType,
  type PersistedMekaSessionBinding,
} from './mekaInjectionTypes.js';

type MaterializeSkillSnapshot = NonNullable<
  ApplyMekaRuntimeConfigDeps['materializeSkillSnapshot']
>;

type VendorOptionPatches = Array<Record<string, unknown>>;

interface MekaPlanBuilder {
  readonly segments: MekaPromptSegment[];
  readonly patches: VendorOptionPatches;
  sessionBindingPatch: MekaSessionBindingPatch | null;
  pushSegment(id: MekaPromptSegmentId, text: string | null): void;
  hasMarker(marker: string): boolean;
}

function assertMekaUserPromptType(userPrompt: unknown): void {
  if (userPrompt === undefined || userPrompt === null) return;
  if (typeof userPrompt === 'string') return;
  throwIpcError('INVALID_PARAMS', 'Meka session userPrompt must be a string when provided');
}

function createPlanBuilder(originalPrompt: unknown): MekaPlanBuilder {
  let accumulated = typeof originalPrompt === 'string' ? originalPrompt : '';
  const segments: MekaPromptSegment[] = [];
  const patches: VendorOptionPatches = [];
  return {
    segments,
    patches,
    sessionBindingPatch: null,
    pushSegment(id, text) {
      if (!text) return;
      segments.push(createMekaPromptSegment(id, text));
      accumulated = [text.trim(), accumulated.trim()].filter(Boolean).join('\n\n');
    },
    hasMarker(marker) {
      return accumulated.includes(marker);
    },
  };
}

function buildPlan(input: {
  frozen: boolean;
  builder: MekaPlanBuilder;
  materialized: boolean;
  skillSnapshot: MekaSkillSnapshot | null;
  nativeSkill: MekaNativeSkillMount | null;
  mcp: { providerIds: string[]; inlineConfigs: MekaInlineMcpConfig[] };
  platformSkillsCount: number;
  rewriteVendorOptions: boolean;
  result: AppliedMekaRuntimeConfig;
}): MekaInjectionPlan {
  return {
    frozen: input.frozen,
    promptSegments: input.builder.segments,
    sessionBindingPatch: input.builder.sessionBindingPatch,
    vendorOptionsPatch: Object.assign({}, ...input.builder.patches),
    rewriteVendorOptions: input.rewriteVendorOptions,
    skills: input.materialized
      ? { snapshot: input.skillSnapshot, revision: input.skillSnapshot?.revision ?? null }
      : null,
    nativeSkill: input.nativeSkill,
    mcp: input.mcp,
    platformSkillsCount: input.platformSkillsCount,
    diagnostics: {},
    result: input.result,
  };
}

async function materializeSkillSnapshotOrThrow(
  materialize: MaterializeSkillSnapshot,
  sessionId: string,
  skills: readonly MekaRuntimeConfig['skills'][number][],
): Promise<MekaSkillSnapshot | null> {
  try {
    return await materialize(sessionId, skills);
  } catch (error) {
    throwIpcError(
      'INVALID_PARAMS',
      `Meka native Skill snapshot failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function nativeSkillMount(
  opts: MakerSessionCreateOpts,
  snapshot: MekaSkillSnapshot | null,
): MekaNativeSkillMount | null {
  if (!snapshot || !hasMekaSkillSnapshotEntries(snapshot) || opts.remoteHostId) return null;
  return { pluginPath: snapshot.pluginPath, revision: snapshot.revision };
}

const MEKA_PLATFORM_MCP: MekaRoleMcpEntry = {
  id: 'mcp-router',
  providerId: 'mcp-router',
  enabled: true,
};

function mergePlatformSkills(
  current: readonly MekaRuntimeSkill[],
  platform: readonly MekaRuntimeSkill[],
): MekaRuntimeSkill[] {
  const merged = new Map(current.map((skill) => [skill.id, skill]));
  for (const skill of platform) merged.set(skill.id, skill);
  return [...merged.values()];
}

function mergePlatformMcp(current: readonly MekaRoleMcpEntry[]): MekaRoleMcpEntry[] {
  const entries: MekaRoleMcpEntry[] = [MEKA_PLATFORM_MCP,
    { id: MEKA_SUBMIT_PROVIDER_ID, providerId: MEKA_SUBMIT_PROVIDER_ID, enabled: true }];
  return [...entries.filter(required => !current.some(entry => 'providerId' in entry &&
    'providerId' in required && entry.providerId === required.providerId && entry.enabled !== false)), ...current];
}

export const MEKA_PSB_WORKSPACE_VCS_MARKER = '[MEKA_PSB_WORKSPACE_VCS]';
const PSB_WORKSPACE_CONTEXT_RESOLVE_TIMEOUT_MS = 5_000;
const log = createLogger('meka-injection');

function mekaPsbWorkspaceVcsPrompt(): string {
  return [
    MEKA_PSB_WORKSPACE_VCS_MARKER,
    '当前为 PSB 隔离远程工作区（零凭据，免 `p4 edit` / `p4 add`）。',
    '- 所有 Perforce 操作统一使用 `meka_p4_exec`（严禁在 Shell 直接执行 `p4`）。',
    '- Git 远端同步与操作统一使用 `meka_git_exec`（严禁在 Shell 直接执行 `git push` / `git fetch` / `git pull`）。',
    '- 提审统一使用 `meka_pick_review_info` + `meka_p4_request_review` / `meka_git_request_mr`；Git 提审前不要先执行 `git commit`，保持改动在工作区未提交状态。',
    '- 若工作区包含子目录 Git 仓或子模块，先用 `meka_review_lookup(mode: "instances")` 获取各仓库的 `instanceId` 与 `submodulePath`，逐仓独立确认并提审。',
    '- 严禁要求用户配置 P4 账号、SSH 私钥或 `p4 protect`。',
    '[/MEKA_PSB_WORKSPACE_VCS]',
  ].join('\n');
}

async function resolvePsbWorkspaceVcsPrompt(input: {
  psbSessionId: string;
  deps: ApplyMekaRuntimeConfigDeps;
  builder: MekaPlanBuilder;
}): Promise<string | null> {
  const { psbSessionId, deps, builder } = input;
  if (!deps.readPsbWorkspaceContext) return null;
  if (builder.hasMarker(MEKA_PSB_WORKSPACE_VCS_MARKER)) return null;
  let context: MekaPsbWorkspaceContext | null | undefined;
  let awaitedAsync = false;
  try {
    const raw = deps.readPsbWorkspaceContext(psbSessionId);
    if (raw && typeof (raw as PromiseLike<unknown>).then === 'function') {
      awaitedAsync = true;
      const timeoutMs = Math.max(
        1,
        deps.psbWorkspaceContextTimeoutMs ?? PSB_WORKSPACE_CONTEXT_RESOLVE_TIMEOUT_MS,
      );
      const lookup = Promise.resolve(raw);
      lookup.catch(() => {});
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        context = await Promise.race([
          lookup,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(
                new Error(`PSB workspace context lookup timed out after ${String(timeoutMs)}ms`),
              );
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    } else {
      context = raw as MekaPsbWorkspaceContext | null | undefined;
    }
  } catch (error) {
    log.warn('psb workspace context resolution failed for VCS prompt injection', {
      psbSessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (!context) {
    if (awaitedAsync) {
      log.warn('psb workspace context unavailable for VCS prompt injection', { psbSessionId });
    }
    return null;
  }
  if (context.isolationMode !== 'isolated' && context.ephemeral !== true) return null;
  return mekaPsbWorkspaceVcsPrompt();
}

async function resolveFrozenInjection(input: {
  opts: MakerSessionCreateOpts;
  deps: ApplyMekaRuntimeConfigDeps;
  sessionId: string;
  currentUserPrompt: unknown;
  materialize: MaterializeSkillSnapshot;
}): Promise<MekaInjectionPlan> {
  const { opts, deps, sessionId, currentUserPrompt, materialize } = input;
  assertMekaUserPromptType(opts.userPrompt);
  const builder = createPlanBuilder(currentUserPrompt);
  const psbSessionId = parsePsbRemoteHostId(opts.remoteHostId);
  if (psbSessionId) {
    const psbWorkspaceVcsPrompt = await resolvePsbWorkspaceVcsPrompt({
      psbSessionId,
      deps,
      builder,
    });
    if (psbWorkspaceVcsPrompt) builder.pushSegment('meka.psb-workspace-vcs', psbWorkspaceVcsPrompt);
  }

  if (!sessionId.trim()) {
    return buildPlan({
      frozen: true,
      builder,
      materialized: false,
      skillSnapshot: null,
      nativeSkill: null,
      mcp: { providerIds: [], inlineConfigs: [] },
      platformSkillsCount: 0,
      rewriteVendorOptions: false,
      result: emptyMekaRuntimeResult(),
    });
  }
  const skillSnapshot = await materializeSkillSnapshotOrThrow(materialize, sessionId, []);
  return buildPlan({
    frozen: true,
    builder,
    materialized: true,
    skillSnapshot,
    nativeSkill: nativeSkillMount(opts, skillSnapshot),
    mcp: { providerIds: [], inlineConfigs: [] },
    platformSkillsCount: 0,
    rewriteVendorOptions: false,
    result: { ...emptyMekaRuntimeResult(), skillSnapshot },
  });
}

function isFirstTopLevelLaunch(
  opts: MakerSessionCreateOpts,
  persisted: PersistedMekaSessionBinding | null,
): boolean {
  const orcaRole = opts.orcaRole ?? opts.vendorOptions?.orcaRole;
  if (orcaRole === 'worker') return false;
  if (persisted?.orcaRole === 'worker') return false;
  if (opts.resumeSessionId) return false;
  if (opts.parentSessionId || persisted?.parentSessionId) return false;
  const sdkSessionId = persisted?.sdkSessionId;
  if (
    typeof sdkSessionId === 'string' &&
    sdkSessionId.length > 0 &&
    sdkSessionId !== '<pending>' &&
    sdkSessionId !== '<failed>'
  ) {
    return false;
  }
  return true;
}

function resolveSessionPromptWorkspaceType(
  opts: MakerSessionCreateOpts,
): MekaSessionWorkspaceType | undefined {
  if (parsePsbRemoteHostId(opts.remoteHostId)) return 'remote';
  if (opts.remoteHostId) return undefined;
  return 'local';
}

async function resolveSessionPromptText(input: {
  opts: MakerSessionCreateOpts;
  deps: ApplyMekaRuntimeConfigDeps;
  persisted: PersistedMekaSessionBinding | null;
  builder: MekaPlanBuilder;
}): Promise<string | null> {
  const { opts, deps, persisted, builder } = input;
  if (!isFirstTopLevelLaunch(opts, persisted)) return null;
  if (builder.hasMarker(MEKA_SESSION_PROMPT_MARKER)) return null;
  const read = deps.readSessionPrompts ?? getMekaSessionPromptSource();
  if (!read) return null;
  try {
    const entries = await read({ workspaceType: resolveSessionPromptWorkspaceType(opts) });
    if (!entries || entries.length === 0) return null;
    return mekaSessionPrompt(entries);
  } catch {
    return null;
  }
}

async function resolveBootstrapInjection(input: {
  opts: MakerSessionCreateOpts;
  deps: ApplyMekaRuntimeConfigDeps;
  sessionId: string;
  currentUserPrompt: unknown;
  materialize: MaterializeSkillSnapshot;
}): Promise<MekaInjectionPlan | null> {
  const { opts, deps, sessionId, currentUserPrompt, materialize } = input;
  const builder = createPlanBuilder(currentUserPrompt);
  let workspaceKind = opts.workspaceKind;
  let projectId = opts.mekaProjectId ?? null;
  let roleId = opts.mekaRoleId ?? null;
  let hydratedPersistedSession = false;
  let persisted: PersistedMekaSessionBinding | null = null;
  if (sessionId.length > 0 && deps.readPersistedSession) {
    persisted = await deps.readPersistedSession(sessionId);
  }
  const psbSessionId =
    parsePsbRemoteHostId(opts.remoteHostId) ?? parsePsbRemoteHostId(persisted?.remoteHostId);
  if (
    persisted &&
    !psbSessionId &&
    (persisted.workspaceKind === 'meka' ||
      (persisted.mekaProjectId && persisted.mekaRoleId))
  ) {
    hydratedPersistedSession = true;
    workspaceKind = persisted.workspaceKind;
    projectId = persisted.mekaProjectId;
    roleId = persisted.mekaRoleId;
    builder.sessionBindingPatch = {
      workspaceKind: persisted.workspaceKind,
      mekaProjectId: persisted.mekaProjectId,
      mekaRoleId: persisted.mekaRoleId,
      mekaRole: persisted.mekaRole,
    };
  }
  if (psbSessionId) {
    assertMekaUserPromptType(opts.userPrompt);
    const sessionPromptText = await resolveSessionPromptText({ opts, deps, persisted, builder });
    const psbWorkspaceVcsPrompt = await resolvePsbWorkspaceVcsPrompt({
      psbSessionId,
      deps,
      builder,
    });
    if (!sessionPromptText && !psbWorkspaceVcsPrompt) return null;
    builder.sessionBindingPatch = null;
    if (sessionPromptText) builder.pushSegment('meka.session-prompt', sessionPromptText);
    if (psbWorkspaceVcsPrompt) builder.pushSegment('meka.psb-workspace-vcs', psbWorkspaceVcsPrompt);
    return buildPlan({
      frozen: false,
      builder,
      materialized: false,
      skillSnapshot: null,
      nativeSkill: null,
      mcp: { providerIds: [], inlineConfigs: [] },
      platformSkillsCount: 0,
      rewriteVendorOptions: false,
      result: emptyMekaRuntimeResult(),
    });
  }
  const hasMekaBinding = Boolean(projectId && roleId);
  if (!hasMekaBinding && workspaceKind !== 'meka') {
    if (!builder.sessionBindingPatch) return null;
    return buildPlan({
      frozen: false,
      builder,
      materialized: false,
      skillSnapshot: null,
      nativeSkill: null,
      mcp: { providerIds: [], inlineConfigs: [] },
      platformSkillsCount: 0,
      rewriteVendorOptions: false,
      result: emptyMekaRuntimeResult(),
    });
  }

  assertMekaUserPromptType(opts.userPrompt);

  if (hydratedPersistedSession && projectId && !roleId) {
    roleId = mekaDefaultRoleId(projectId);
    builder.sessionBindingPatch = { ...(builder.sessionBindingPatch ?? {}), mekaRoleId: roleId };
  }
  if (!projectId || !roleId) {
    throwIpcError('INVALID_PARAMS', 'Meka session requires a project and role');
  }

  const resolveRuntime = deps.resolveRuntimeConfig ?? resolveMekaRuntimeConfig;
  const resolvePlatformSkills = deps.resolvePlatformSkills ?? resolveMekaPlatformRuntimeSkills;
  const prepareMcp = deps.prepareRuntimeMcp ?? prepareMekaRuntimeMcp;

  let runtime: MekaRuntimeConfig;
  try {
    runtime = await resolveRuntime(projectId, roleId);
  } catch (error) {
    throwIpcError(
      'INVALID_PARAMS',
      `Meka project/role configuration failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  let platformSkills: MekaRuntimeSkill[] = [];
  try {
    platformSkills = await resolvePlatformSkills();
  } catch (error) {
    throwIpcError(
      'INVALID_PARAMS',
      `Meka platform capabilities failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const runtimeMcpEntries = mergePlatformMcp(runtime.mcp);
  const runtimeSkills = mergePlatformSkills(runtime.skills, platformSkills);

  let mcp: ReturnType<typeof prepareMcp>;
  try {
    mcp = prepareMcp(runtimeMcpEntries);
  } catch (error) {
    throwIpcError(
      'INVALID_PARAMS',
      `Meka project/role MCP configuration failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (!sessionId.trim()) {
    throwIpcError('INVALID_PARAMS', 'Meka native Skills require a persisted session id');
  }
  const skillSnapshot = await materializeSkillSnapshotOrThrow(materialize, sessionId, runtimeSkills);

  const runtimePrompt = runtime.promptText.trim();
  if (runtimePrompt) {
    builder.pushSegment('meka.role-prompt', runtimePrompt);
  }
  const projectReferencesPrompt = mekaProjectReferencesPrompt(runtime.projectReferences);
  if (projectReferencesPrompt) {
    builder.pushSegment('meka.project-references', projectReferencesPrompt);
  }
  builder.pushSegment('meka.role-context', roleContextPrompt(runtime));
  const sessionPromptText = await resolveSessionPromptText({ opts, deps, persisted, builder });
  if (sessionPromptText) builder.pushSegment('meka.session-prompt', sessionPromptText);

  builder.patches.push({
    source: 'meka',
    mekaRuntimeResolved: true,
    mekaProjectId: runtime.projectId,
    mekaRoleId: runtime.roleId,
    mekaMcpProviderIds: mcp.providerIds,
    mekaMcpInlineConfigs: mcp.inlineConfigs,
    mekaPolicyProviderRefs: runtime.policyProviderRefs,
  });

  return buildPlan({
    frozen: false,
    builder,
    materialized: true,
    skillSnapshot,
    nativeSkill: nativeSkillMount(opts, skillSnapshot),
    mcp: { providerIds: mcp.providerIds, inlineConfigs: mcp.inlineConfigs },
    platformSkillsCount: platformSkills.length,
    rewriteVendorOptions: false,
    result: {
      didApply: true,
      mcpProviderIds: mcp.providerIds,
      inlineMcpCount: mcp.inlineConfigs.length,
      skillsCount: runtimeSkills.length,
      platformSkillsCount: platformSkills.length,
      skillSnapshot,
    },
  });
}

export async function resolveMekaInjection(
  input: MekaInjectionInput,
): Promise<MekaInjectionPlan | null> {
  const { opts, deps = {} } = input;
  const currentUserPrompt = opts.userPrompt;
  const materialize = deps.materializeSkillSnapshot ?? materializeMekaSkillSnapshot;
  const existingVendorOptions = opts.vendorOptions as Record<string, unknown> | undefined;
  if (existingVendorOptions?.mekaRuntimeResolved === true) {
    return resolveFrozenInjection({
      opts,
      deps,
      sessionId: input.sessionId,
      currentUserPrompt,
      materialize,
    });
  }
  return resolveBootstrapInjection({
    opts,
    deps,
    sessionId: input.sessionId,
    currentUserPrompt,
    materialize,
  });
}
