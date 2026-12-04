import { ErrorNotice } from '@/components/ui/error-notice';
import { SettingsDrawerScope, SettingsRow } from '@/components/ui/settings-rows';
import type {
  MekaHostSubmitArtifact, MekaHostSubmitFailure, MekaHostSubmitRunView,
} from '../../../shared/mekaHostSubmit';
import { MekaHostSubmitDependency, useMekaHostSubmitText } from './MekaHostSubmitOverviewBody';

function MekaHostSubmitLink({ url, label }: { url?: string; label: string }) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return <a href={parsed.href} className="block underline underline-offset-2" target="_blank" rel="noreferrer noopener"
      onClick={event => {
        if (!window.electronAPI?.openExternal) return;
        event.preventDefault();
        void window.electronAPI.openExternal(parsed.href).catch(() => {});
      }}>{label}</a>;
  } catch {
    return null;
  }
}

function MekaHostSubmitFailureDetails({ failure }: { failure: MekaHostSubmitFailure }) {
  const text = useMekaHostSubmitText();
  return <ErrorNotice role="alert" message={failure.message} description={
    <span className="block whitespace-pre-wrap [overflow-wrap:anywhere]">
      <span className="block">{text('errorCode')} · {failure.code}</span>
      {failure.reason && <span className="block">{text('reason')} · {failure.reason}</span>}
      {failure.detail && <span className="block">{text('detail')} · {failure.detail}</span>}
    </span>
  } />;
}

function MekaHostSubmitArtifactLinks({ artifact }: { artifact: MekaHostSubmitArtifact }) {
  const text = useMekaHostSubmitText();
  const artifactLabel = artifact.reviewId ? text('reviewNumber', { id: artifact.reviewId }) : text('artifact');
  return <>
    {artifact.artifactUrl && artifact.artifactUrl !== artifact.mergeRequestUrl
      ? <MekaHostSubmitLink url={artifact.artifactUrl} label={artifactLabel} />
      : artifact.reviewId && <span className="block">{artifactLabel}</span>}
    <MekaHostSubmitLink url={artifact.mergeRequestUrl} label={text('mergeRequest')} />
    {artifact.changeList && <span className="block">{text('changelist', { id: artifact.changeList })}</span>}
    {artifact.registrationStatus && <span className="block">
      {text('registration', { status: text(artifact.registrationStatus) })}
    </span>}
  </>;
}

export function isMekaHostSubmitOutcomeUnknown(view: MekaHostSubmitRunView) {
  return view.status === 'outcome_unknown' || view.failure?.outcomeKnown === false
    || view.targets.some(target => target.status === 'unknown');
}

export function MekaHostSubmitExecutionBody({ view }: { view: MekaHostSubmitRunView }) {
  const text = useMekaHostSubmitText();
  const receiptTargets = new Map(view.receipt?.targets.map(target => [target.targetKey, target]));
  const targetNames = new Map(view.targets.map(target => [target.targetKey, target.label]));
  return <div className="flex min-w-0 flex-col gap-2">
    {isMekaHostSubmitOutcomeUnknown(view) && <ErrorNotice role="alert" message={text('unknownWarning')} />}
    {view.failure && <MekaHostSubmitFailureDetails failure={view.failure} />}
    {view.receipt && <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      <div className="text-13 font-medium">{text(view.receipt.status)} · {view.receipt.jiraLabel}</div>
      <div className="text-12 text-[var(--text-secondary)]">{view.receipt.summary}</div>
      {view.receipt.reviewers.length > 0 && <div className="text-12 text-[var(--text-secondary)]">
        {text('reviewers')} · {view.receipt.reviewers.map(reviewer => reviewer.label || reviewer.name || reviewer.email).join(', ')}
      </div>}
      <MekaHostSubmitLink url={view.receipt.trackingUrl} label={text('tracking')} />
    </div>}
    <SettingsDrawerScope>
      {view.targets.map(target => {
        const receiptTarget = receiptTargets.get(target.targetKey);
        const artifact = receiptTarget ? { ...target.artifact, ...receiptTarget } : target.artifact;
        const failure = receiptTarget?.failure ?? target.failure;
        const runFailure = view.failure;
        return <div key={target.targetKey}>
          <SettingsRow title={target.label} value={text(receiptTarget?.status ?? target.status)} hint={
            <>
              {target.destination && <span className="block">{target.destination}</span>}
              <MekaHostSubmitDependency target={target} />
              {artifact && <MekaHostSubmitArtifactLinks artifact={artifact} />}
            </>
          } />
          {failure && !(runFailure && failure.code === runFailure.code && failure.message === runFailure.message
            && failure.reason === runFailure.reason && failure.detail === runFailure.detail)
            && <MekaHostSubmitFailureDetails failure={failure} />}
        </div>;
      })}
      {view.receipt?.targets.filter(target => !targetNames.has(target.targetKey)).map(target => <div key={target.targetKey}>
        <SettingsRow title={target.label} value={text(target.status)} hint={<MekaHostSubmitArtifactLinks artifact={target} />} />
        {target.failure && <MekaHostSubmitFailureDetails failure={target.failure} />}
      </div>)}
    </SettingsDrawerScope>
    {view.executionLogs.length > 0 && <div role="log" aria-label={text('logs')}>
      <h3 className="text-13 font-medium">{text('logs')}</h3>
      <ol className="space-y-1 text-12 text-[var(--text-secondary)]">
        {view.executionLogs.map((line, index) => <li key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          <time dateTime={new Date(line.at).toISOString()}>{new Date(line.at).toLocaleTimeString()}</time>
          {line.targetKey && <> · {targetNames.get(line.targetKey) ?? line.targetKey}</>}{' · '}
          <span className={line.level === 'error' ? 'text-[var(--text-danger)]'
            : line.level === 'warn' ? 'text-[var(--warning-fg)]' : undefined}>{line.text}</span>
        </li>)}
      </ol>
    </div>}
  </div>;
}
