import { describe, expect, it } from 'vitest';
import { mekaGitReviewRequired, mekaReviewShellGuidance } from '../meka-p4-shell.js';

const mekaP4ShellGuidance = (tool: string, input: unknown) => mekaReviewShellGuidance(tool, input, true, false);

describe('Meka Perforce shell guidance', () => {
  it.each([
    ['Bash', 'p4 submit -c 42'],
    ['bash', 'cd Game && /bin/p4 shelve -c 42'],
    ['PowerShell', '& "C:\\Program Files\\Perforce\\p4.exe" info'],
    ['PowerShell', "Write-Output 'preflight'; p4.exe opened"],
    ['Bash', 'P4PORT=example.test:1666 p4 submit'],
    ['bash', 'env P4CLIENT=ws p4 shelve'],
    ['bash', "cd Game && P4CLIENT='work space' env P4PORT=example.test P4CONFIG= p4 opened"],
    ['Bash', 'env P4CONFIG=prefix"with space" ./bin/p4 diff'],
    ['Bash', 'bash -lc "cd Game && p4 shelve -c 42"'],
    ['Bash', "sh -c 'p4 status'"],
    ['Bash', "zsh -c 'p4 opened'"],
    ['Bash', "zsh -lc 'cd Game && p4 shelve -c 42'"],
    ['zsh', 'p4 status'],
    ['PowerShell', 'cmd.exe /d /c "p4 submit -c 42"'],
    ['PowerShell', 'powershell.exe -NoProfile -Command "p4 shelve -c 42"'],
  ])('redirects a direct %s command', (tool, command) => {
    expect(mekaP4ShellGuidance(tool, { command })).toContain('meka_p4_request_review');
  });

  it.each(['pnpm build', './build.ps1', 'python build.py --provider p4', 'echo p4', 'git log --grep=p4',
    "echo 'example; p4 info'", 'env P4CLIENT=ws ./build.sh', 'P4CLIENT=p4 pnpm build', "echo 'env P4CLIENT=ws p4 shelve'"])(
    'keeps ordinary build and shell commands available for %s',
    command => { expect(mekaP4ShellGuidance('Bash', { command })).toBeUndefined(); },
  );
});

describe('Meka Git review shell guidance', () => {
  it.each([
    ['Bash', 'git commit -m update'],
    ['Bash', 'git push origin topic'],
    ['Bash', 'git -C "/repo with spaces" -c core.hooksPath=.git/hooks commit -m update'],
    ['Bash', 'cd project && env GIT_OPTIONAL_LOCKS=0 /usr/bin/git --work-tree=./tree push'],
    ['Bash', 'git -C /repo \\\n commit -m update'],
    ['PowerShell', '& "C:\\Program Files\\Git\\bin\\git.exe" -C "C:\\work tree" push'],
    ['PowerShell', 'git status; & git.exe -C C:\\work commit -m update'],
    ['Bash', "bash -c 'sh -c \"git push\"'"],
    ['Bash', "zsh -c 'git -C /repo commit -m update'"],
    ['Bash', "zsh -lc 'git push origin topic'"],
    ['zsh', 'git -C /repo \\\n commit -m update'],
    ['PowerShell', 'cmd /c git push origin topic'],
    ['PowerShell', "pwsh -Command 'git commit -m update'"],
  ])('redirects %s mutations only in MCPRouter review sessions', (tool, command) => {
    const reason = mekaReviewShellGuidance(tool, { command }, false, mekaGitReviewRequired('mcpr:game-1'));
    expect(reason).toContain('[MEKA_GIT_REVIEW_REQUIRED]');
    expect(reason).toContain('meka_git_exec');
    expect(reason).toContain('meka_git_request_mr');
    expect(reason).toContain('Jira key and reviewers');
    expect(mekaReviewShellGuidance(tool, { command }, false, mekaGitReviewRequired(undefined))).toBeUndefined();
  });

  it.each(['git status', 'git -C /repo diff', 'git log --grep=commit', 'git show HEAD:git-commit.md',
    'echo "git push"; git status', 'git help commit', 'git --help commit', 'git commit --help', './build.sh',
    'bash -c "git status"', 'cmd /c "git diff"', "powershell -Command 'git log'",
    'zsh -c "git status"', "zsh -lc 'git -C /repo diff'", "zsh -c 'echo \"p4 opened\"; git log'"] )(
    'permits read-only commands and ordinary shell actions in MCPRouter sessions (%s)',
    command => { expect(mekaReviewShellGuidance('Bash', { command }, true, true)).toBeUndefined(); },
  );

  it('uses an authenticated project binding for local Meka tasks and leaves ordinary Git and SSH alone', () => {
    const project = { source: 'meka', mekaMcpProviderIds: ['meka-submit'] };
    expect(mekaGitReviewRequired(undefined, project)).toBe(false);
    expect(mekaGitReviewRequired(undefined, { ...project, mekaMcprReviewBound: true })).toBe(true);
    expect(mekaGitReviewRequired('ssh:other', { ...project, mekaMcprReviewBound: true })).toBe(false);
    expect(mekaGitReviewRequired(undefined, { mekaMcprReviewBound: true })).toBe(false);
  });

  it('requires Git review for valid PSB remote hosts and exempts scheduler sessions', () => {
    expect(mekaGitReviewRequired('psb:ws-1')).toBe(true);
    expect(mekaGitReviewRequired('psb:ws-1::git:sub/pkg')).toBe(true);
    expect(mekaGitReviewRequired('psb:')).toBe(false);
    expect(mekaGitReviewRequired('psb:ws 1')).toBe(false);
    expect(mekaGitReviewRequired('psb:ws\x7f1')).toBe(false);
    expect(mekaGitReviewRequired('psb:ws-1', { source: 'scheduler' })).toBe(false);
    expect(mekaGitReviewRequired('mcpr:game-1', { source: 'scheduler' })).toBe(false);
  });
});
