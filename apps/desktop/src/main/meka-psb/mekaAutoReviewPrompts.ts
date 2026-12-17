export const autoReviewUnityGuidance = [
  'Use the built-in meka_submit:meka_unity over the PSB workspace tunnel only when changed files include Unity scripts or assets (such as .cs, .asmdef, or Assets/ files) and compilation or project state needs verification.',
  'Never call cindy:ghost_call for meka-unity during automated review. Skip Unity tools for backend-only and documentation-only changes.',
  'For a targeted C# compilation check that needs no Unity Editor, run dotnet or csc from the PSB capability bundle on the sandbox PATH with meka_submit:meka_exec. If neither compiler is available, report which tools were missing and which checks you could run.',
  'Never write ad-hoc Python, Shell, or Node scripts to parse .csproj files or build custom compiler drivers. If an environment tool (meka_unity, dotnet, csc, or rg) fails because it is missing or no project is bound, try at most once, stop immediately without retrying or workarounds, and record the unchecked item honestly.',
].join('\n');

export const autoReviewCommentOnlyFastPathGuidance = [
  '## Comment, documentation, or formatting fast path',
  'If the diff only touches comments, XML docs, blank lines, indentation, formatting, or documentation and changes no executable code, symbol signatures, config logic, or asset references:',
  '- Do not call meka_unity, do not run dotnet/csc/mcs/build/test commands, and do not write temporary scripts.',
  '- Verify the diff and immediate surrounding syntax, then immediately call meka_report_review_result({ verdict: "passed", riskLevel: "low", hasCodeChanges: false, issues: [], summary: "..." }).',
].join('\n');

export const autoReviewResultGuidance = [
  'Finish by calling meka_report_review_result with the actual verdict, summary, issues, and hasCodeChanges. Set hasCodeChanges to reflect whether the workspace has unpublished changes.',
  'Core arguments: { verdict: "passed" | "needs_fix" | "blocked", riskLevel?: "low" | "medium" | "high", summary, hasCodeChanges, issues: [{ file?, line?, severity: "critical" | "major" | "minor", message, suggestion? }], blockerReason? }.',
  'When verdict is "passed", include riskLevel as "low", "medium", or "high". Apply the highest level that fits the change and explain the assessment briefly in summary.',
  '- "low": PSB defaults to automatic merge. Use for comments, documentation, log wording, formatting, or a tiny deterministic safe change with no external behavior or public contract changes, sufficient verification, and no remaining concerns.',
  '- "medium": The submitter confirms the merge. Use for routine business changes or single-module fixes with contained impact and no changes to core architecture, shared protocols, persisted data, security, or permissions.',
  '- "high": A programming reviewer performs the final review. Use for changes to core frameworks, public interfaces, cross-module contracts, concurrency or state machines, persistent storage or configuration schemas, build pipelines, security or permissions, broad changes, or key risks that cannot be fully verified in this environment.',
  'Omit riskLevel for other verdicts. If an older PSB tool schema has no riskLevel field, include the assessment in summary for a passed review and follow the advertised schema.',
].join('\n');

export const autoReviewFixResultGuidance = [
  'Finish by calling meka_report_fix_result with the actual outcome, changedFiles, and checks performed.',
  'Core arguments: { outcome: "fixed" | "blocked", summary, changedFiles: string[], verificationSummary?, blockerReason? }.',
  'If after checking the diff and prior findings the code already satisfies the requirements and needs no edits, do not hesitate or report "blocked"; immediately call meka_report_fix_result({ outcome: "fixed", changedFiles: [], summary: "..." }) so the next review step can re-verify.',
].join('\n');
