import { EventEmitter } from 'node:events';

import type { RawData } from 'ws';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

const WS_OPEN = 1;

export type PsbWebSocketLike = {
  readyState: number;
  binaryType?: string;
  send(data: string | Buffer, callback?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  terminate?: () => void;
  on(event: 'open', callback: () => void): unknown;
  on(event: 'message', callback: (data: RawData, isBinary: boolean) => void): unknown;
  on(event: 'close', callback: (code: number, reason: Buffer) => void): unknown;
  on(event: 'error', callback: (error: Error) => void): unknown;
};

export function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.concat(data.map(toBuffer));
  return Buffer.from(data);
}

export function toArrayBuffer(data: RawData): ArrayBuffer {
  const buffer = toBuffer(data);
  const copy = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(copy).set(buffer);
  return copy;
}

export interface ExecByteStreamOptions {
  classifyError(error: Error): Error;
  classifyClose(code: number, reason: Buffer): Error;
  closedErrorCodes?: readonly number[];
  binaryOnly?: boolean;
  initialFrames?: readonly Buffer[];
  bufferUntilSubscribed?: boolean;
  onBufferedOverflow?: (dropped: { frames: number; bytes: number }) => void;
}

export const EXEC_STREAM_BUFFERED_BYTES = 1024 * 1024;

export function createExecByteStream(
  socket: PsbWebSocketLike,
  options: ExecByteStreamOptions,
): ExecStreamHandle {
  const events = new EventEmitter();
  let closed = false;
  const closedErrorCodes = options.closedErrorCodes ?? [];
  const buffered: Buffer[] = [...(options.initialFrames ?? [])];
  let bufferedBytes = buffered.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  let droppedFrames = 0;
  let droppedBytes = 0;
  let subscribed = false;

  function emitStdout(chunk: Buffer): void {
    if (options.bufferUntilSubscribed === true && !subscribed) {
      buffered.push(chunk);
      bufferedBytes += chunk.byteLength;
      while (bufferedBytes > EXEC_STREAM_BUFFERED_BYTES && buffered.length > 0) {
        const dropped = buffered.shift();
        if (!dropped) break;
        bufferedBytes -= dropped.byteLength;
        droppedFrames += 1;
        droppedBytes += dropped.byteLength;
      }
      if (droppedFrames > 0) {
        const report = { frames: droppedFrames, bytes: droppedBytes };
        droppedFrames = 0;
        droppedBytes = 0;
        options.onBufferedOverflow?.(report);
      }
      return;
    }
    events.emit('stdout', chunk);
  }

  function flushBuffered(): void {
    if (subscribed) return;
    subscribed = true;
    if (buffered.length === 0) return;
    const chunks = buffered.splice(0, buffered.length);
    bufferedBytes = 0;
    for (const chunk of chunks) events.emit('stdout', chunk);
  }

  socket.on('message', (data, isBinary) => {
    if (options.binaryOnly === true && isBinary === false) return;
    emitStdout(toBuffer(data));
  });
  socket.on('error', (error) => events.emit('stream-error', options.classifyError(error)));
  socket.on('close', (code, reason) => {
    if (closed) return;
    closed = true;
    if (closedErrorCodes.includes(code)) {
      events.emit('stream-error', options.classifyClose(code, reason));
    }
    events.emit('close', { code, signal: reason.length > 0 ? reason.toString('utf8') : null });
  });
  return {
    write(data) {
      if (socket.readyState !== WS_OPEN) {
        throw options.classifyError(new Error('tunnel is not open'));
      }
      socket.send(data, (error) => {
        if (error) events.emit('stream-error', options.classifyError(error));
      });
      return true;
    },
    end(data) {
      if (data !== undefined) this.write(data);
      socket.close(1000, 'client end');
    },
    kill() {
      if (socket.terminate) socket.terminate();
      else socket.close(1000, 'client kill');
    },
    onStdoutBytes(callback) {
      events.on('stdout', callback);
      flushBuffered();
      return () => events.off('stdout', callback);
    },
    onStdout(callback) {
      const onBytes = (chunk: Buffer) => callback(chunk.toString('utf8'));
      events.on('stdout', onBytes);
      flushBuffered();
      return () => events.off('stdout', onBytes);
    },
    onStderr(callback) {
      events.on('stderr', callback);
      return () => events.off('stderr', callback);
    },
    onDrain(callback) {
      events.on('drain', callback);
      return () => events.off('drain', callback);
    },
    onClose(callback) {
      events.on('close', callback);
      return () => events.off('close', callback);
    },
    onError(callback) {
      events.on('stream-error', callback);
      return () => events.off('stream-error', callback);
    },
  };
}
