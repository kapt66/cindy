import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const read = (relative: string): string =>
  readFileSync(resolve(__dirname, relative), 'utf8').replace(/\r\n/g, '\n');

const sessionHeaderSource = read('../../../cc-agent/SessionContentHeader.tsx');
const mainLayoutSource = read('../../../../components/layout/MainLayout.tsx');

describe('「远程工作区」入口位置', () => {
  it('renders the entry inside the session title row, after the overflow menu', () => {
    expect(sessionHeaderSource).toContain(
      "import { RemoteWorkspaceAdminButton } from '@/features/remote-workspace/admin/RemoteWorkspaceAdminButton';",
    );
    const menuClose = sessionHeaderSource.indexOf('</DropdownMenu>');
    const entry = sessionHeaderSource.indexOf('<RemoteWorkspaceAdminButton');
    const review = sessionHeaderSource.indexOf('<MekaReviewHeaderButton');
    const gitBadge = sessionHeaderSource.indexOf('<GitContextBadge');
    const pluginSlot = sessionHeaderSource.indexOf('<PluginUiSlot');
    expect(menuClose).toBeGreaterThan(-1);
    expect(entry).toBeGreaterThan(menuClose);
    expect(review).toBeGreaterThan(entry);
    expect(gitBadge).toBeGreaterThan(review);
    expect(pluginSlot).toBeGreaterThan(gitBadge);
    expect(sessionHeaderSource).toContain('sessionId={session.id}');
    expect(sessionHeaderSource).toContain('remoteHostId={session.remoteHostId}');
    expect(sessionHeaderSource).not.toContain('openMekaReviewDialog');
    expect(sessionHeaderSource).not.toContain('onOpenMekaReviewDialog');
  });

  it('is no longer mounted in the window-corner ContentHeader trailing slot', () => {
    expect(mainLayoutSource).not.toContain('RemoteWorkspaceAdminButton');
    expect(mainLayoutSource).not.toContain('shouldShowRemoteWorkspaceAdminEntry');
    const trailing = mainLayoutSource.slice(
      mainLayoutSource.indexOf('trailing={'),
      mainLayoutSource.indexOf('trailing={') + 1200,
    );
    expect(trailing).not.toContain('remote-workspace');
  });
});
