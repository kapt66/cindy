export const autoReviewUnityGuidance = [
  'Headless isolated review sandboxes do not include a Unity Editor (meka_unity) or .NET SDK (dotnet) by default. Do not waste turns probing meka_unity or running doomed dotnet build commands unless the prompt context explicitly provides them.',
  'Never call cindy:ghost_call for meka-unity during automated review. Skip Unity tools for backend-only and documentation-only changes.',
  'Only when the prompt context explicitly provides a Unity or C# toolchain, run the narrowest targeted check. Never write ad-hoc Python, Shell, or Node scripts to parse .csproj files or build custom compiler drivers.',
  'If an environment tool (meka_unity, dotnet, csc, or rg) fails because it is missing or no project is bound, try at most once, stop immediately without retrying or workarounds, and record the unchecked item honestly.',
].join('\n');

export function autoReviewBudgetGuidance(reportTool: 'meka_report_review_result' | 'meka_report_fix_result'): string {
  return [
    '## Convergence budget and read discipline',
    `Aim to finish inspecting changed code and direct callers within <=12 tool calls and <=2 minutes, then immediately call ${reportTool} with your conclusion.`,
    'Batch reads of multiple relevant file slices into a single command when practical.',
    'When calling Read, always pass explicit offset and limit <= 150 to avoid remote 8 KB truncation and repeated re-reads.',
  ].join('\n');
}

export const autoReviewCommentOnlyFastPathGuidance = [
  '## Comment, documentation, or formatting fast path',
  'If the diff only touches comments, XML docs, blank lines, indentation, formatting, or documentation and changes no executable code, symbol signatures, config logic, or asset references:',
  '- Do not call meka_unity, do not run dotnet/csc/mcs/build/test commands, and do not write temporary scripts.',
  '- Verify the diff and immediate surrounding syntax, then immediately call meka_report_review_result({ verdict: "passed", riskLevel: "low", hasCodeChanges: false, issues: [], summary: "..." }).',
].join('\n');

export const autoReviewResultGuidance = [
  'Finish by calling meka_report_review_result with the actual verdict, summary, issues, and hasCodeChanges. Set hasCodeChanges to reflect whether the workspace has unpublished changes.',
  'Core arguments: { verdict: "passed" | "needs_fix" | "blocked", riskLevel?: "low" | "medium" | "high", riskReason?: string, summary, hasCodeChanges, issues: [{ file?, line?, severity: "critical" | "major" | "minor", message, suggestion? }], blockerReason? }.',
  'Write summary in concise Chinese (1-2 sentences, ideally <= 120 Chinese characters) for human readers: clearly state the core change and review conclusion (why it passed or the key issues found), avoiding verbose English.',
  'When verdict is "passed", include riskLevel as "low", "medium", or "high". Apply the highest level that fits the change, provide a concise Chinese riskReason (1 sentence naming the affected module, scope, or regression risk behind the rating), and explain the assessment briefly in summary.',
  '- "low": PSB defaults to automatic merge. Use for comments, documentation, log wording, formatting, or a tiny deterministic safe change with no external behavior or public contract changes, sufficient verification, and no remaining concerns.',
  '- "medium": The submitter confirms the merge. Use for routine business changes or single-module fixes with contained impact and no changes to core architecture, shared protocols, persisted data, security, or permissions.',
  '- "high": A reviewer performs the final review. Use for changes to core frameworks, public interfaces, cross-module contracts, concurrency or state machines, persistent storage or configuration schemas, build pipelines, security or permissions, broad changes, or key risks that cannot be fully verified in this environment.',
  'Omit riskLevel and riskReason for other verdicts. If an older PSB tool schema has no riskLevel or riskReason field, omit the unsupported field, include the assessment in summary for a passed review, and follow the advertised schema.',
].join('\n');

export const autoReviewFixResultGuidance = [
  'Finish by calling meka_report_fix_result with the actual outcome, changedFiles, and checks performed.',
  'Core arguments: { outcome: "fixed" | "blocked", summary, changedFiles: string[], verificationSummary?, blockerReason? }.',
  'Write summary in concise Chinese (1-2 sentences, ideally <= 120 Chinese characters) stating what was changed and the verification result, avoiding verbose English.',
  'If after checking the diff and prior findings the code already satisfies the requirements and needs no edits, do not hesitate or report "blocked"; immediately call meka_report_fix_result({ outcome: "fixed", changedFiles: [], summary: "..." }) so the next review step can re-verify.',
].join('\n');

const MAX_PRIOR_UNRESOLVED_ISSUE_TITLES = 3;

export function autoReviewPriorUnresolvedIssuesGuidance(titles?: readonly string[]): string {
  const items = (titles ?? [])
    .map(title => title.trim().replace(/\s+/gu, ' '))
    .filter(Boolean)
    .slice(0, MAX_PRIOR_UNRESOLVED_ISSUE_TITLES);
  if (items.length === 0) return '';
  return [
    '上一轮未闭环问题参考（请仍基于当前完整最新变更独立审查）：',
    ...items.map(title => `- ${title}`),
  ].join('\n');
}
