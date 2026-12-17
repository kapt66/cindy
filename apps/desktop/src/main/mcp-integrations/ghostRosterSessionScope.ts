import { AsyncLocalStorage } from 'node:async_hooks';
import type { AgentSessionHandle, StartSessionOptions } from '@cindy/maker-core';

const rosterSession = new AsyncLocalStorage<string | undefined>();

export function ghostRosterRemoteHostId(): string | undefined {
  return rosterSession.getStore();
}

export function withGhostRosterSessionScope<T extends { startSession(options: StartSessionOptions): Promise<AgentSessionHandle> }>(agent: T): T {
  return new Proxy(agent, {
    get(target, property) {
      if (property === 'startSession') {
        return (options: StartSessionOptions) => rosterSession.run(options.remoteHostId, () => target.startSession(options));
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
