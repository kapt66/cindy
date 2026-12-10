import type { MekaRoleMcpEntry } from '../../shared/meka-projects.js';
import type { MakerSessionCreateOpts } from '../maker-ipc/sessionRequest.js';
import type { MekaRuntimeConfig, MekaRuntimeSkill } from '../meka-projects/runtimeConfig.js';
import type { MekaSkillSnapshot } from '../meka-projects/skillSnapshot.js';

export interface PersistedMekaSessionBinding {
  workspaceKind: MakerSessionCreateOpts['workspaceKind'];
  mekaProjectId: string | null;
  mekaRoleId: string | null;
  mekaRole: Exclude<MakerSessionCreateOpts['mekaRole'], undefined>;
  sdkSessionId?: string | null;
  orcaRole?: 'lead' | 'worker' | null;
  parentSessionId?: string | null;
  remoteHostId?: string | null;
}

export interface MekaSessionPromptEntry {
  readonly id: number;
  readonly title: string;
  readonly content: string;
}

export type MekaSessionWorkspaceType = 'local' | 'remote';

export interface MekaSessionPromptInput {
  readonly workspaceType?: MekaSessionWorkspaceType;
}

export type MekaSessionPromptReader = (
  input: MekaSessionPromptInput,
) => Promise<readonly MekaSessionPromptEntry[] | null>;

export interface ApplyMekaRuntimeConfigDeps {
  resolveRuntimeConfig?: (projectId: string, roleId: string) => Promise<MekaRuntimeConfig>;
  resolvePlatformSkills?: () => Promise<MekaRuntimeSkill[]>;
  prepareRuntimeMcp?: (entries: readonly MekaRoleMcpEntry[]) => {
    providerIds: string[];
    inlineConfigs: Array<Extract<MekaRoleMcpEntry, { transport: unknown }>>;
  };
  materializeSkillSnapshot?: (
    sessionId: string,
    skills: readonly MekaRuntimeConfig['skills'][number][],
  ) => Promise<MekaSkillSnapshot | null>;
  readPersistedSession?: (sessionId: string) => Promise<PersistedMekaSessionBinding | null>;
  readSessionPrompts?: MekaSessionPromptReader;
}

export interface AppliedMekaRuntimeConfig {
  didApply: boolean;
  mcpProviderIds: string[];
  inlineMcpCount: number;
  skillsCount: number;
  platformSkillsCount: number;
  skillSnapshot: MekaSkillSnapshot | null;
}

export interface MekaSessionBindingPatch {
  workspaceKind?: MakerSessionCreateOpts['workspaceKind'];
  mekaProjectId?: string | null;
  mekaRoleId?: string | null;
  mekaRole?: MakerSessionCreateOpts['mekaRole'];
}

export type MekaPromptSegmentId =
  | 'meka.role-context'
  | 'meka.project-references'
  | 'meka.role-prompt'
  | 'meka.session-prompt';

/**
 * order 表：升序 = 自上而下（最终 prompt 里的先后）。
 *
 * 数值是契约而不是实现细节：60/65/70 原地冻结，**不得重排**；新增段落只能插空档。
 * `meka.project-references` 占 65，是 60 与 70 之间唯一的空档。
 */
export const MEKA_PROMPT_SEGMENT_ORDER: Readonly<Record<MekaPromptSegmentId, number>> = {
  'meka.role-context': 60,
  'meka.project-references': 65,
  'meka.role-prompt': 70,
  'meka.session-prompt': 75,
};

export interface MekaPromptSegment {
  id: MekaPromptSegmentId;
  order: number;
  text: string;
}

export function createMekaPromptSegment(id: MekaPromptSegmentId, text: string): MekaPromptSegment {
  return { id, order: MEKA_PROMPT_SEGMENT_ORDER[id], text };
}

export type MekaInlineMcpConfig = Extract<MekaRoleMcpEntry, { transport: unknown }>;

export interface MekaNativeSkillMount {
  pluginPath: string;
  revision: string;
}

export interface MekaInjectionPlan {
  frozen: boolean;
  promptSegments: MekaPromptSegment[];
  sessionBindingPatch: MekaSessionBindingPatch | null;
  vendorOptionsPatch: Record<string, unknown>;
  rewriteVendorOptions: boolean;
  skills: { snapshot: MekaSkillSnapshot | null; revision: string | null } | null;
  nativeSkill: MekaNativeSkillMount | null;
  mcp: { providerIds: string[]; inlineConfigs: MekaInlineMcpConfig[] };
  platformSkillsCount: number;
  diagnostics: Record<string, never>;
  result: AppliedMekaRuntimeConfig;
}

export interface MekaInjectionInput {
  sessionId: string;
  opts: MakerSessionCreateOpts;
  deps?: ApplyMekaRuntimeConfigDeps;
}
