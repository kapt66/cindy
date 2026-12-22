import { useState, type ReactNode } from 'react';
import { LocateFixed, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useTaskListMode } from '@/hooks/useTaskListMode';
import { useMachineSwitcher } from '@/features/device-link/useMachineSwitcher';
import { DeviceChipStrip } from './DeviceChipStrip';
import { useSidebarDeviceView } from './deviceViewPrefs';
import { MachineSwitcherMenu } from './MachineSwitcherMenu';
import { sidebarContentFilterCount } from '../hooks/helpers/sidebarFilterCore';
import { SidebarFilterPopover, type SidebarPluginHarness } from './SidebarFilterPopover';
import { HEADER_HOVER_ACTION_CLASS, SidebarFoldAllButton } from './SidebarHeaderActions';
import type { ProjectNode as ProjectNodeData } from '../lib/projectGrouping';
import type { UseSidebarFilterReturn } from '../hooks/useSidebarFilter';

interface HeaderAction {
  label: string;
  Icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
}
export function MainListScopeHeader({
  filter,
  allKnownProjects,
  dialogueCount = 0,
  pluginHarnesses,
  hasRemoteDevices,
  fold = null,
  onLocateSession,
}: {
  filter: UseSidebarFilterReturn;
  allKnownProjects: ProjectNodeData[];
  dialogueCount?: number;
  pluginHarnesses?: readonly SidebarPluginHarness[];
  hasRemoteDevices: boolean;
  fold?: HeaderAction | null;
  onLocateSession?: () => void;
}): ReactNode {
  const { t } = useTranslation();
  const { mode } = useTaskListMode();
  const showReminder = mode === 'inbox' && sidebarContentFilterCount(filter, mode) > 0;
  const [displaySettingsOpen, setDisplaySettingsOpen] = useState(false);
  const multipleDevices = useMachineSwitcher().devices.length > 0;
  const showDeviceChips = useSidebarDeviceView() === 'devices' && multipleDevices;
  return (
    <div className="flex flex-col">
      <div className="group/sidebar-header flex h-6 items-center justify-between pr-0 pl-6">
        <div className="flex min-w-0 items-center gap-1">
          <MachineSwitcherMenu />
        </div>
        <div className="flex shrink-0 items-center gap-0.5 -mt-px">
          <div className="flex items-center gap-0.5 -mt-px">
            {onLocateSession ? (
              <div className={HEADER_HOVER_ACTION_CLASS}>
                <SidebarFoldAllButton
                  label={t('ccAgent.sidebar.locateCurrentSession')}
                  Icon={LocateFixed}
                  onClick={onLocateSession}
                />
              </div>
            ) : null}
            {fold ? (
              <div className={HEADER_HOVER_ACTION_CLASS}>
                <SidebarFoldAllButton
                  label={fold.label}
                  Icon={fold.Icon}
                  onClick={fold.onClick}
                  disabled={fold.disabled}
                />
              </div>
            ) : null}
            <div className={showReminder ? undefined : HEADER_HOVER_ACTION_CLASS}>
              <SidebarFilterPopover
                filter={filter}
                allKnownProjects={allKnownProjects}
                dialogueCount={dialogueCount}
                pluginHarnesses={pluginHarnesses}
                hasRemoteDevices={hasRemoteDevices}
                open={displaySettingsOpen}
                onOpenChange={setDisplaySettingsOpen}
              />
            </div>
          </div>
        </div>
      </div>
      {showDeviceChips ? <DeviceChipStrip /> : null}
    </div>
  );
}
