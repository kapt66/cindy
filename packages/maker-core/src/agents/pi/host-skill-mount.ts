import fs from 'node:fs';
import path from 'node:path';

import { comparePiResourcePaths } from './project-resource-cli.js';

export type PiHostSkillMountStatus =
  | 'not-configured'
  | 'remote-session'
  | 'review-session'
  | 'resolved'
  | 'unavailable';

export interface PiHostSkillMount {
  readonly skillDirs: readonly string[];
  readonly status: PiHostSkillMountStatus;
}

function emptyMount(status: PiHostSkillMountStatus): PiHostSkillMount {
  return Object.freeze({ skillDirs: Object.freeze([]) as readonly string[], status });
}

function hasSkillEntrypoint(skillDir: string): boolean {
  for (const name of ['SKILL.md', 'skill.md']) {
    try {
      if (fs.statSync(path.join(skillDir, name)).isFile()) return true;
    } catch {
    }
  }
  return false;
}

export function resolvePiHostSkillMount(input: {
  pluginPath?: string | null;
  remoteHostId?: string | null;
  reviewMode?: boolean;
}): PiHostSkillMount {
  const pluginPath = typeof input.pluginPath === 'string' ? input.pluginPath.trim() : '';
  if (!pluginPath) return emptyMount('not-configured');
  if (input.remoteHostId) return emptyMount('remote-session');
  if (input.reviewMode) return emptyMount('review-session');

  try {
    const skillsRoot = path.join(pluginPath, 'skills');
    const skillDirs = fs
      .readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.') && entry.isDirectory())
      .map((entry) => path.join(skillsRoot, entry.name))
      .filter((skillDir) => hasSkillEntrypoint(skillDir))
      .sort(comparePiResourcePaths);
    if (skillDirs.length === 0) return emptyMount('unavailable');
    return Object.freeze({
      skillDirs: Object.freeze(skillDirs) as readonly string[],
      status: 'resolved',
    });
  } catch {
    return emptyMount('unavailable');
  }
}
