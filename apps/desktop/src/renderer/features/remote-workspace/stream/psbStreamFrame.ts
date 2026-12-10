import { avcCodec } from '@/features/remote-desktop/liveScreenStream';

export type PsbStreamFrameKind = 'video' | 'config';

export const PSB_STREAM_FRAME_HEADER_BYTES = 4;

export const PSB_STREAM_FRAME_TYPE = { video: 1, config: 2 } as const;

export const PSB_STREAM_FRAME_FLAG_KEYFRAME = 0x01;

export interface PsbStreamFrame {
  readonly kind: PsbStreamFrameKind;
  readonly keyframe: boolean;
  readonly sequence: number;
  readonly payload: Uint8Array;
}

function asBytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return new Uint8Array(input);
}

export function parsePsbStreamFrame(
  input: ArrayBuffer | ArrayBufferView,
): PsbStreamFrame | null {
  const bytes = asBytes(input);
  if (bytes.byteLength <= PSB_STREAM_FRAME_HEADER_BYTES) return null;
  const rawType = bytes[0];
  const kind: PsbStreamFrameKind | null =
    rawType === PSB_STREAM_FRAME_TYPE.video
      ? 'video'
      : rawType === PSB_STREAM_FRAME_TYPE.config
        ? 'config'
        : null;
  if (kind === null) return null;
  const flags = bytes[1] ?? 0;
  const sequence = ((bytes[2] ?? 0) << 8) | (bytes[3] ?? 0);
  return {
    kind,
    keyframe: (flags & PSB_STREAM_FRAME_FLAG_KEYFRAME) !== 0,
    sequence,
    payload: bytes.subarray(PSB_STREAM_FRAME_HEADER_BYTES),
  };
}

function findStartCode(
  bytes: Uint8Array,
  from: number,
): { start: number; codeLength: 3 | 4 } | null {
  for (let index = from; index + 2 < bytes.length; index += 1) {
    if (bytes[index] !== 0 || bytes[index + 1] !== 0 || bytes[index + 2] !== 1) continue;
    const isFourByte = index > from && bytes[index - 1] === 0;
    return { start: isFourByte ? index - 1 : index, codeLength: isFourByte ? 4 : 3 };
  }
  return null;
}

export function annexBNalUnits(payload: Uint8Array): Uint8Array[] | null {
  const first = findStartCode(payload, 0);
  if (!first || first.start !== 0) return null;
  const units: Uint8Array[] = [];
  let cursor: { start: number; codeLength: 3 | 4 } | null = first;
  while (cursor) {
    const nalStart = cursor.start + cursor.codeLength;
    const next = findStartCode(payload, nalStart);
    const nalEnd = next ? next.start : payload.length;
    if (nalEnd > nalStart) units.push(payload.subarray(nalStart, nalEnd));
    cursor = next;
  }
  return units.length > 0 ? units : null;
}

function asAvccNAL(nal: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + nal.length);
  out[0] = (nal.length >>> 24) & 0xff;
  out[1] = (nal.length >>> 16) & 0xff;
  out[2] = (nal.length >>> 8) & 0xff;
  out[3] = nal.length & 0xff;
  out.set(nal, 4);
  return out;
}

export function psbVideoChunkData(
  payload: Uint8Array,
  format: 'avcc' | 'annex-b' | 'auto' = 'auto',
): Uint8Array {
  if (format === 'avcc') return payload;
  const units = annexBNalUnits(payload);
  if (!units) return payload;
  const chunks = units.map(asAvccNAL);
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export interface PsbAvcConfig {
  readonly description: Uint8Array;
  readonly codec: string;
  readonly source: 'avcc' | 'annex-b';
}

function spsProfileLevel(sps: Uint8Array): string | null {
  if (sps.length < 4) return null;
  const hex = (value: number) => value.toString(16).padStart(2, '0');
  return `avc1.${hex(sps[1] ?? 0)}${hex(sps[2] ?? 0)}${hex(sps[3] ?? 0)}`;
}

export function psbAvcConfigFromPayload(payload: Uint8Array): PsbAvcConfig | null {
  if (payload.length === 0) return null;
  if (payload[0] === 1) {
    const codec = avcCodec(payload);
    if (!codec) return null;
    return { description: payload.slice(), codec, source: 'avcc' };
  }
  const units = annexBNalUnits(payload);
  if (!units) return null;
  const sps = units.find((unit) => (unit[0]! & 0x1f) === 7);
  const pps = units.find((unit) => (unit[0]! & 0x1f) === 8);
  if (!sps || !pps) return null;
  const codec = spsProfileLevel(sps);
  if (!codec) return null;
  const description = new Uint8Array(11 + sps.length + pps.length);
  description[0] = 1;
  description[1] = sps[1] ?? 0;
  description[2] = sps[2] ?? 0;
  description[3] = sps[3] ?? 0;
  description[4] = 0xff;
  description[5] = 0xe1;
  description[6] = (sps.length >>> 8) & 0xff;
  description[7] = sps.length & 0xff;
  description.set(sps, 8);
  const ppsOffset = 8 + sps.length;
  description[ppsOffset] = 1;
  description[ppsOffset + 1] = (pps.length >>> 8) & 0xff;
  description[ppsOffset + 2] = pps.length & 0xff;
  description.set(pps, ppsOffset + 3);
  return { description, codec, source: 'annex-b' };
}
