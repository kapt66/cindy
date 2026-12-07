import { getMekaRemoteCommandSpec, isMekaRemoteTaskActive } from '../../../../shared/meka-remote-tasks';
import { useMekaRemoteTaskContext, type MekaRemoteCommandOptions, type MekaRemoteWorkspaceCommand } from './MekaRemoteTaskProvider';

export function useMekaRemoteCommand(input?: MekaRemoteWorkspaceCommand, options?: MekaRemoteCommandOptions) {
  const context = useMekaRemoteTaskContext();
  const slot = input && context?.mekaSlot(input);
  const taskId = slot && context?.state.activeTaskIdBySlot[slot];
  const task = taskId ? context?.state.tasksById[taskId] : undefined;
  const loading = !!(slot && (context?.pending.has(slot) || (task && isMekaRemoteTaskActive(task.state))));
  const spec = input ? getMekaRemoteCommandSpec(input.commandId) : undefined;
  return {
    available: context?.available ?? false,
    loading,
    task,
    spec,
    mekaRun: context?.mekaRun,
    run: () => input && context?.mekaRun(input, options),
  };
}
