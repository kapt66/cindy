import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  claudeRemoteMekaGitReviewHook,
  mekaCodexShellGuidance,
  mekaGitReviewRequired,
  mekaRemoteGitSyncRequired,
  mekaReviewShellGuidance,
} from '../meka-p4-shell.js';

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
    const reason = mekaP4ShellGuidance(tool, { command });
    expect(reason).toContain('meka_p4_exec');
    expect(reason).toContain('meka_pick_review_info');
    expect(reason).toContain('meka_p4_request_review');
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
    expect(reason).toContain('meka_pick_review_info');
    expect(reason).toContain('meka_git_request_mr');
    expect(reason).toContain('do not run git commit before requesting review');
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

  it.each([true, false])('generates a runnable remote Claude hook with p4Guard=%s', (p4Guard) => {
    const hook = claudeRemoteMekaGitReviewHook(p4Guard);
    const script = hook.hooks[0].command.match(/ -e "(.*)"$/u)?.[1];
    if (!script) throw new Error('Missing remote Claude hook script');
    const run = (command: string) => {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
        encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    const p4Output = run('p4 opened');
    if (p4Guard) {
      const parsed = JSON.parse(p4Output);
      expect(parsed).toMatchObject({
        hookSpecificOutput: {
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining('meka_p4_exec'),
        },
      });
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('meka_pick_review_info');
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('meka_p4_request_review');
    } else {
      expect(p4Output).toBe('');
    }
    const gitOutput = JSON.parse(run('git push origin topic'));
    expect(gitOutput).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('[MEKA_GIT_REVIEW_REQUIRED]'),
      },
    });
    expect(gitOutput.hookSpecificOutput.permissionDecisionReason).toContain('meka_git_exec');
    expect(gitOutput.hookSpecificOutput.permissionDecisionReason).toContain('meka_pick_review_info');
    expect(gitOutput.hookSpecificOutput.permissionDecisionReason).toContain('meka_git_request_mr');
    for (const syncCommand of ['git fetch origin', 'git -C /repo pull --ff-only']) {
      const syncOutput = JSON.parse(run(syncCommand));
      expect(syncOutput).toMatchObject({
        hookSpecificOutput: {
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining('meka_git_exec'),
        },
      });
    }
    expect(run('git status')).toBe('');
  });

  it.each([
    ['Bash', 'git fetch origin'],
    ['Bash', 'git -C /repo fetch --all'],
    ['Bash', 'git pull --ff-only'],
    ['Bash', 'cd repo && env GIT_TERMINAL_PROMPT=0 /usr/bin/git pull origin main'],
    ['Bash', "bash -lc 'git fetch origin'"],
    ['Bash', "zsh -lc 'git -C /repo pull'"],
    ['PowerShell', '& "C:\\Program Files\\Git\\bin\\git.exe" fetch origin'],
    ['PowerShell', 'cmd /c git pull --ff-only'],
    ['PowerShell', "pwsh -Command 'git fetch'"],
  ])('redirects %s git fetch/pull only in remote PSB/MCPR workspaces (%s)', (tool, command) => {
    const psbReason = mekaReviewShellGuidance(
      tool,
      { command },
      false,
      mekaGitReviewRequired('psb:ws-1'),
      mekaRemoteGitSyncRequired('psb:ws-1'),
    );
    expect(psbReason).toContain('[MEKA_GIT_REVIEW_REQUIRED]');
    expect(psbReason).toContain('meka_git_exec');
    const mcprReason = mekaReviewShellGuidance(
      tool,
      { command },
      false,
      mekaGitReviewRequired('mcpr:game-1'),
      mekaRemoteGitSyncRequired('mcpr:game-1'),
    );
    expect(mcprReason).toContain('[MEKA_GIT_REVIEW_REQUIRED]');
    expect(mcprReason).toContain('meka_git_exec');
    const localBoundVendor = { source: 'meka', mekaMcprReviewBound: true };
    expect(mekaGitReviewRequired(undefined, localBoundVendor)).toBe(true);
    expect(mekaRemoteGitSyncRequired(undefined, localBoundVendor)).toBe(false);
    expect(
      mekaReviewShellGuidance(
        tool,
        { command },
        false,
        mekaGitReviewRequired(undefined, localBoundVendor),
        mekaRemoteGitSyncRequired(undefined, localBoundVendor),
      ),
    ).toBeUndefined();
    expect(mekaRemoteGitSyncRequired('psb:ws-1', { source: 'scheduler' })).toBe(false);
    expect(mekaRemoteGitSyncRequired('mcpr:game-1', { source: 'scheduler' })).toBe(false);
  });

  it('keeps git fetch/pull --help allowed and supports Codex POSIX and PowerShell command shapes', () => {
    expect(mekaReviewShellGuidance('Bash', { command: 'git fetch --help' }, true, true, true)).toBeUndefined();
    expect(mekaReviewShellGuidance('Bash', { command: 'git pull -h' }, true, true, true)).toBeUndefined();
    expect(mekaCodexShellGuidance('p4 opened', true, false)).toContain('meka_p4_exec');
    expect(mekaCodexShellGuidance('git fetch origin', false, true, undefined, true)).toContain('meka_git_exec');
    expect(mekaCodexShellGuidance('git pull', false, true, undefined, true)).toContain('meka_git_exec');
    expect(mekaCodexShellGuidance('git fetch origin', false, true, undefined, false)).toBeUndefined();
    expect(mekaCodexShellGuidance('git pull', false, true, undefined, false)).toBeUndefined();
    expect(mekaCodexShellGuidance('git commit -m fix', false, true, undefined, false)).toContain('[MEKA_GIT_REVIEW_REQUIRED]');
    expect(
      mekaCodexShellGuidance(
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command "git push origin topic"',
        false,
        true,
        'git push origin topic',
        false,
      ),
    ).toContain('[MEKA_GIT_REVIEW_REQUIRED]');
    expect(mekaCodexShellGuidance('& "C:\\Program Files\\Perforce\\p4.exe" status', true, false)).toContain('meka_p4_exec');
    expect(mekaCodexShellGuidance('echo "foo\\"; p4 info"', true, true, undefined, true)).toBeUndefined();
    expect(mekaCodexShellGuidance('git status', true, true, undefined, true)).toBeUndefined();
  });
});
