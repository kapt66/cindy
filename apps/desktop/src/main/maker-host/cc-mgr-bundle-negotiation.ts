import { Duplex } from 'node:stream';

import {
  CC_MGR_BUNDLE_VERSION,
  CC_MGR_COMPATIBLE_FALLBACK_BUNDLE_VERSIONS,
  METHODS,
  PROTOCOL_VERSION,
  RpcClient,
  RpcClientError,
  type HelloResult,
  type RpcClientOptions,
} from '@cindy/maker-cc-manager';
import { PsbTunnelError } from '../remote-workspace/psbTunnel.js';

type CloseInfo = { code: number | null; signal: string | null };

export interface CcManagerByteStream {
  write(data: string | Buffer): void;
  end(data?: string | Buffer): void;
  kill(signal?: string): void;
  onStdoutBytes(cb: (chunk: Buffer) => void): () => void;
  onClose(cb: (info: CloseInfo) => void): () => void;
  onError(cb: (err: Error) => void): () => void;
}

export function getCandidateCcMgrBundleVersions(): readonly string[] {
  return [CC_MGR_BUNDLE_VERSION, ...CC_MGR_COMPATIBLE_FALLBACK_BUNDLE_VERSIONS];
}

export function pickNextCompatibleCcMgrBundleVersion(
  error: unknown,
  closeInfo: { code?: number | null; signal?: string | null } | null | undefined,
  tried: ReadonlySet<string>,
): { nextVersion: string; retryOnSameStream: boolean } | null {
  const compatible = CC_MGR_COMPATIBLE_FALLBACK_BUNDLE_VERSIONS.filter(version => !tried.has(version));
  const close = closeInfo ?? (error instanceof PsbTunnelError ? error.mekaCloseInfo : undefined);
  if (!close && error instanceof RpcClientError) {
    if (error.rpcError.code !== 'INVALID_BUNDLE_VERSION') return null;
    const serverBundle = /\bserver bundle ([\w.+-]+)(?=\s|$)/.exec(error.rpcError.message)?.[1];
    const nextVersion = compatible.find(version => version === serverBundle);
    return nextVersion ? { nextVersion, retryOnSameStream: true } : null;
  }

  if (close?.code !== 1011 || !close.signal) return null;
  const reason = close.signal;
  if (/^(?:\[PSB_AT_VERSION_MISMATCH\]|PSB_AT_VERSION_MISMATCH\b)/.test(reason)) {
    const hint = /\bccMgr=([^\s,;，；)）]*)/.exec(reason)?.[1];
    const suffix = /(?:…|\.{3})$/;
    const nextVersion = hint === undefined ? compatible[0] : compatible.find(version =>
      suffix.test(hint) ? version.startsWith(hint.replace(suffix, '')) : version === hint);
    return nextVersion ? { nextVersion, retryOnSameStream: false } : null;
  }
  const expectedPin = /^cc-manager bundle pin mismatch:\s*expected\s+(\d+\.\d+\.\d+)(?:\/protocol\s+\d+,)?\s+got\s+/i.exec(reason)?.[1];
  const nextVersion = compatible.find(version => version === expectedPin);
  return nextVersion ? { nextVersion, retryOnSameStream: false } : null;
}

// Tied to the lifetime of the Codex control channel for the full transport identity.
const negotiatedTunnelVersions = new Map<string, string>();

export function recordNegotiatedTunnelBundleVersion(remoteHostId: string, bundleVersion: string): void {
  negotiatedTunnelVersions.set(remoteHostId, bundleVersion);
}

export function getNegotiatedTunnelBundleVersion(remoteHostId: string): string | undefined {
  return negotiatedTunnelVersions.get(remoteHostId);
}

export function clearNegotiatedTunnelBundleVersion(remoteHostId: string): void {
  negotiatedTunnelVersions.delete(remoteHostId);
}

export function closeCcMgrStream(stream: CcManagerByteStream): void {
  try {
    stream.kill();
  } catch {
    // A failed handshake can report a stream that is already closed.
  }
}

/** A caller can stop waiting while the underlying opener still owes us a late stream. */
export function waitForMekaCcMgrResult<T>(
  pending: Promise<T>,
  signal?: AbortSignal,
  disposeLate?: (value: T) => void,
): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener('abort', abort);
      abort();
    }
    void pending.then(value => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) disposeLate?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
  });
}

export async function negotiateCcMgrBundle<Stream extends CcManagerByteStream>(options: {
  stream?: Stream;
  openStream?: (bundleVersion: string, signal?: AbortSignal) => Promise<Stream>;
  rpc?: Omit<RpcClientOptions, 'bundleVersion'>;
  timeoutMs: number;
  allowFallback?: boolean;
  signal?: AbortSignal;
  onStreamClose?: (info: CloseInfo) => void;
}): Promise<{
  stream: Stream;
  client: RpcClient;
  hello: HelloResult;
  bundleVersion: string;
  closeState: { info: CloseInfo | null };
}> {
  let bundleVersion: string = CC_MGR_BUNDLE_VERSION;
  let stream = options.stream;
  const tried = new Set<string>();
  const helloOptions = { timeoutMs: options.timeoutMs };
  const signal = options.signal;

  while (true) {
    const closeState: { info: CloseInfo | null } = { info: null };
    let client: RpcClient | undefined;
    try {
      signal?.throwIfAborted();
      if (!stream) {
        if (!options.openStream) throw new Error('cc-manager transport is required');
        const attemptController = new AbortController();
        const abortAttempt = () => attemptController.abort(signal?.reason);
        signal?.addEventListener('abort', abortAttempt, { once: true });
        const deadline = setTimeout(() => {
          attemptController.abort(new DOMException('cc-manager stream open timed out', 'TimeoutError'));
        }, options.timeoutMs);
        deadline.unref();
        try {
          stream = await waitForMekaCcMgrResult(
            options.openStream(bundleVersion, attemptController.signal),
            attemptController.signal,
            closeCcMgrStream,
          );
        } finally {
          clearTimeout(deadline);
          signal?.removeEventListener('abort', abortAttempt);
        }
      }
      signal?.throwIfAborted();
      stream.onClose((info) => {
        closeState.info = info;
        options.onStreamClose?.(info);
      });
      client = new RpcClient(bridgeStreamToDuplex(stream), {
        ...options.rpc,
        bundleVersion,
        ...(bundleVersion !== CC_MGR_BUNDLE_VERSION ? { protocolVersion: PROTOCOL_VERSION } : {}),
      });
      let retryOnSameStream = false;
      while (true) {
        tried.add(bundleVersion);
        try {
          signal?.throwIfAborted();
          const hello = await waitForMekaCcMgrResult(retryOnSameStream
            ? client.request<HelloResult>(METHODS.PROTOCOL_HELLO, {
                protocolVersion: PROTOCOL_VERSION,
                bundleVersion,
                ...(options.rpc?.clientId ? { clientId: options.rpc.clientId } : {}),
              }, helloOptions)
            : client.hello(helloOptions), signal);
          signal?.throwIfAborted();
          if (bundleVersion !== CC_MGR_BUNDLE_VERSION &&
              (hello.protocolVersion !== PROTOCOL_VERSION || hello.bundleVersion !== bundleVersion)) {
            throw new Error('[REMOTE_CC_MGR_INCOMPATIBLE_HELLO] Remote cc-mgr did not confirm the compatible handshake');
          }
          return { stream, client, hello, bundleVersion, closeState };
        } catch (error) {
          const next = signal?.aborted || options.allowFallback === false
            ? null
            : pickNextCompatibleCcMgrBundleVersion(error, closeState.info, tried);
          if (!next?.retryOnSameStream || closeState.info) throw error;
          bundleVersion = next.nextVersion;
          retryOnSameStream = true;
        }
      }
    } catch (error) {
      // The opener can reject before there is a stream (PSB waiting for ready).
      tried.add(bundleVersion);
      const next = signal?.aborted || options.allowFallback === false
        ? null
        : pickNextCompatibleCcMgrBundleVersion(error, closeState.info, tried);
      client?.dispose();
      if (stream) closeCcMgrStream(stream);
      if (!options.openStream || !next || next.retryOnSameStream) {
        if (closeState.info?.signal && error instanceof Error && /^RPC stream closed$/i.test(error.message)) {
          throw new Error(
            `RPC stream closed: tunnel closed code=${closeState.info.code ?? '?'} reason=${closeState.info.signal}`,
            { cause: error },
          );
        }
        throw error;
      }
      stream = undefined;
      bundleVersion = next.nextVersion;
    }
  }
}

// Adapt the tunnel byte stream to the NDJSON RPC client.
function bridgeStreamToDuplex(handle: CcManagerByteStream): Duplex {
  const duplex = new Duplex({
    read(): void {
      /* push-driven, 无主动 pull 逻辑 */
    },
    write(chunk: Buffer, _enc, cb): void {
      try {
        handle.write(chunk);
        cb();
      } catch (err) {
        cb(err as Error);
      }
    },
    final(cb): void {
      try {
        handle.end();
        cb();
      } catch (err) {
        cb(err as Error);
      }
    },
    destroy(err, cb): void {
      try {
        handle.kill();
      } catch {
        /* channel 已死 */
      }
      cb(err);
    },
  });

  handle.onStdoutBytes((buf) => {
    duplex.push(buf);
  });
  handle.onClose(() => {
    duplex.destroy();
  });
  handle.onError((err) => {
    duplex.destroy(err);
  });

  return duplex;
}
