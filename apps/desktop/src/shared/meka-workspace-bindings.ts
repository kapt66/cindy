import type { MekaRouterInstance } from './meka-router.js';

export type MekaWorkspaceBindings =
  | { status: 'unbound' | 'unavailable' }
  | { status: 'bound'; ids: ReadonlySet<string>; instances: readonly MekaRouterInstance[] };

interface MekaWorkspaceBindingSource {
  getProjectBindings(projectId: string): Promise<readonly string[]>;
  get(): Promise<{ configured: boolean }>;
  listInstances(): Promise<readonly MekaRouterInstance[]>;
}

export async function readMekaWorkspaceBindings(
  source: MekaWorkspaceBindingSource, projectId: string, isCurrent: () => boolean = () => true,
): Promise<MekaWorkspaceBindings> {
  const ids = new Set(await source.getProjectBindings(projectId));
  if (!isCurrent()) return { status: 'unavailable' };
  if (!ids.size) return { status: 'unbound' };
  if (!(await source.get()).configured || !isCurrent()) return { status: 'unavailable' };
  const instances = await source.listInstances();
  if (!isCurrent()) return { status: 'unavailable' };
  return { status: 'bound', ids, instances: instances.filter((instance) => ids.has(instance.id)) };
}
