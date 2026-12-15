import { parsePluginInstanceId } from '../../shared/pluginIdentity.js';
import { mekaDevRuntimeId } from './mekaDevRuntimeId.js';

const remoteProjectManager = 'mcpr-project-manager';
const remoteProjectManagerDev = mekaDevRuntimeId(remoteProjectManager);
const suppressedSkills = new Set(['submit-flow', 'remote-project-submit-flow']);

export function isHostSuppressedPluginSkill(
  instanceId: string,
  item: { name: string; dir: string },
  resolveLogicalId?: (id: string) => string,
): boolean {
  const id = parsePluginInstanceId(instanceId)?.ghostId ?? instanceId;
  return (id === remoteProjectManager || id === remoteProjectManagerDev || resolveLogicalId?.(id) === remoteProjectManager) &&
    (suppressedSkills.has(item.name) || suppressedSkills.has(item.dir.replace(/^skills\//u, '')));
}
