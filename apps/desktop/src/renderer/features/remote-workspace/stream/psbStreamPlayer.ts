import {
  parsePsbStreamFrame,
  psbAvcConfigFromPayload,
  psbVideoChunkData,
} from './psbStreamFrame';

const MAX_DECODE_QUEUE = 8;
export const PSB_STREAM_MAX_PENDING_SUBMISSIONS = 64;
const FRAME_DURATION_US = 16_667;

export type PsbStreamPlayerFailure = 'decode' | 'unsupported';

export interface PsbStreamPlayerStats {
  readonly codec: string | null;
  readonly queueDepth: number;
  readonly droppedFrames: number;
  readonly decodeLatencyAvgMs: number | null;
  readonly decodeLatencyP95Ms: number | null;
}

export interface PsbStreamPlayerHandlers {
  readonly onFailure?: (failure: PsbStreamPlayerFailure) => void;
}

export interface PsbStreamPlayer {
  readonly push: (payload: ArrayBuffer | ArrayBufferView) => void;
  readonly getStats: () => PsbStreamPlayerStats;
  readonly clear: () => void;
  readonly dispose: () => void;
}

const LATENCY_SAMPLE_LIMIT = 120;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function createPsbStreamPlayer(
  canvas: HTMLCanvasElement,
  handlers: PsbStreamPlayerHandlers = {},
  options: { readonly now?: () => number } = {},
): PsbStreamPlayer | null {
  if (typeof VideoDecoder === 'undefined') return null;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const now = options.now ?? nowMs;

  let disposed = false;
  let decoder: VideoDecoder | null = null;
  let description: Uint8Array | null = null;
  let codec: string | null = null;
  let nalFormat: 'avcc' | 'annex-b' | 'auto' = 'auto';
  let awaitingKey = true;
  let timestamp = 0;
  let droppedFrames = 0;
  let submittedAt: number[] = [];
  let latencySamples: number[] = [];

  const clearCanvas = () => {
    try {
      canvas.width = 1;
      canvas.height = 1;
    } catch {
    }
  };

  const resetStats = () => {
    droppedFrames = 0;
    submittedAt = [];
    latencySamples = [];
  };

  const recordDecodeLatency = (frame: VideoFrame): void => {
    const startedAt = submittedAt.shift();
    if (startedAt === undefined) return;
    const elapsed = now() - startedAt;
    if (!Number.isFinite(elapsed) || elapsed < 0) return;
    latencySamples.push(elapsed);
    if (latencySamples.length > LATENCY_SAMPLE_LIMIT) latencySamples.shift();
  };

  const latencyStats = (): { average: number | null; p95: number | null } => {
    if (latencySamples.length === 0) return { average: null, p95: null };
    let sum = 0;
    for (const sample of latencySamples) sum += sample;
    const sorted = [...latencySamples].sort((left, right) => left - right);
    const p95Index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
    return { average: sum / latencySamples.length, p95: sorted[p95Index] };
  };

  const paint = (frame: VideoFrame) => {
    if (disposed) return;
    const width = frame.displayWidth || frame.codedWidth;
    const height = frame.displayHeight || frame.codedHeight;
    if (width <= 0 || height <= 0) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.drawImage(frame, 0, 0, width, height);
  };

  const configure = (nextDescription: Uint8Array, nextCodec: string) => {
    description = nextDescription;
    codec = nextCodec;
    try {
      decoder?.close();
    } catch {
    }
    const current = new VideoDecoder({
      output: (frame) => {
        try {
          if (decoder === current) {
            recordDecodeLatency(frame);
            paint(frame);
          }
        } finally {
          frame.close();
        }
      },
      error: () => {
        if (decoder !== current) return;
        decoder = null;
        awaitingKey = true;
        submittedAt = [];
        handlers.onFailure?.('decode');
        rebuild();
      },
    });
    current.configure({
      codec: nextCodec,
      description: nextDescription.slice().buffer,
      optimizeForLatency: true,
      hardwareAcceleration: 'prefer-hardware',
    });
    decoder = current;
    awaitingKey = true;
    submittedAt = [];
  };

  const rebuild = () => {
    if (disposed || !description || !codec) return;
    try {
      configure(description, codec);
    } catch {
    }
  };

  const dropDecoder = () => {
    try {
      decoder?.close();
    } catch {
    }
    decoder = null;
    awaitingKey = true;
    submittedAt = [];
  };

  const pushVideo = (payload: Uint8Array, keyframe: boolean) => {
    const target = decoder;
    if (!target || target.state !== 'configured') return;
    if (keyframe) {
      awaitingKey = false;
    } else if (awaitingKey) {
      droppedFrames += 1;
      return;
    } else if (target.decodeQueueSize > MAX_DECODE_QUEUE) {
      awaitingKey = true;
      droppedFrames += 1;
      return;
    }
    try {
      target.decode(
        new EncodedVideoChunk({
          type: keyframe ? 'key' : 'delta',
          timestamp,
          data: psbVideoChunkData(payload, nalFormat),
        }),
      );
      submittedAt.push(now());
      if (submittedAt.length > PSB_STREAM_MAX_PENDING_SUBMISSIONS) submittedAt.shift();
      timestamp += FRAME_DURATION_US;
    } catch {
      dropDecoder();
      handlers.onFailure?.('decode');
      rebuild();
    }
  };

  return {
    push: (payload) => {
      if (disposed) return;
      const frame = parsePsbStreamFrame(payload);
      if (!frame) return;
      if (frame.kind === 'config') {
        const config = psbAvcConfigFromPayload(frame.payload);
        if (!config) return;
        nalFormat = config.source === 'annex-b' ? 'annex-b' : 'avcc';
        try {
          configure(config.description, config.codec);
        } catch {
          handlers.onFailure?.('unsupported');
        }
        return;
      }
      pushVideo(frame.payload, frame.keyframe);
    },
    getStats: () => {
      const latency = latencyStats();
      return {
        codec,
        queueDepth: decoder?.decodeQueueSize ?? 0,
        droppedFrames,
        decodeLatencyAvgMs: latency.average,
        decodeLatencyP95Ms: latency.p95,
      };
    },
    clear: () => {
      if (disposed) return;
      dropDecoder();
      clearCanvas();
      resetStats();
      description = null;
      codec = null;
      nalFormat = 'auto';
      awaitingKey = true;
      timestamp = 0;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      dropDecoder();
      resetStats();
      clearCanvas();
    },
  };
}
