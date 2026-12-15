import { createHash } from 'node:crypto';

export function mekaDevRuntimeId(pluginId: string): string {
  const prefix = 'meka-dev-';
  const digest = createHash('sha256').update(pluginId).digest('hex').slice(0, 8);
  const readableLength = 32 - prefix.length - digest.length - 1;
  return `${prefix}${pluginId.slice(0, readableLength)}-${digest}`;
}
