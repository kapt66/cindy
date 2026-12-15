import { formatMekaReviewTitle, mekaReviewSingleLine } from './meka-review-submit.js';

export function safeMekaSubmitHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\//iu.test(value) || /[\s\\\p{Cc}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) return url.href;
  } catch {}
}

function receiptRecord(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function receiptText(value: unknown) {
  return typeof value === 'string' ? mekaReviewSingleLine(value).slice(0, 512) || undefined : undefined;
}

function receiptNames(value: unknown, field: 'email' | 'name') {
  return Array.isArray(value) ? value.slice(0, 32).flatMap(item => receiptText(receiptRecord(item)?.[field] ?? item) ?? []) : [];
}

export function mekaSubmitNumberId(value: unknown): string | undefined {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return /^[1-9]\d{0,15}$/u.test(text) ? text : undefined;
}

export function existingMekaSubmitReceipt(run: Record<string, unknown>, psbReviewUrl?: (jiraKey: string) => string) {
  const jiraKey = receiptText(run.jiraKey);
  if (!jiraKey || !/^[A-Z][A-Z0-9_]{0,47}-[1-9]\d{0,14}$/u.test(jiraKey)) return;
  const external = receiptRecord(run.externalReview);
  const swarm = receiptRecord(run.externalP4Review) ?? external;
  const mrIid = run.mrIid ?? run.mergeRequestIid ?? external?.mergeRequestIid;
  const p4 = run.targetType === 'local_p4' || run.kind === 'p4_review' || (mrIid == null && (
    run.swarmReviewId != null || run.reviewId != null || swarm?.reviewId != null || typeof run.repoKey === 'string' && run.repoKey.startsWith('p4:')
  ));
  const externalId = mekaSubmitNumberId(p4 ? run.swarmReviewId ?? run.reviewId ?? swarm?.reviewId ?? run.externalId : mrIid ?? run.externalId);
  if (!externalId) return;
  const url = (p4 ? [run.reviewUrl, swarm?.reviewUrl] : [run.mrUrl, run.mergeRequestUrl, external?.mergeRequestUrl, run.reviewUrl])
    .map(safeMekaSubmitHttpsUrl).find(Boolean);
  if (!url) return;
  const summary = formatMekaReviewTitle({ jiraKey, submitSummary: receiptText(run.submitSummary ?? run.summary),
    description: receiptText(run.submitTitle ?? run.displayTitle), fallbackEmpty: '' }).slice(jiraKey.length).trim();
  const reviewers = receiptNames(run.requestedReviewers ?? run.reviewers, 'email');
  const reviewerNames = receiptNames(run.reviewerNames ?? run.displayReviewers ?? run.reviewers, 'name');
  const filesCount = run.filesCount ?? run.fileCount ?? (Array.isArray(run.authorizedPaths) ? run.authorizedPaths.length : undefined);
  return {
    ok: true as const, existing: true as const, jiraKey, summary: summary || undefined, reviewers, reviewerNames,
    jiraUrl: safeMekaSubmitHttpsUrl(run.jiraUrl), psbUrl: safeMekaSubmitHttpsUrl(psbReviewUrl?.(jiraKey) ?? run.psbUrl),
    filesCount: typeof filesCount === 'number' && Number.isSafeInteger(filesCount) && filesCount >= 0 ? filesCount : undefined,
    pipelineStage: receiptText(run.pipelineStage),
    ...(p4 ? { kind: 'p4_review' as const, reviewId: externalId, reviewUrl: url,
      changelist: mekaSubmitNumberId(run.clNumber ?? run.changelist ?? swarm?.changelist) } : { kind: 'gitlab_mr' as const, mrIid: externalId, mrUrl: url,
      repository: receiptText(run.repository ?? run.repoDisplayName ?? run.remoteRepoAddress ?? run.repoKey),
      submodulePath: receiptText(run.submodulePath) }),
  };
}
