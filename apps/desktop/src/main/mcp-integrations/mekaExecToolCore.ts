import { z } from 'zod';

const argument = z.string().max(65_536).refine(value => !value.includes('\0'));
const forbiddenEnv = /^(?:PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TMPDIR|TMP|TEMP|SHELL|ENV|BASH_ENV|BASHOPTS|SHELLOPTS|CDPATH|NODE_OPTIONS|NODE_PATH|IFS|LD_.*|DYLD_.*|PSB_.*|CINDY_.*|P4.*|GIT_.*|XDG_.*|PYTHONPATH|PYTHONHOME|(?:.*_)?(?:TOKEN|PASSWORD|PASSWD|SECRET|API_KEY|CREDENTIALS))$/iu;

export const mekaExecTool = {
  description: 'Run a build script, compiler, or other general command in the current task workspace. Prefer meka_p4, meka_git, or meka_unity for Perforce, Git, or Unity. Supply argv for direct execution or command for the platform shell.',
  schema: z.strictObject({
    command: argument.refine(value => value.trim().length > 0).optional(),
    argv: z.array(argument).min(1).max(64).optional(),
    cwd: z.string().min(1).max(4096).refine(value => !/[\p{Cc}]/u.test(value)).optional(),
    timeoutMs: z.int().min(1).max(600_000).default(60_000),
    env: z.record(z.string().regex(/^[a-z_][a-z0-9_]{0,127}$/iu), z.string().max(4096).refine(value => !value.includes('\0'))).optional(),
    maxOutputBytes: z.int().min(1).max(2 * 1024 * 1024).default(256 * 1024),
  }).superRefine((input, ctx) => {
    if ((input.command === undefined) === (input.argv === undefined) || (input.argv !== undefined && !input.argv[0]?.trim())) {
      ctx.addIssue({ code: 'custom', path: ['argv'], message: 'Provide exactly one of command or non-empty argv' });
    }
    const keys = Object.keys(input.env ?? {});
    if (keys.length > 64) ctx.addIssue({ code: 'custom', path: ['env'], message: 'Provide at most 64 environment variables' });
    for (const key of keys) {
      if (forbiddenEnv.test(key)) ctx.addIssue({ code: 'custom', path: ['env', key], message: 'This environment variable is reserved' });
    }
  }),
};

export type MekaExecInput = z.output<typeof mekaExecTool.schema>;

export interface MekaExecResult {
  ok: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
  cwd: string;
  stdout: string;
  stderr: string;
}
