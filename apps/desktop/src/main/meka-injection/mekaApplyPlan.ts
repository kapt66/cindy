import type { MakerSessionCreateOpts } from '../maker-ipc/sessionRequest.js';
import type {
  AppliedMekaRuntimeConfig,
  MekaInjectionPlan,
  MekaPromptSegment,
  MekaPromptSegmentId,
} from './mekaInjectionTypes.js';

export function emptyMekaRuntimeResult(): AppliedMekaRuntimeConfig {
  return {
    didApply: false,
    mcpProviderIds: [],
    inlineMcpCount: 0,
    skillsCount: 0,
    platformSkillsCount: 0,
    skillSnapshot: null,
  };
}

function prependPromptSection(existing: unknown, section: string): string {
  const trimmedSection = section.trim();
  const existingPrompt = typeof existing === 'string' ? existing.trim() : '';
  return [trimmedSection, existingPrompt].filter(Boolean).join('\n\n');
}

export function renderMekaPromptSegments(
  existing: unknown,
  segments: readonly MekaPromptSegment[],
): string | null {
  const seenSegmentIds = new Set<MekaPromptSegmentId>();
  for (const segment of segments) {
    if (seenSegmentIds.has(segment.id)) {
      throw new Error(`duplicate Meka prompt segment id: ${segment.id}`);
    }
    seenSegmentIds.add(segment.id);
  }
  const rendered = [...segments]
    .sort((left, right) => left.order - right.order)
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join('\n\n');
  if (!rendered) return null;
  return prependPromptSection(existing, rendered);
}

export function applyMekaInjection(
  opts: MakerSessionCreateOpts,
  plan: MekaInjectionPlan,
): AppliedMekaRuntimeConfig {
  if (plan.sessionBindingPatch) Object.assign(opts, plan.sessionBindingPatch);

  const writeVendorOptions = (): void => {
    if (!plan.rewriteVendorOptions && Object.keys(plan.vendorOptionsPatch).length === 0) return;
    opts.vendorOptions = { ...(opts.vendorOptions ?? {}), ...plan.vendorOptionsPatch };
  };
  const writeUserPrompt = (): void => {
    const userPrompt = renderMekaPromptSegments(opts.userPrompt, plan.promptSegments);
    if (userPrompt !== null) opts.userPrompt = userPrompt;
  };
  const writeNativeSkill = (): void => {
    if (!plan.nativeSkill) return;
    opts.nativeSkillPluginPath = plan.nativeSkill.pluginPath;
    opts.nativeSkillRevision = plan.nativeSkill.revision;
  };

  if (plan.frozen) {
    writeVendorOptions();
    writeUserPrompt();
    writeNativeSkill();
  } else {
    writeNativeSkill();
    writeUserPrompt();
    writeVendorOptions();
  }
  return plan.result;
}

