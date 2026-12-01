export interface MekaSubmitCardPresentation {
  runId: string;
  startedAt: number;
  phase: 'active' | 'receipt';
}

export function isMekaSubmitRunId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}

export function markMekaSubmitCard(html: string, presentation: MekaSubmitCardPresentation): string {
  const runId = encodeURIComponent(presentation.runId).replaceAll('-', '%2D');
  return `${html}<!--cindy:meka-submit:${presentation.phase}:${presentation.startedAt}:${runId}-->`;
}

export function readMekaSubmitCard(html: string): MekaSubmitCardPresentation | undefined {
  const match = /<!--cindy:meka-submit:(active|receipt):(\d{1,16}):([\w.%]{1,384})-->$/.exec(html);
  if (!match) return;
  const startedAt = Number(match[2]);
  if (!Number.isSafeInteger(startedAt)) return;
  try {
    const runId = decodeURIComponent(match[3]);
    if (isMekaSubmitRunId(runId)) return { runId, startedAt, phase: match[1] === 'active' ? 'active' : 'receipt' };
  } catch {
    return;
  }
}
