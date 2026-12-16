import { expect, it } from 'vitest';
import { inferBottlenecks } from '../../../../main/meka-psb/mekaReviewDiagnosticsService';
import { SUPPORTED_LOCALES } from '../../../../shared/locale';
import type { MekaReviewDiagnosticsReport, MekaReviewDiagnosticSection } from '../../../../shared/meka-review-diagnostics';
import type { MekaManagedAutomationHealth } from '../../../../shared/meka-managed-automation';
import { formatMekaReviewDetail } from '../errorFormatting';

const productNames = /\b(?:Cindy|PSB|Meka|Jira|Perforce|P4|P4V|CL|Git|MR|Swarm(?: Review)?|GitLab|GitHub|AI|Ctrl\+C|Esc)\b/gu;
const codeIdentifiers = /\b(?:[a-z]+[A-Z][a-zA-Z0-9]*|[A-Z][a-z]+[A-Z][a-zA-Z0-9]*|[a-z]+_[a-z0-9_]+|[A-Z]{2,}_[A-Z0-9_]+)\b/u;
const machineValues = /\b(?:OR|AND|pending|low|high|null|undefined|true|false)\b/u;
const chineseJargon = /消费待办|分离消费|消费端|递增|租约|幂等|快照|回执|状态机|原子事务|同一事务|投影|槽位|指纹|基线|漂移|越界|执行器|终态|审结|回流|拆组|合单|失配|唯一数据源|分离架构|宿主|棚架|占位评审|扩权|上游评审|上游合并|逃生通道|全流程拓扑|门禁配置|分离 HEAD|待 Resolve/u;
const englishJargon = /\b(?:leases?|idempoten\w*|snapshots?|receipts?|OIDC|CLI|IPC|hosts?|MCPR|JSON|SHA-256|Reconcile|Detached HEAD|Changelist ID|Merge Request ID|Review ID|Commit SHA|Swarm API)\b/iu;
const commons = import.meta.glob<{
  mekaReviewSubmit: Record<string, string>;
  remoteWorkspace: { admin: { emptyNoWorkspaceTitle: string; emptyNoWorkspaceHint: string } };
}>('../../../i18n/locales/*/common.json', { eager: true, import: 'default' });
const modelCopyKeys = ['diagAutomationModelSourcePlugin', 'diagAutomationModelSourceDefault', 'diagAutomationModelSettings', 'diagPluginSettings'];
const reviewCopyKeys = [
  'receiptAttached', 'p4RevertOption', 'p4RevertRemoteOption', 'p4RevertApprovalOn',
  'p4RevertApprovalOff', 'p4RevertWarning', 'p4RevertDone', 'receiptP4Queued',
  'receiptP4Attached', 'receiptPublishedPsbFailed', 'receiptResultCount', 'stagePublished',
  'receiptRepos', 'approvalSendTitle', 'approvalSendDescription', 'approvalWaiting',
  'approvalRequired', 'approvalDenied', 'approvalTimeout', 'approvalUnavailable',
  'reconcileFiles', 'reconcilingFiles', 'reconcileTimeout', 'shelved',
  'detachedHead', 'existingRunHint', 'fileNeedsResolve', 'resolveCount',
  'shelvedClBlocked', 'aiResultP4Blocked', 'aiResultShelved', 'diagDescription',
  'diagSummary', 'diagNoBottlenecks', 'diagEvidence', 'diagP4',
  'diagHostLogs', 'diagPlugin', 'diagCopyMarkdown', 'diagCopyJson',
  'diagCopiedMarkdown', 'diagCopiedJson',
  'reviewTargetRevision', 'remoteProjectScope',
  'receiptReturnToEdit', 'fileSelectionLimit', 'p4RevertAfterConfirmation', 'registeredShelfBlocked',
  'noRepos', 'noReposAddGuidance', 'sharedCollaborationClosed', 'sharedOwnerOffline', 'sharedReviewUnsupported',
  'confirmReviewTitle', 'confirmReviewFileCount', 'confirmReviewAllFiles', 'confirmReviewRemovePerson', 'confirmReviewFailed',
  ...modelCopyKeys,
];
const staleReviewTerms = /\b(?:Resolve|Shelv(?:e|ed|ing)|Markdown|JSON|P4 CLI|Host[- ](?:Protokolle|logs?))\b|宿主|ホスト/iu;

it.each(SUPPORTED_LOCALES)('keeps the updated review labels and their placeholders in %s', locale => {
  const english = commons['../../../i18n/locales/en/common.json'];
  const translated = commons[`../../../i18n/locales/${locale}/common.json`];
  const variables = (line: string) => [...line.matchAll(/\{\{\w+\}\}/gu)].map(([token]) => token).sort();
  expect(translated.mekaReviewSubmit.noReposAddGuidance).toContain(translated.mekaReviewSubmit.addRepo);
  for (const key of ['emptyNoWorkspaceTitle', 'emptyNoWorkspaceHint'] as const) {
    const value = translated.remoteWorkspace.admin[key];
    expect(value, key).toMatch(/\S/u);
    expect(variables(value), key).toEqual(variables(english.remoteWorkspace.admin[key]));
    if (locale !== 'en') expect(value, key).not.toBe(english.remoteWorkspace.admin[key]);
  }
  for (const key of reviewCopyKeys) {
    const value = translated.mekaReviewSubmit[key];
    expect(value, key).toMatch(/\S/u);
    expect(variables(value), key).toEqual(variables(english.mekaReviewSubmit[key]));
    if (locale !== 'en') expect(value, key).not.toMatch(staleReviewTerms);
    if (locale !== 'en' && modelCopyKeys.includes(key)) expect(value, key).not.toBe(english.mekaReviewSubmit[key]);
  }
  const scopeLabel = translated.mekaReviewSubmit.remoteProjectScope;
  expect(scopeLabel).not.toMatch(englishJargon);
  if (locale !== 'en') expect(scopeLabel).not.toBe(english.mekaReviewSubmit.remoteProjectScope);
  if (['es', 'pt-BR', 'pt-PT', 'id'].includes(locale)) {
    expect(translated.mekaReviewSubmit.reviewTargetRevision).not.toBe(english.mekaReviewSubmit.reviewTargetRevision);
  }
});

it.each(SUPPORTED_LOCALES)('translates both review shortcuts in %s', locale => {
  const copy = commons[`../../../i18n/locales/${locale}/common.json`];
  expect(copy?.mekaReviewSubmit.reviewBoard).toMatch(/\S/u);
  expect(copy?.mekaReviewSubmit.manualSubmit).toMatch(/\S/u);
  expect(copy?.mekaReviewSubmit.manualSubmit).not.toBe(copy?.mekaReviewSubmit.title);
  if (locale !== 'en') {
    const english = commons['../../../i18n/locales/en/common.json'];
    expect(copy?.mekaReviewSubmit.manualSubmit).not.toBe(english.mekaReviewSubmit.manualSubmit);
  }
});

it.each([
  ['zh-CN', '提审看板', '手动提交'],
  ['zh-TW', '提審看板', '手動提交'],
  ['en', 'Review Board', 'Manual Submit'],
])('keeps the review shortcuts distinct in %s', (locale, reviewBoard, manualSubmit) => {
  expect(commons[`../../../i18n/locales/${locale}/common.json`].mekaReviewSubmit)
    .toMatchObject({ reviewBoard, manualSubmit });
});

function checkCopy(label: string, text: string, locale: 'zh-CN' | 'en') {
  const terms = text.replace(/\{\{[^}]+\}\}|\{[^}]+\}|\b[A-Z]{2,10}-\d+\b/gu, '').replace(productNames, '');
  expect(terms, label).not.toMatch(codeIdentifiers);
  expect(text, label).not.toMatch(englishJargon);
  if (locale === 'zh-CN') {
    expect(terms, label).not.toMatch(machineValues);
    expect(text, label).not.toMatch(chineseJargon);
    expect(text, label).not.toMatch(/^[\x20-\x7e]{12,}$/u);
  }
}

function checkEntries(entries: Record<string, unknown>, locale: 'zh-CN' | 'en', prefix = '') {
  for (const [key, value] of Object.entries(entries)) {
    const label = prefix + key;
    if (typeof value === 'string') checkCopy(label, value, locale);
    else {
      expect(value, label).toBeTypeOf('object');
      checkEntries(value as Record<string, unknown>, locale, label + '.');
    }
  }
}

it.each(['zh-CN', 'en'] as const)('keeps the %s review labels free of code identifiers and engineering terms', locale => {
  const { mekaReviewSubmit } = commons[`../../../i18n/locales/${locale}/common.json`];
  expect(Object.keys(mekaReviewSubmit).length).toBeGreaterThan(200);
  checkEntries(mekaReviewSubmit, locale);
});

const section = <T>(data: T): MekaReviewDiagnosticSection<T> => ({ status: 'ok', data, durationMs: 1 });
type Sections = MekaReviewDiagnosticsReport['sections'];
const base: Sections = {
  environment: section({}), sessionAndRepos: section({}), p4Cli: section({}), recentEvents: section([]),
  hostLogs: { status: 'skipped', data: null, durationMs: 0 }, pluginRuntime: section({}), psbRuns: section({}),
};
const automation: MekaManagedAutomationHealth = {
  status: 'healthy', scheduleId: 'schedule', name: '自动初检', presetVersion: 1, expectedPresetVersion: 1, issues: [],
  model: null, eventSource: { plugin: 'workspace', state: 'listening', subscribed: true }, consecutiveFailures: 0, recentRuns: [],
};
const automationFinding = (status: MekaManagedAutomationHealth['status'], issues: MekaManagedAutomationHealth['issues'] = []) =>
  section({ ...automation, status, issues });
const cases: Array<[string, Partial<Sections>]> = [
  ['PSB_AUTH_REQUIRED', { environment: section({ loggedIn: false }) }],
  ['PSB_UNREACHABLE', { environment: section({ psbReachable: false }) }],
  ['SHARED_REVIEW_NOT_FREE', { sessionAndRepos: section({ shared: true, accessMode: 'read' }) }],
  ['SESSION_NOT_ELIGIBLE', { sessionAndRepos: section({ eligible: false }) }],
  ['PLUGIN_DUPLICATE_INSTALL', { pluginRuntime: section({ duplicateInstall: true }) }],
  ['PLUGIN_NOT_READY', { pluginRuntime: section({ ready: false }) }],
  ['AUTOMATION_MISSING', { managedAutomation: automationFinding('missing') }],
  ['AUTOMATION_DISABLED', { managedAutomation: automationFinding('disabled') }],
  ...(['MODEL_UNAVAILABLE', 'TRIGGER_MISMATCH', 'PRESET_OUTDATED', 'EVENT_SOURCE_ERROR', 'RECENT_RUN_FAILURES'] as const)
    .map((issue): [string, Partial<Sections>] => [issue, { managedAutomation: automationFinding('unhealthy', [issue]) }]),
  ['MCPR_OFFLINE', { mcprAndGit: section({ mcpr: 'unavailable', gitlab: 'unverified' }) }],
  ['MCPR_AUTH_REQUIRED', { mcprAndGit: section({ mcpr: 'expired', gitlab: 'unverified' }) }],
  ['GITLAB_AUTH_REQUIRED', { mcprAndGit: section({ mcpr: 'authenticated', gitlab: 'auth_required' }) }],
  ['P4_CLI_NOT_FOUND', { p4Cli: section({ found: false }) }],
  ['P4_CONFIGURATION_INVALID', { p4Cli: section({ configured: false }) }],
  ['REPO_SCAN_FAILED', { sessionAndRepos: section({ candidates: [{ vcsState: 'offline' }] }) }],
  ['REPO_SCAN_FAILED', { sessionAndRepos: { ...section({ eligible: true }), status: 'partial' } }],
  ['REPO_SCANNING', { sessionAndRepos: section({ candidates: [{ vcsState: 'scanning' }] }) }],
  ['REPO_FILES_BLOCKED', { sessionAndRepos: section({ candidates: [{ conflictCount: 1 }] }) }],
  ['IPC_TIMEOUT', { recentEvents: section([{ ts: '2026-12-13T00:00:00Z', source: 'ipc', action: 'scan', ok: false, timedOut: true }]) }],
  ['RUN_PAUSED', { psbRuns: section({ runs: [{ pipelineStage: 'pending_local_check', localCheckStopKind: 'manual_stop' }] }) }],
  ['LOCAL_CHECK_FAILED', { psbRuns: section({ runs: [{ pipelineStage: 'local_check_failed', localCheckStopKind: 'runtime_error' }] }) }],
  ['RUN_AWAITING_MANUAL_REVIEW', { psbRuns: section({ runs: [{ riskLevel: 'low', autoMerge: false, pipelineStage: 'waiting_human_approval' }] }) }],
  ['DIAGNOSTICS_PARTIAL', { hostLogs: { status: 'unavailable', data: null, durationMs: 0 } }],
  ['NO_KNOWN_BOTTLENECK', {}],
];

it.each(cases)('keeps diagnostic wording clear for %s', (code, sections) => {
  const findings = inferBottlenecks({ ...base, ...sections });
  expect(findings.map(finding => finding.code)).toContain(code);
  for (const finding of findings) {
    const { title, evidence, suggestion, recoveryAction } = finding;
    checkEntries({ title, evidence, suggestion, ...(recoveryAction && { recoveryLabel: recoveryAction.label }) }, 'zh-CN', finding.code + '.');
  }
});

it.each([
  ['Invalid PSB review candidates', 'Invalid PSB review candidates'],
  ['PSB review diagnostics HTTP 503', 'PSB review diagnostics HTTP 503'],
  ['SNAPSHOT_UNAVAILABLE', 'SNAPSHOT_UNAVAILABLE'],
  ['TypeError: 读取失败\n    at load (index.js:1:1)', 'TypeError: 读取失败'],
])('keeps the upstream root cause in the modal', (error, expected) => {
  expect(formatMekaReviewDetail(error)).toBe(expected);
});

it('keeps actionable copy and omits the separate diagnostic code', () => {
  expect(formatMekaReviewDetail('[MEKA_REVIEW_UNAVAILABLE] 请在 P4V 中确认工作区后重试。'))
    .toBe('请在 P4V 中确认工作区后重试。');
});
