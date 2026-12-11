import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveP4ClientForDirectory } from '../p4ClientResolver';

const root = path.resolve('p4-workspaces');
const directory = path.join(root, 'chenxiaoyi', 'project');
const info = { clientName: 'wrong', clientRoot: path.join(root, 'chen'), clientHost: 'DESKTOP-RATNJTE',
  serverAddress: 'p4.example:1666', userName: 'chenxiaoyi' };

afterEach(() => vi.useRealTimers());

describe('resolveP4ClientForDirectory', () => {
  it('uses a covering default client or an info response without a root without listing clients', async () => {
    const readClients = vi.fn(async () => []);
    const { clientRoot: _root, ...withoutRoot } = info;
    for (const current of [{ ...info, clientRoot: path.dirname(directory) }, withoutRoot]) {
      await expect(resolveP4ClientForDirectory({ directory, info: current, readClients }))
        .resolves.toEqual({ resolvedClient: 'wrong', autoResolved: false });
    }
    expect(readClients).not.toHaveBeenCalled();
  });

  it('uses path boundaries and the deepest local-host root, including AltRoots', async () => {
    const readClients = vi.fn(async (): Promise<Record<string, string>[]> => [
      { client: 'chen', Host: 'DESKTOP-RATNJTE', Root: info.clientRoot },
      { client: 'other-host', Host: 'DESKTOP-OTHER', Root: directory },
      { client: 'hostless', Host: '', Root: directory },
      { client: 'top', Host: 'desktop-ratnjte', Root: root },
      { client: 'chenxiaoyi', Host: 'desktop-ratnjte', Root: 'relative', AltRoots0: path.dirname(directory), AltRoots1: root },
    ]);
    await expect(resolveP4ClientForDirectory({ directory, info, readClients }))
      .resolves.toEqual({ resolvedClient: 'chenxiaoyi', autoResolved: true });
    expect(readClients).toHaveBeenCalledExactlyOnceWith('chenxiaoyi');
  });

  it('uses a covering hostless client only when no covering local-host client exists', async () => {
    const readClients = async () => [
      { client: 'other-host', Host: 'elsewhere', Root: directory },
      { client: 'prefix-only', Host: info.clientHost, Root: info.clientRoot },
      { client: 'hostless', Host: '', Root: path.dirname(directory) },
    ];
    await expect(resolveP4ClientForDirectory({ directory, info, readClients })).resolves.toMatchObject({ resolvedClient: 'hostless' });
  });

  it('rejects equally specific clients and never switches off an explicit .p4config client', async () => {
    const readClients = vi.fn(async () => ['first', 'second'].map(client => ({ client, Host: info.clientHost, Root: directory })));
    await expect(resolveP4ClientForDirectory({ directory, info, explicitWorkspaceClient: true, readClients }))
      .rejects.toMatchObject({ code: 'P4_NOT_IN_CLIENT_VIEW' });
    expect(readClients).not.toHaveBeenCalled();
    await expect(resolveP4ClientForDirectory({ directory, info, readClients })).rejects.toMatchObject({ code: 'P4_CLIENT_AMBIGUOUS' });
  });

  it('distinguishes a noncovering default client from an unknown client', async () => {
    const readClients = async () => [];
    await expect(resolveP4ClientForDirectory({ directory, info, readClients })).rejects.toMatchObject({ code: 'P4_NOT_IN_CLIENT_VIEW' });
    await expect(resolveP4ClientForDirectory({ directory, info: { ...info, clientName: '*unknown*' }, readClients }))
      .rejects.toMatchObject({ code: 'P4_CLIENT_UNCONFIGURED' });
  });

  it.runIf(process.platform === 'win32')('matches Windows casing and requires a complete drive path', async () => {
    const readClients = vi.fn(async () => [{ client: 'drive-relative', Host: info.clientHost, Root: path.parse(directory).root.slice(0, 2) }]);
    await expect(resolveP4ClientForDirectory({ directory, info: { ...info, clientRoot: path.dirname(directory).toUpperCase() }, readClients }))
      .resolves.toMatchObject({ autoResolved: false });
    expect(readClients).not.toHaveBeenCalled();
    await expect(resolveP4ClientForDirectory({ directory, info, readClients })).rejects.toMatchObject({ code: 'P4_NOT_IN_CLIENT_VIEW' });
  });

  it('caches listings by connection and user for 30 seconds and bounds the cache to 16 entries', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const readClients = vi.fn(async () => [{ client: 'resolved', Host: info.clientHost, Root: root }]);
    const input = { directory, info, readClients, cacheScope: 'cache-test' };
    await resolveP4ClientForDirectory(input);
    await resolveP4ClientForDirectory({ ...input, directory: path.join(root, 'another') });
    expect(readClients).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 30_000);
    await resolveP4ClientForDirectory(input);
    expect(readClients).toHaveBeenCalledTimes(2);
    for (let n = 0; n < 16; n++) await resolveP4ClientForDirectory({ ...input, cacheScope: 'cache-test-' + n });
    await resolveP4ClientForDirectory(input);
    expect(readClients).toHaveBeenCalledTimes(19);
  });
});
