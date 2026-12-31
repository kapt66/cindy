import {
  normalizeMekaHubCustomName,
  type MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';
import { disambiguateMekaHubSources } from '@/lib/mekaProviderHubModel';
import type {
  ProviderOwnUsageView,
  ProviderShareMemberView,
  ProviderShareModelUsageView,
  ProviderUsageDayView,
  ProviderUsageHistoryView,
} from '../../../shared/providerShare';
import type {
  ProviderShareUsageDay,
  ProviderShareUsageDetails,
} from '../../../shared/providerShareInsights';
import {
  normalizeProviderShareMemberNote,
  providerShareMemberName,
} from '../../../shared/providerShareMemberNote';

export const MEKA_HUB_SELF_PARTY_KEY = 'meka:self';

export type MekaHubUsageSourceStatus =
  | 'ready'
  | 'usage-not-shared'
  | 'offline'
  | 'unavailable'
  | 'failed';

export interface MekaHubUsageSourceInput {
  readonly source: MekaProviderHubSharedSource;
  readonly status: MekaHubUsageSourceStatus;
  readonly history?: ProviderUsageHistoryView | null;
  readonly legacyOwn?: ProviderOwnUsageView | null;
  readonly members?: readonly ProviderShareMemberView[] | null;
  readonly sharedUsage?: ProviderShareUsageDetails | null;
  readonly selfDisplayName?: string | null;
  readonly selfAvatarUrl?: string | null;
}

export interface MekaHubUsageMergeOptions {
  readonly fallbackTodayKey?: string;
  readonly defaultSelfName?: string;
}

export interface MekaHubUsageMergeResult {
  readonly usage: ProviderShareUsageDetails | null;
  readonly includedCount: number;
  readonly totalCount: number;
  readonly notSharedCount: number;
  readonly offlineCount: number;
  readonly failedCount: number;
  readonly unavailableCount: number;
  readonly hasAnyData: boolean;
}

type MergedParty = ProviderShareUsageDetails['parties'][number];

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function localTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isIsoDay(value: string | null | undefined): value is string {
  return typeof value === 'string' && ISO_DAY_RE.test(value);
}

function maxTimestamp(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function stripUsageDay(day: ProviderUsageDayView | ProviderShareUsageDay): ProviderShareUsageDay {
  return {
    day: day.day,
    kind: day.kind,
    model: day.model,
    turns: day.turns,
    inputTokens: day.inputTokens,
    outputTokens: day.outputTokens,
    cacheReadTokens: day.cacheReadTokens,
    cacheCreateTokens: day.cacheCreateTokens,
    amount: day.amount,
  };
}

function legacyModelsToDays(
  models: readonly ProviderShareModelUsageView[],
  dayKey: string,
): ProviderShareUsageDay[] {
  return models.map((item) => ({
    day: dayKey,
    kind: item.kind,
    model: item.model,
    turns: item.turns,
    inputTokens: item.inputTokens,
    outputTokens: item.outputTokens,
    cacheReadTokens: item.cacheReadTokens,
    cacheCreateTokens: item.cacheCreateTokens,
    amount: item.amount,
  }));
}

function sourceDisplayTag(
  source: MekaProviderHubSharedSource,
  disambiguatedCompact?: string,
): string {
  const customName = normalizeMekaHubCustomName(source.customName);
  if (customName) return disambiguatedCompact || customName;
  const provider = source.providerName.trim();
  const device = source.hostDeviceName.trim();
  if (provider && device) return `${provider} · ${device}`;
  return provider || device || source.sourceId;
}

function formatPartyLabel(
  baseName: string,
  source: MekaProviderHubSharedSource,
  multiSource: boolean,
  isRelay: boolean,
  disambiguatedCompact?: string,
): string {
  const trimmed = baseName.trim() || source.ownerName.trim() || source.sourceId;
  if (!multiSource || isRelay) return trimmed;
  const tag = sourceDisplayTag(source, disambiguatedCompact);
  return tag ? `${trimmed} (${tag})` : trimmed;
}

function totalTokensForParty(party: MergedParty): number {
  let sum = 0;
  for (const day of party.days) {
    sum += day.inputTokens + day.outputTokens + day.cacheReadTokens + day.cacheCreateTokens;
  }
  return sum;
}

export function mergeMekaHubUsageSources(
  inputs: readonly MekaHubUsageSourceInput[],
  options: MekaHubUsageMergeOptions = {},
): MekaHubUsageMergeResult {
  const totalCount = inputs.length;
  const multiSource = totalCount > 1;
  const disambiguatedSources = multiSource
    ? disambiguateMekaHubSources(inputs.map((item) => item.source))
    : null;
  let includedCount = 0;
  let notSharedCount = 0;
  let offlineCount = 0;
  let failedCount = 0;
  let unavailableCount = 0;

  let maxTodayKey: string | null = null;
  let minCoverageStart: string | null = null;

  const updateDateBounds = (todayKey: string | null | undefined, coverageStart: string | null | undefined) => {
    if (isIsoDay(todayKey) && (maxTodayKey === null || todayKey > maxTodayKey)) {
      maxTodayKey = todayKey;
    }
    if (isIsoDay(coverageStart) && (minCoverageStart === null || coverageStart < minCoverageStart)) {
      minCoverageStart = coverageStart;
    }
  };

  for (const input of inputs) {
    if (input.status === 'ready') {
      if (input.history) {
        updateDateBounds(input.history.todayKey, input.history.coverageStart);
      } else if (input.sharedUsage) {
        updateDateBounds(input.sharedUsage.todayKey, input.sharedUsage.coverageStart);
      }
    }
  }

  const effectiveTodayKey =
    maxTodayKey ?? (isIsoDay(options.fallbackTodayKey) ? options.fallbackTodayKey : localTodayIsoDate());

  const partiesByKey = new Map<string, MergedParty>();
  const personSlotKeysByBucket = new Map<string, string[]>();
  const partyHasNoteByKey = new Map<string, boolean>();

  const upsertParty = (next: {
    key: string;
    displayName: string;
    avatarUrl: string | null;
    isYou: boolean;
    isOwner: boolean;
    isRelay: boolean;
    lastUsedAt: number | null;
    days: readonly ProviderShareUsageDay[];
    hasNote?: boolean;
  }) => {
    const existing = partiesByKey.get(next.key);
    if (existing) {
      const existingHasNote = partyHasNoteByKey.get(next.key) === true;
      if (next.hasNote && !existingHasNote && next.displayName) {
        existing.displayName = next.displayName;
        partyHasNoteByKey.set(next.key, true);
      } else if (!existing.displayName && next.displayName) {
        existing.displayName = next.displayName;
        if (next.hasNote) {
          partyHasNoteByKey.set(next.key, true);
        }
      }
      if (!existing.avatarUrl && next.avatarUrl) {
        existing.avatarUrl = next.avatarUrl;
      }
      existing.isYou = existing.isYou || next.isYou;
      existing.isOwner = existing.isOwner || next.isOwner;
      existing.lastUsedAt = maxTimestamp(existing.lastUsedAt, next.lastUsedAt);
      for (const day of next.days) {
        existing.days.push(day);
      }
      return;
    }
    if (next.hasNote) {
      partyHasNoteByKey.set(next.key, true);
    }
    partiesByKey.set(next.key, {
      key: next.key,
      displayName: next.displayName,
      avatarUrl: next.avatarUrl,
      isYou: next.isYou,
      isOwner: next.isOwner,
      isRelay: next.isRelay,
      lastUsedAt: next.lastUsedAt,
      days: [...next.days],
    });
  };

  const upsertOwnedMember = (
    source: MekaProviderHubSharedSource,
    memberId: string,
    meta: ProviderShareMemberView | undefined,
    lastUsedAt: number | null,
    days: readonly ProviderShareUsageDay[],
  ) => {
    const normalizedLogin = meta
      ? normalizeProviderShareMemberNote(meta.displayName).toLowerCase()
      : '';
    if (meta && normalizedLogin) {
      const normalizedAvatar = meta.avatarUrl?.trim() || null;
      const bucketKey = `person:${meta.region}:${normalizedLogin}`;
      let slotKeys = personSlotKeysByBucket.get(bucketKey);
      if (!slotKeys) {
        slotKeys = [];
        personSlotKeysByBucket.set(bucketKey, slotKeys);
      }
      let targetKey: string | null = null;
      if (normalizedAvatar) {
        for (const candidateKey of slotKeys) {
          const existing = partiesByKey.get(candidateKey);
          if (existing?.avatarUrl === normalizedAvatar) {
            targetKey = candidateKey;
            break;
          }
        }
      }
      if (!targetKey) {
        for (const candidateKey of slotKeys) {
          const existing = partiesByKey.get(candidateKey);
          if (
            existing &&
            (!existing.avatarUrl || !normalizedAvatar || existing.avatarUrl === normalizedAvatar)
          ) {
            targetKey = candidateKey;
            break;
          }
        }
      }
      if (!targetKey) {
        targetKey = slotKeys.length === 0 ? bucketKey : `${bucketKey}#${slotKeys.length}`;
        slotKeys.push(targetKey);
      }
      const resolvedName =
        providerShareMemberName(meta).trim() || meta.displayName.trim() || memberId;
      const normalizedResolved = normalizeProviderShareMemberNote(resolvedName);
      const normalizedRawDisplay = normalizeProviderShareMemberNote(meta.displayName);
      const hasNote = Boolean(normalizedResolved) && normalizedResolved !== normalizedRawDisplay;
      upsertParty({
        key: targetKey,
        displayName: resolvedName,
        avatarUrl: normalizedAvatar,
        isYou: false,
        isOwner: false,
        isRelay: false,
        lastUsedAt,
        days,
        hasNote,
      });
      return;
    }

    const fallbackName = meta ? providerShareMemberName(meta).trim() || memberId : memberId;
    upsertParty({
      key: `${source.sourceId}:member:${memberId}`,
      displayName: fallbackName,
      avatarUrl: meta?.avatarUrl?.trim() || null,
      isYou: false,
      isOwner: false,
      isRelay: false,
      lastUsedAt,
      days,
    });
  };

  const upsertOwnedRelay = (
    deviceId: string,
    deviceName: string | null | undefined,
    lastUsedAt: number | null,
    days: readonly ProviderShareUsageDay[],
  ) => {
    const trimmedName = deviceName?.trim() || '';
    const key = `relay:${deviceId}`;
    const existing = partiesByKey.get(key);
    if (existing && existing.displayName === deviceId && trimmedName) {
      existing.displayName = trimmedName;
    }
    upsertParty({
      key,
      displayName: trimmedName || deviceId,
      avatarUrl: null,
      isYou: false,
      isOwner: false,
      isRelay: true,
      lastUsedAt,
      days,
    });
  };

  for (const input of inputs) {
    if (input.status === 'usage-not-shared') {
      notSharedCount++;
      continue;
    }
    if (input.status === 'offline') {
      offlineCount++;
      continue;
    }
    if (input.status === 'failed') {
      failedCount++;
      continue;
    }
    if (input.status === 'unavailable') {
      unavailableCount++;
      continue;
    }

    const { source, history, legacyOwn, sharedUsage } = input;
    const hasAuthoritativeMembers = input.members !== null && input.members !== undefined;
    const memberById = new Map<string, ProviderShareMemberView>();
    if (hasAuthoritativeMembers) {
      for (const member of input.members!) {
        memberById.set(member.memberId, member);
      }
    }

    if (history) {
      includedCount++;
      const selfName =
        input.selfDisplayName?.trim() || options.defaultSelfName?.trim() || source.ownerName.trim() || 'You';
      if (history.self.days.length > 0 || history.self.lastUsedAt !== null) {
        upsertParty({
          key: MEKA_HUB_SELF_PARTY_KEY,
          displayName: selfName,
          avatarUrl: input.selfAvatarUrl ?? null,
          isYou: true,
          isOwner: true,
          isRelay: false,
          lastUsedAt: history.self.lastUsedAt,
          days: history.self.days.map(stripUsageDay),
        });
      }
      for (const member of history.members) {
        const meta = memberById.get(member.memberId);
        if (hasAuthoritativeMembers && !meta) continue;
        upsertOwnedMember(
          source,
          member.memberId,
          meta,
          member.lastUsedAt,
          member.days.map(stripUsageDay),
        );
      }
      for (const relay of history.relays) {
        upsertOwnedRelay(
          relay.deviceId,
          relay.deviceName,
          relay.lastUsedAt,
          relay.days.map(stripUsageDay),
        );
      }
      continue;
    }

    if (legacyOwn) {
      includedCount++;
      const selfName =
        input.selfDisplayName?.trim() || options.defaultSelfName?.trim() || source.ownerName.trim() || 'You';
      const selfParts = [legacyOwn.local, ...(legacyOwn.devices ?? [])].filter(
        (part): part is NonNullable<typeof part> => Boolean(part),
      );
      let selfLastUsedAt: number | null = null;
      const selfDays: ProviderShareUsageDay[] = [];
      for (const part of selfParts) {
        selfLastUsedAt = maxTimestamp(selfLastUsedAt, part.lastUsedAt);
        selfDays.push(...legacyModelsToDays(part.models, effectiveTodayKey));
      }
      if (selfDays.length > 0 || selfLastUsedAt !== null) {
        upsertParty({
          key: MEKA_HUB_SELF_PARTY_KEY,
          displayName: selfName,
          avatarUrl: input.selfAvatarUrl ?? null,
          isYou: true,
          isOwner: true,
          isRelay: false,
          lastUsedAt: selfLastUsedAt,
          days: selfDays,
        });
      }
      for (const member of input.members ?? []) {
        const days = legacyModelsToDays(member.models, effectiveTodayKey);
        if (days.length === 0 && member.lastUsedAt === null) continue;
        upsertOwnedMember(source, member.memberId, member, member.lastUsedAt, days);
      }
      for (const relay of legacyOwn.relays ?? []) {
        if (!relay.deviceId) continue;
        const days = legacyModelsToDays(relay.models, effectiveTodayKey);
        if (days.length === 0 && relay.lastUsedAt === null) continue;
        upsertOwnedRelay(relay.deviceId, relay.deviceName, relay.lastUsedAt, days);
      }
      continue;
    }

    if (sharedUsage) {
      includedCount++;
      for (const party of sharedUsage.parties) {
        const cleanedDays = party.days.map(stripUsageDay);
        if (party.isYou) {
          upsertParty({
            key: MEKA_HUB_SELF_PARTY_KEY,
            displayName:
              party.displayName.trim() ||
              input.selfDisplayName?.trim() ||
              options.defaultSelfName?.trim() ||
              'You',
            avatarUrl: party.avatarUrl ?? input.selfAvatarUrl ?? null,
            isYou: true,
            isOwner: party.isOwner,
            isRelay: false,
            lastUsedAt: party.lastUsedAt,
            days: cleanedDays,
          });
        } else {
          upsertParty({
            key: `${source.sourceId}:${party.key}`,
            displayName: formatPartyLabel(
              party.displayName,
              source,
              multiSource,
              party.isRelay,
              disambiguatedSources?.get(source.sourceId)?.compactLabel,
            ),
            avatarUrl: party.avatarUrl,
            isYou: false,
            isOwner: party.isOwner,
            isRelay: party.isRelay,
            lastUsedAt: party.lastUsedAt,
            days: cleanedDays,
          });
        }
      }
      continue;
    }

    unavailableCount++;
  }

  if (includedCount === 0) {
    return {
      usage: null,
      includedCount: 0,
      totalCount,
      notSharedCount,
      offlineCount,
      failedCount,
      unavailableCount,
      hasAnyData: false,
    };
  }

  const parties = [...partiesByKey.values()].sort((a, b) => {
    if (a.isYou !== b.isYou) return a.isYou ? -1 : 1;
    const tokenDiff = totalTokensForParty(b) - totalTokensForParty(a);
    if (tokenDiff !== 0) return tokenDiff;
    const lastDiff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
    if (lastDiff !== 0) return lastDiff;
    return a.key.localeCompare(b.key);
  });

  return {
    usage: {
      todayKey: effectiveTodayKey,
      coverageStart: minCoverageStart,
      parties,
    },
    includedCount,
    totalCount,
    notSharedCount,
    offlineCount,
    failedCount,
    unavailableCount,
    hasAnyData: true,
  };
}
