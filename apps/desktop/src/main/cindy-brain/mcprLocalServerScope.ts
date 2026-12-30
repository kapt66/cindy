import { MekaRouterUnavailableError } from '../meka-settings/mekaRouterFailure.js';

export function createMcprLocalServerScope<T extends { stopAll(): Promise<void> }>(
  getScope: () => { key: string; userDataPath: string } | null,
  create: (userDataPath: string, assertCurrent: () => void) => T,
  reportStopFailed: (error: unknown) => void,
) {
  let active: T | null = null;
  let stopping: Promise<void> | null = null;
  let epoch = 0;

  return {
    stop(): Promise<void> | null {
      epoch += 1;
      const previous = active;
      active = null;
      if (previous) {
        const pending = previous.stopAll().catch(reportStopFailed).finally(() => {
          if (stopping === pending) stopping = null;
        });
        stopping = pending;
      }
      return stopping;
    },
    async run<R>(invoke: (server: T) => Promise<R>): Promise<R> {
      const scope = getScope();
      const requestEpoch = epoch;
      const assertCurrent = () => {
        const current = getScope();
        if (!scope || current?.key !== scope.key || current.userDataPath !== scope.userDataPath || epoch !== requestEpoch) {
          throw new MekaRouterUnavailableError('account-transition');
        }
      };
      if (!scope) throw new MekaRouterUnavailableError('account-transition');
      assertCurrent();
      await stopping;
      assertCurrent();
      active ??= create(scope.userDataPath, assertCurrent);
      const result = await invoke(active);
      assertCurrent();
      return result;
    },
  };
}
