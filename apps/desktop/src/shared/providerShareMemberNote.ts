export const PROVIDER_SHARE_MEMBER_NOTE_MAX_LENGTH = 80;

export function normalizeProviderShareMemberNote(value: string): string {
  return value.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').trim();
}

export function sanitizeDisplayProviderShareMemberNote(
  note: string | null | undefined,
  displayName?: string | null,
): string | null {
  if (typeof note !== 'string') return null;
  const trimmed = note.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('PSB:')) return trimmed;
  const stripped = normalizeProviderShareMemberNote(trimmed.slice(4));
  if (!stripped) return null;
  if (stripped === normalizeProviderShareMemberNote(displayName ?? '')) return null;
  return stripped;
}

export function providerShareMemberName(member: {
  displayName: string;
  note?: string | null;
}): string {
  return sanitizeDisplayProviderShareMemberNote(member.note, member.displayName) || member.displayName;
}
