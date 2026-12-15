export function safeMekaSubmitHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\//iu.test(value) || /[\s\\\p{Cc}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) return url.href;
  } catch {}
}
