import { useCallback, useRef } from 'react';

import { createLogger } from '@/lib/logger';
import { openPluginInSidebar } from '@/features/right-sidebar/pluginPlacement';
import { findGlobalTabByInstance } from '@/features/right-sidebar/globalTabs';

import { findInstalledGhostByInstanceId, installedGhostStoragePart } from '../../../shared/pluginIdentity';
import type { InstalledGhost } from '../../../shared/ghost';

const log = createLogger('plugins.panelLauncher');

export type GhostPanelOpenResult = 'docked' | 'page' | 'unavailable';

export interface GhostPanelLauncher {
  openPanel: (id: string) => Promise<GhostPanelOpenResult>;
}

export function useGhostPanelLauncher({
  ghosts,
  openPageHost,
}: {
  ghosts: InstalledGhost[];
  openPageHost?: (instanceId: string) => void;
}): GhostPanelLauncher {
  const openPageHostRef = useRef(openPageHost);
  openPageHostRef.current = openPageHost;

  const openPanel = useCallback(
    async (id: string): Promise<GhostPanelOpenResult> => {
      const ghost = findInstalledGhostByInstanceId(ghosts, id);
      if (!ghost?.manifest.panel || ghost.enabled === false) return 'unavailable';
      const panel = ghost.manifest.panel;
      if (panel.position === 'tab') {
        if (!openPageHostRef.current) return 'unavailable';
        openPageHostRef.current(id);
        return 'page';
      }

      try {
        await openPluginInSidebar(ghost, 'panel');
      } catch (err) {
        log.warn('open docked plugin panel failed', { id, err });
        return 'unavailable';
      }
      if (!findGlobalTabByInstance(installedGhostStoragePart(ghost))) {
        log.warn('docked plugin panel tab was not created', { id });
        return 'unavailable';
      }
      return 'docked';
    },
    [ghosts],
  );

  return { openPanel };
}
