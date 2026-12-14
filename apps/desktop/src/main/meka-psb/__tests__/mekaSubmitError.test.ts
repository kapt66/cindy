import { expect, it } from 'vitest';
import { readStructuredSubmitError, redactSubmitErrorText, toStructuredSubmitError, unwrapSubmitIpcResult } from '../../../shared/meka-submit-error.js';
import { readPsbReviewError, redactSharedSubmitText } from '../mekaReviewErrorText.js';

it('redacts credentials and retains paths, codes and original command messages', () => {
  const diagnostic = 'Error: trigger check-Jira rejected //depot/Game.cpp (P4_TRIGGER_REJECTED)';
  const privateKey = '-----BEGIN OPENSSH PRIVATE KEY-----\nkey-fixture\n-----END OPENSSH PRIVATE KEY-----';
  const value = [diagnostic, 'Bearer bearer-fixture', 'Authorization: Basic auth-fixture', 'Cookie: foo=cookie-fixture',
    'p4 (user) ' + 'a'.repeat(32), 'https://alice:url-fixture@example.test/path', '{"apiKey":"api-fixture"}', privateKey].join('\n');
  const redacted = redactSubmitErrorText(value);
  expect(redacted).toContain(diagnostic);
  expect(redacted).toContain('example.test/path');
  expect(redacted).not.toMatch(/fixture|a{32}|PRIVATE KEY/);
});

it('preserves the structure if Electron drops custom Error fields', () => {
  const details = toStructuredSubmitError(undefined, { code: 'GIT_HOOK_REJECTED', layer: 'gitlab', stage: 'publish', summary: 'Hook refused push',
    cause: { remoteNotices: ['Jira key is missing'], exitCode: 1 }, suggestedActions: ['Add the Jira key'] });
  try {
    unwrapSubmitIpcResult({ mekaSubmitFailure: true, code: 'MEKA_REVIEW_UNAVAILABLE', message: details.summary, details }, true);
    expect.unreachable();
  } catch (error) {
    expect(readStructuredSubmitError(new Error((error as Error).message))).toEqual(details);
  }
});

it('reads PSB response details and HTTP status with redacted output', async () => {
  const response = Response.json({ error: { code: 'PSB_UNAVAILABLE', message: 'GitLab blocked',
    details: { code: 'GIT_HOOK_REJECTED', message: 'Error: hook denied src/game.ts', exitCode: 1,
      stderrTail: 'token=fixture-credential', remoteNotices: ['Push rejected'], conflictingPaths: ['src/game.ts'] } } }, { status: 502 });
  const result = await readPsbReviewError(response);
  expect(result.structuredError).toMatchObject({ code: 'GIT_HOOK_REJECTED', layer: 'psb', summary: 'Error: hook denied src/game.ts',
    cause: { httpStatus: 502, exitCode: 1, remoteNotices: ['Push rejected'], conflictingPaths: ['src/game.ts'], stderrTail: 'token=[redacted]' } });
});

it('masks shared host paths with spaces and the home account name', () => {
  expect(redactSharedSubmitText('Alice Smith: C:\\Users\\Alice Smith\\Workspace\\Game.uproject', 'C:\\Users\\Alice Smith'))
    .toBe('[redacted user]: <local path>');
  expect(redactSharedSubmitText('binary "C:\\Program Files\\Perforce\\p4.exe"; HTTP 403'))
    .toBe('binary "<local path>"; HTTP 403');
});
