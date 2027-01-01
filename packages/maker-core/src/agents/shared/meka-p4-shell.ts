export function mekaRemoteGitSyncRequired(remoteHostId: string | null | undefined, vendorOptions?: Record<string, unknown>) {
  if (vendorOptions?.source === 'scheduler') return false;
  return /^(?:mcpr:[A-Za-z0-9._-]+|psb:[^\s\u0000-\u001f\u007f]+)$/u.test(remoteHostId ?? '');
}

export function mekaGitReviewRequired(remoteHostId: string | null | undefined, vendorOptions?: Record<string, unknown>) {
  if (vendorOptions?.source === 'scheduler') return false;
  return mekaRemoteGitSyncRequired(remoteHostId, vendorOptions) ||
    (!remoteHostId && vendorOptions?.source === 'meka' && vendorOptions.mekaMcprReviewBound === true);
}

export function mekaReviewShellGuidance(
  tool: string,
  input: unknown,
  p4Guard: boolean,
  gitGuard: boolean,
  remoteGitSyncGuard = false,
  depth = 0,
): string | undefined {
  if ((!p4Guard && !gitGuard && !remoteGitSyncGuard) || depth > 8) return;
  if (!/^(?:bash|sh|zsh|cmd|powershell|pwsh)$/iu.test(tool) || !input || typeof input !== 'object') return;
  const command = (input as { command?: unknown }).command;
  if (typeof command !== 'string') return;
  const executable = /^[ \t]*&?[ \t]*(?:[A-Za-z_]\w*=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'|;&])*[ \t]+)*(?:(?:command|exec|env)[ \t]+(?:[A-Za-z_]\w*=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'|;&])*[ \t]+)*)?(?:"(?:[^"\r\n]*[\\/])?(p4|git|bash|sh|zsh|cmd|powershell|pwsh)(?:\.exe)?"|'(?:[^'\r\n]*[\\/])?(p4|git|bash|sh|zsh|cmd|powershell|pwsh)(?:\.exe)?'|(?:[^\s;|&]*[\\/])?(p4|git|bash|sh|zsh|cmd|powershell|pwsh)(?:\.exe)?)(?=\s|$)/iu;
  const posix = /^(?:bash|sh|zsh)$/iu.test(tool);
  const check = (segment: string) => {
    const line = posix ? segment.replace(/\\\r?\n/gu, '') : segment.replace(/\x60\r?\n/gu, '');
    const match = executable.exec(line);
    const program = (match?.[1] ?? match?.[2] ?? match?.[3])?.toLowerCase();
    if (p4Guard && program === 'p4') return 'Use meka_p4_exec for Perforce operations, and use meka_pick_review_info with meka_p4_request_review to shelve and request review.';
    if (!program || !match) return;
    const tail = line.slice(match[0].length).trimStart();
    if (/^(?:bash|sh|zsh|cmd|powershell|pwsh)$/u.test(program)) {
      const wrapped = (program === 'cmd' ? /^(?:\/[dsq][ \t]+)*\/[ck][ \t]+([\s\S]*)$/iu
        : /^(?:(?:-nologo|-noprofile|-noninteractive|-[a-z]*l)[ \t]+)*(?:-c|-lc|-cl|-command)[ \t]+([\s\S]*)$/iu).exec(tail)?.[1];
      if (!wrapped) return;
      const quoted = /^(['"])([\s\S]*)\1$/u.exec(wrapped.trim());
      const nested = quoted ? quoted[2] : wrapped.trim().replace(/^\{([\s\S]*)\}$/u, '$1');
      return mekaReviewShellGuidance(program, { command: nested }, p4Guard, gitGuard, remoteGitSyncGuard, depth + 1);
    }
    if ((!gitGuard && !remoteGitSyncGuard) || program !== 'git') return;
    const args = tail.match(/(?:[^\s"';|&]+|"[^"\r\n]*"|'[^'\r\n]*')+/gu) ?? [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index].replace(/['"]/gu, '');
      if (/^(?:-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source)$/u.test(arg)) {
        index++;
      } else if (/^(?:--help|-h|--version|-v|--list-cmds=)/u.test(arg)) {
        return;
      } else if (!arg.startsWith('-')) {
        if (gitGuard && /^(?:commit|push)$/u.test(arg) && !/^['"]?--?h(?:elp)?['"]?$/u.test(args[index + 1] ?? '')) {
          return '[MEKA_GIT_REVIEW_REQUIRED] Inspect or sync changes with meka_git_exec, and publish uncommitted working-tree changes directly with meka_pick_review_info + meka_git_request_mr (do not run git commit before requesting review). Confirm the Jira key and reviewers with the user before requesting review.';
        }
        if (remoteGitSyncGuard && /^(?:fetch|pull)$/u.test(arg) && !/^['"]?--?h(?:elp)?['"]?$/u.test(args[index + 1] ?? '')) {
          return '[MEKA_GIT_REVIEW_REQUIRED] Sync remote Git changes with meka_git_exec instead of running git fetch or git pull directly in the shell.';
        }
        return;
      }
    }
  };
  let start = 0;
  let quote = '';
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if ((char === '\\' && posix && quote !== "'") || (char === String.fromCharCode(96) && !posix)) {
      index += command[index + 1] === '\r' && command[index + 2] === '\n' ? 2 : 1;
    } else if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/[;\n|&]/u.test(char) && !(char === '&' && !posix && !command.slice(start, index).trim())) {
      const guidance = check(command.slice(start, index));
      if (guidance) return guidance;
      start = index + 1;
    }
  }
  return check(command.slice(start));
}

export function mekaCodexShellGuidance(
  command: string | null | undefined,
  p4Guard: boolean,
  gitGuard: boolean,
  displayCommand?: string,
  remoteGitSyncGuard = false,
): string | undefined {
  if ((!p4Guard && !gitGuard && !remoteGitSyncGuard) || typeof command !== 'string' || !command.trim()) return;
  if (displayCommand && displayCommand !== command) {
    return mekaReviewShellGuidance('powershell', { command: displayCommand }, p4Guard, gitGuard, remoteGitSyncGuard)
      ?? mekaReviewShellGuidance('powershell', { command }, p4Guard, gitGuard, remoteGitSyncGuard);
  }
  const prefersPowerShell = /(?:^|[\\/])(?:pwsh|powershell|cmd)(?:\.exe)?(?=\s|$)|^[ \t]*&[ \t]*['"]|`/iu.test(command);
  if (prefersPowerShell) {
    return mekaReviewShellGuidance('powershell', { command }, p4Guard, gitGuard, remoteGitSyncGuard)
      ?? mekaReviewShellGuidance('bash', { command }, p4Guard, gitGuard, remoteGitSyncGuard);
  }
  return mekaReviewShellGuidance('bash', { command }, p4Guard, gitGuard, remoteGitSyncGuard);
}

export function claudeRemoteMekaGitReviewHook(p4Guard = false, remoteGitSyncGuard = true) {
  const source = [
    "import { readFileSync } from 'node:fs';",
    "const input = JSON.parse(readFileSync(0, 'utf8'));",
    "const guide = (" + mekaReviewShellGuidance.toString() + ");",
    `const reason = guide(input.tool_name, input.tool_input, ${p4Guard ? 'true' : 'false'}, true, ${remoteGitSyncGuard ? 'true' : 'false'});`,
    "if (reason) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));",
  ].join('\n');
  const payload = Buffer.from(source).toString('base64');
  return {
    matcher: 'Bash|PowerShell',
    hooks: [{ type: 'command' as const, command: "node --input-type=module -e \"await import('data:text/javascript;base64," + payload + "')\"", timeout: 5 }],
  };
}
