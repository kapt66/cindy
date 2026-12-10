import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

export interface CodexBridgeHeader {
  version: 1;
  cwd?: string;
  env?: Record<string, string>;
  extraArgs?: string[];
}
export const CODEX_BRIDGE_HEADER_KEY = '$codexBridge' as const;

const MAX_HEADER_BYTES = 64 * 1024;

const SENSITIVE_CODEX_ENV_KEYS = [
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'CODEX_API_KEY',
] as const;

export interface CodexBridgeDeps {
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  env: NodeJS.ProcessEnv;
  spawnFn?: typeof spawn;
}

async function readHeaderLine(stdin: Readable): Promise<{ header: CodexBridgeHeader; rest: Buffer }> {
  const chunks: Buffer[] = [];
  let total = 0;
  return await new Promise((resolve, reject) => {
    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      total += buf.length;
      if (total > MAX_HEADER_BYTES) {
        cleanup();
        reject(new Error(`codex-bridge header exceeds ${MAX_HEADER_BYTES} bytes`));
        return;
      }
      const newline = buf.indexOf(0x0a);
      if (newline === -1) {
        chunks.push(buf);
        return;
      }
      chunks.push(buf.subarray(0, newline));
      const rest = buf.subarray(newline + 1);
      cleanup();
      const line = Buffer.concat(chunks).toString('utf8').replace(/\r$/, '');
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        reject(new Error('codex-bridge header is not valid JSON'));
        return;
      }
      const header = (parsed as Record<string, unknown> | null)?.[CODEX_BRIDGE_HEADER_KEY];
      if (typeof header !== 'object' || header === null) {
        reject(new Error(`codex-bridge stream must start with a {"${CODEX_BRIDGE_HEADER_KEY}":{...}} header line`));
        return;
      }
      const h = header as Record<string, unknown>;
      if (h.version !== 1) {
        reject(new Error(`codex-bridge header version must be 1, got ${JSON.stringify(h.version)}`));
        return;
      }
      if (h.cwd !== undefined && typeof h.cwd !== 'string') {
        reject(new Error('codex-bridge header cwd must be a string'));
        return;
      }
      if (h.env !== undefined && (typeof h.env !== 'object' || h.env === null
        || Object.entries(h.env as Record<string, unknown>).some(([k, v]) => typeof k !== 'string' || typeof v !== 'string'))) {
        reject(new Error('codex-bridge header env must be a string map'));
        return;
      }
      if (h.extraArgs !== undefined && (!Array.isArray(h.extraArgs) || h.extraArgs.some((a) => typeof a !== 'string'))) {
        reject(new Error('codex-bridge header extraArgs must be a string array'));
        return;
      }
      resolve({ header: h as unknown as CodexBridgeHeader, rest });
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const onEnd = (): void => {
      cleanup();
      reject(new Error('codex-bridge stdin ended before header line'));
    };
    const cleanup = (): void => {
      stdin.off('data', onData);
      stdin.off('error', onError);
      stdin.off('end', onEnd);
    };
    stdin.on('data', onData);
    stdin.on('error', onError);
    stdin.on('end', onEnd);
  });
}

export async function runCodexBridge(deps: CodexBridgeDeps): Promise<number> {
  const { stdin, stdout, stderr, env } = deps;
  const spawnFn = deps.spawnFn ?? spawn;

  const codexBin = env.CC_MGR_CODEX_BIN;
  if (!codexBin) {
    stderr.write('[cc-mgr codex-bridge] CC_MGR_CODEX_BIN is not set — MCPRouter 未以完整版打包（缺 Codex 二进制）\n');
    return 2;
  }

  let header: CodexBridgeHeader;
  let rest: Buffer;
  try {
    ({ header, rest } = await readHeaderLine(stdin));
  } catch (err) {
    stderr.write(`[cc-mgr codex-bridge] ${(err as Error).message}\n`);
    return 2;
  }

  const childEnv: NodeJS.ProcessEnv = { ...env };
  const sensitiveLower = new Set(SENSITIVE_CODEX_ENV_KEYS.map((key) => key.toLowerCase()));
  for (const key of Object.keys(childEnv)) {
    if (sensitiveLower.has(key.toLowerCase())) {
      delete childEnv[key];
    }
  }
  Object.assign(childEnv, header.env);

  const args = ['app-server', ...(header.extraArgs ?? [])];
  stderr.write(`[cc-mgr codex-bridge] spawning ${codexBin} ${args.join(' ')}${header.cwd ? ` (cwd=${header.cwd})` : ''}\n`);

  const child: ChildProcessWithoutNullStreams = spawnFn(codexBin, args, {
    ...(header.cwd ? { cwd: header.cwd } : {}),
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    detached: false,
  }) as ChildProcessWithoutNullStreams;

  child.stderr.on('data', (chunk: Buffer) => {
    stderr.write(chunk);
  });

  return await new Promise<number>((resolve) => {
    let settled = false;
    const flushAndResolve = (code: number): void => {
      if (settled) return;
      settled = true;
      try {
        stdin.unpipe(child.stdin);
      } catch {
      }
      stdout.write('', () => {
        stderr.write('', () => {
          resolve(code);
        });
      });
    };

    child.on('error', (err) => {
      stderr.write(`[cc-mgr codex-bridge] spawn error: ${err.message}\n`);
      flushAndResolve(1);
    });
    child.stdin.on('error', () => { });
    child.on('exit', (code, signal) => {
      const reason = signal ? `signal=${signal}` : `exit code=${code ?? 'null'}`;
      stderr.write(`[cc-mgr codex-bridge] app-server exited (${reason})\n`);
      flushAndResolve(code ?? (signal ? 1 : 0));
    });

    child.stdout.pipe(stdout);
    if (rest.length > 0) {
      child.stdin.write(rest);
    }
    stdin.pipe(child.stdin);
    if (stdin.readableEnded) {
      try {
        child.stdin.end();
      } catch {
      }
    } else {
      stdin.on('end', () => {
        try {
          child.stdin.end();
        } catch {
        }
      });
    }
    stdin.on('error', () => {
      try {
        child.kill();
      } catch {
      }
      flushAndResolve(1);
    });
  });
}
