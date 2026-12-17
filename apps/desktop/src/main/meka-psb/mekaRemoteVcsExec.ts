import type { MekaGitExecInput, MekaP4ExecInput } from '../mcp-integrations/mekaVcsMcpCore.js';
import { relativeFile } from '../meka-p4-host/p4Guards.js';
import { spec } from '../meka-p4-host/p4AtomicRunner.js';
import { canonicalLocalCwd, execFailure, readRemoteWorkspaceRoot, redactToolOutput, requireWritableReviewWorkspace,
  runLocalWorkspaceExec, translateRemoteCwd, workspaceCommandEnv, type WorkspaceExec } from './mekaExecRuntimePort.js';

const p4Writes = new Set(['add', 'edit', 'delete', 'reconcile', 'reopen', 'revert', 'sync', 'shelve', 'unshelve']);
const p4Previews = new Set(['reconcile', 'revert', 'sync']);
const p4RequiresChangelist = new Set(['describe', 'reopen', 'shelve', 'unshelve']);

function p4FileSpec(file: string): string {
  if (['.', '...', './...'].includes(file)) return './...';
  const subtree = file.endsWith('/...');
  const name = relativeFile(subtree ? file.slice(0, -4) : file);
  return './' + spec(name) + (subtree ? '/...' : '');
}

export function buildRemoteP4Command(input: MekaP4ExecInput): string[] {
  const { subcommand, changelist, targetChangelist, preview } = input;
  const files = [...new Set(input.files?.map(p4FileSpec))];
  if (preview && !p4Previews.has(subcommand)) execFailure('MEKA_VCS_INVALID_INPUT', '此 Perforce 操作不支持预览。');
  if (p4RequiresChangelist.has(subcommand) && !changelist) execFailure('MEKA_VCS_INVALID_INPUT', '此 Perforce 操作需要 changelist。');
  if (targetChangelist && subcommand !== 'unshelve') execFailure('MEKA_VCS_INVALID_INPUT', 'targetChangelist 只适用于 unshelve。');
  if (p4Writes.has(subcommand) && !files.length && !(subcommand === 'reconcile' && preview)) {
    execFailure('MEKA_VCS_INVALID_INPUT', '请明确指定要操作的 Perforce 文件。');
  }
  if (subcommand === 'info') return ['info'];
  if (subcommand === 'client') return ['client', '-o'];
  if (subcommand === 'describe') return ['describe', '-s', changelist!];
  const scope = files.length ? files : ['./...'];
  if (subcommand === 'changes') return ['changes', '-m', '50', ...scope];
  if (subcommand === 'unshelve') return ['unshelve', '-s', changelist!, ...(targetChangelist ? ['-c', targetChangelist] : []), ...scope];
  const cl = changelist && (changelist !== 'default' || subcommand === 'reopen') &&
    (p4Writes.has(subcommand) || subcommand === 'opened' || subcommand === 'status') ? ['-c', changelist] : [];
  const command = subcommand === 'status' && (!files.length || files.includes('./...')) ? 'opened' : subcommand;
  return [command, ...(preview ? ['-n'] : []), ...cl, ...scope];
}

export async function executeRemoteP4(input: MekaP4ExecInput, context: {
  run: WorkspaceExec;
  workspacePath: string;
  signal: AbortSignal;
  headless: boolean;
}) {
  const args = buildRemoteP4Command(input);
  const { run, signal } = context;
  if (context.headless && p4Writes.has(input.subcommand) && !input.preview) await requireWritableReviewWorkspace(run, signal);
  const root = input.workspacePath ? await readRemoteWorkspaceRoot(run, signal) : undefined;
  const cwd = root ? translateRemoteCwd(root, context.workspacePath, input.workspacePath) : undefined;
  const result = await run({ cmd: 'p4', args, cwd: cwd === root ? undefined : cwd, timeoutMs: 60_000 }, signal);
  return { ...result, ok: result.exitCode === 0, stdout: redactToolOutput(result.stdout), stderr: redactToolOutput(result.stderr),
    ...(input.subcommand === 'status' && { scope: args[0] === 'opened' ? 'opened' : 'files' }) };
}

const gitReads = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file',
  'merge-base', 'blame', 'describe', 'shortlog', 'grep', 'name-rev', 'for-each-ref', 'check-ignore']);
const gitWrites = new Set(['add', 'reset', 'restore', 'rm', 'clean', 'checkout', 'switch', 'branch', 'stash', 'commit',
  'merge', 'rebase', 'cherry-pick', 'revert', 'mv', 'tag', 'fetch']);
const gitUnsafeOption = /^(?:--(?:output|ext-diff|textconv|filters|no-index|open-files-in-pager|exec|upload-pack|receive-pack|pathspec-from-file|config-env|template|recurse-submodules|submodule|continue|edit-todo)(?:=|$)|-[^-]*[cCoxXe])/u;
const gitOutsidePath = /^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/iu;

export function buildWorkspaceGitCommand(input: MekaGitExecInput): string[] {
  switch (input.action) {
    case 'status':
    case 'preview': return ['status', '--short', '--branch'];
    case 'fetch': return ['fetch', '--no-recurse-submodules'];
    case 'compare': return ['log', '--oneline', '-n', '50', (input.targetBranch ?? '@{upstream}') + '...HEAD', '--'];
    case 'diff':
      return ['diff', '--no-ext-diff', '--no-textconv', ...(input.mode && input.mode !== 'patch' ? ['--' + input.mode] : []),
        ...[input.baseRef, input.headRef].filter((value): value is string => value !== undefined), '--', ...input.paths ?? []];
    case 'read':
    case 'write': {
      const { subcommand, args = [] } = input;
      const allowed = input.action === 'read' ? gitReads : gitWrites;
      if (!allowed.has(subcommand) || args.some(arg => gitUnsafeOption.test(arg) || gitOutsidePath.test(arg))) {
        execFailure('GIT_COMMAND_FORBIDDEN', '此 Git 子命令或选项超出当前工作区工具允许的范围。');
      }
      const readDiff = ['diff', 'show', 'log'].includes(subcommand);
      return [subcommand, ...(readDiff ? ['--no-ext-diff', '--no-textconv'] : []),
        ...(subcommand === 'fetch' ? ['--no-recurse-submodules'] : []), ...args];
    }
  }
}

export async function executeWorkspaceGit(input: MekaGitExecInput, context: {
  workspacePath: string;
  signal: AbortSignal;
  assertCurrent(): void;
  remote?: WorkspaceExec;
  headless: boolean;
}) {
  const command = buildWorkspaceGitCommand(input);
  const { remote, signal, workspacePath } = context;
  const timeoutMs = 'timeoutMs' in input ? input.timeoutMs ?? 30_000 : 30_000;
  if (remote && context.headless && (input.action === 'write' || input.action === 'fetch')) {
    await requireWritableReviewWorkspace(remote, signal);
  }
  const root = remote
    ? input.submodulePath && await readRemoteWorkspaceRoot(remote, signal)
    : await canonicalLocalCwd(workspacePath);
  const cwd = remote
    ? root ? translateRemoteCwd(root, workspacePath, input.submodulePath) : undefined
    : await canonicalLocalCwd(root!, input.submodulePath);
  const gitArgs = ['--no-pager', '--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'protocol.ext.allow=never', '-c', 'protocol.file.allow=never'];
  const run = async (args: string[]) => {
    context.assertCurrent();
    const request = { cmd: 'git', args: [...gitArgs, ...args], cwd, timeoutMs };
    return remote ? remote(request, signal) : runLocalWorkspaceExec({ ...request, cwd: cwd!,
      ambientEnv: workspaceCommandEnv(), env: { GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'false', GIT_SEQUENCE_EDITOR: 'false' },
      maxOutputBytes: 512 * 1024 }, signal);
  };
  if (!remote || input.submodulePath) {
    const probe = await run(['rev-parse', '--show-prefix']);
    if (probe.exitCode !== 0 || probe.stdout.trim()) execFailure('MEKA_GIT_WORKSPACE_REQUIRED', '指定目录必须是会话绑定的 Git 仓库根目录。');
  }
  const result = await run(command);
  return { executed: true, ok: result.exitCode === 0, exitCode: result.exitCode,
    stdout: redactToolOutput(result.stdout), stderr: redactToolOutput(result.stderr) };
}
