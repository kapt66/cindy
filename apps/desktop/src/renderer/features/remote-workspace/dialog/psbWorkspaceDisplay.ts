import type {
  PsbRemoteWorkspace,
  PsbWorkspaceHealth,
} from '../../../../shared/psb-remote-workspace';

export function psbWorkspaceNote(workspace: PsbRemoteWorkspace): string {
  const note = (workspace as { readonly note?: unknown }).note;
  return typeof note === 'string' ? note.trim() : '';
}

export function shortPsbWorkspaceId(workspaceId: string): string {
  const value = workspaceId.trim();
  return value.length > 8 ? `${value.slice(0, 8)}…` : value;
}

export const PSB_WORKSPACE_SECONDARY_SEPARATOR = ' · ';

export interface PsbWorkspaceDisplayParts {
  clientName: string;
  workspaceId: string;
  workspaceTitle?: string;
  directoryName?: string | null;
}

export function psbWorkspaceInstanceName(input: {
  directoryName?: string | null;
  workspaceTitle?: string | null;
}): string {
  const directoryName = input.directoryName?.trim() ?? '';
  if (directoryName) return directoryName;
  return input.workspaceTitle?.trim() ?? '';
}

export function psbWorkspaceDisplayName(parts: PsbWorkspaceDisplayParts): string {
  const instanceName = psbWorkspaceInstanceName(parts);
  if (instanceName) return instanceName;
  const shortId = shortPsbWorkspaceId(parts.workspaceId);
  const clientName = parts.clientName.trim();
  if (clientName && shortId) return `${clientName}-${shortId}`;
  return shortId || parts.workspaceId;
}

export function psbWorkspaceTemplateMachineText(input: {
  templateTitle?: string | null;
  clientName?: string | null;
  primaryName?: string | null;
}): string | null {
  const primaryName = input.primaryName?.trim() ?? '';
  const parts: string[] = [];
  for (const raw of [input.templateTitle, input.clientName]) {
    const value = raw?.trim() ?? '';
    if (!value || value === primaryName || parts.includes(value)) continue;
    parts.push(value);
  }
  return parts.length > 0 ? parts.join(PSB_WORKSPACE_SECONDARY_SEPARATOR) : null;
}

export function psbWorkspaceRowDisplayName(workspace: PsbRemoteWorkspace): string {
  return psbWorkspaceDisplayName({
    clientName: workspace.clientName,
    workspaceId: workspace.id,
    workspaceTitle: workspace.title,
    directoryName: workspace.directoryName,
  });
}

export function psbWorkspaceTargetDisplayName(target: {
  workspaceId: string;
  clientName: string;
  workspaceTitle: string;
  directoryName?: string | null;
}): string {
  return psbWorkspaceDisplayName({
    clientName: target.clientName,
    workspaceId: target.workspaceId,
    workspaceTitle: target.workspaceTitle,
    directoryName: target.directoryName,
  });
}

export function psbWorkspaceSecondaryText(workspace: PsbRemoteWorkspace): string | null {
  const instanceName = psbWorkspaceInstanceName({
    directoryName: workspace.directoryName,
    workspaceTitle: workspace.title,
  });
  return psbWorkspaceTemplateMachineText({
    templateTitle: workspace.templateTitle,
    clientName: instanceName ? workspace.clientName : '',
    primaryName: instanceName || psbWorkspaceRowDisplayName(workspace),
  });
}

export function psbWorkspaceUnavailableReason(
  workspace: PsbRemoteWorkspace,
  health: PsbWorkspaceHealth,
  t: (key: string, options?: Record<string, string>) => string,
): string | null {
  if (health.canStartSession) return null;
  if (health.tone === 'warn') {
    const name = workspace.occupancy.personName.trim();
    return name
      ? t('remoteWorkspace.error.occupiedByOther', { name })
      : t('remoteWorkspace.error.workspaceOccupied');
  }
  return t(health.badgeKey);
}

export interface PsbWorkspaceRowLabels {
  readonly name: string;
  readonly secondary: string | null;
}

export function psbWorkspaceRowLabels(
  workspaces: readonly PsbRemoteWorkspace[],
): ReadonlyMap<string, PsbWorkspaceRowLabels> {
  const rows = workspaces.map((workspace) => ({
    workspace,
    name: psbWorkspaceRowDisplayName(workspace),
    secondary: psbWorkspaceSecondaryText(workspace),
  }));

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.name}\u0000${row.secondary ?? ''}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const row of group) {
      const shortId = shortPsbWorkspaceId(row.workspace.id);
      row.name = `${row.name}-${shortId}`;
    }
    const stillColliding = new Set<string>();
    const seen = new Map<string, number>();
    for (const row of group) {
      const key = `${row.name}\u0000${row.secondary ?? ''}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    for (const [key, count] of seen) {
      if (count > 1) stillColliding.add(key);
    }
    for (const row of group) {
      if (!stillColliding.has(`${row.name}\u0000${row.secondary ?? ''}`)) continue;
      row.name = `${psbWorkspaceRowDisplayName(row.workspace)}-${row.workspace.id.trim()}`;
    }
  }

  return new Map(
    rows.map((row) => [row.workspace.id, { name: row.name, secondary: row.secondary }]),
  );
}
