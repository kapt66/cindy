/**
 * MainListScopeHeader — 主列表范围标题行。
 * ---------------------------------------------------------------------------
 * 范围标题必须恒在(2026-08-13 定稿 + 第 4 轮 review P1):空账户、只剩置顶、
 * 远程目录 / 任务全屏 loading/error、所选设备连接中,都不能把「全部任务 ▾」
 * 和两项设置入口摘掉。ProjectsSection 有内容时画完整段头(含折叠按钮);
 * 无内容或父级占位分支只画这一行。
 *
 * 连着多台设备时(2026-12-06 用户定稿),段头右侧常驻一个展示方式开关
 * (DeviceViewToggle):默认仍是一个垂直列表;切到「按设备查看」后,段头下多一排
 * 设备标签(DeviceChipStrip)。只有本机一台设备时两者都不出现,段头与以前完全一样。
 */
import { useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

import { useTaskListMode } from '@/hooks/useTaskListMode';
import { useMachineSwitcher } from '@/features/device-link/useMachineSwitcher';
import { DeviceChipStrip } from './DeviceChipStrip';
import { DeviceViewToggle } from './DeviceViewToggle';
import { useSidebarDeviceView } from './deviceViewPrefs';
import { MachineSwitcherMenu } from './MachineSwitcherMenu';
import { sidebarContentFilterCount } from '../hooks/helpers/sidebarFilterCore';
import { SidebarFilterPopover, type SidebarPluginHarness } from './SidebarFilterPopover';
import { HEADER_HOVER_ACTION_CLASS, SidebarFoldAllButton } from './SidebarHeaderActions';
import type { ProjectNode as ProjectNodeData } from '../lib/projectGrouping';
import type { UseSidebarFilterReturn } from '../hooks/useSidebarFilter';

// 段头右侧动作区的 hover 显隐与折叠按钮走共用件 `./SidebarHeaderActions`(WL-3.3:
// 本段头与「Meka 助理」段头必须逐像素一致)。上游 origin/main 在 2026-11 把该规则又内联
// 回各 section 各写一份;Meka 侧继续保留单一实现(两份内容当时逐字相同),不回退成两套。
export function MainListScopeHeader({
  filter,
  allKnownProjects,
  dialogueCount = 0,
  pluginHarnesses,
  hasRemoteDevices,
  fold = null,
}: {
  filter: UseSidebarFilterReturn;
  allKnownProjects: ProjectNodeData[];
  dialogueCount?: number;
  pluginHarnesses?: readonly SidebarPluginHarness[];
  hasRemoteDevices: boolean;
  fold?: {
    label: string;
    Icon: LucideIcon;
    onClick: () => void;
    disabled: boolean;
  } | null;
}): ReactNode {
  const { mode } = useTaskListMode();
  // 收件箱里有筛选或隐藏生效时按钮常驻，方便恢复列表；显示设置不再带提醒点。
  const showReminder = mode === 'inbox' && sidebarContentFilterCount(filter) > 0;
  const [displaySettingsOpen, setDisplaySettingsOpen] = useState(false);
  // 与范围下拉同一口径:当前真有可展示的远程设备才算「多台设备」。已存的展示方式
  // 在只剩本机时不生效也不改写,再连上别的设备时沿用。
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
            {/* 展示方式开关不跟随 hover:它是多设备用户切换视图的入口,藏起来就找不到了。 */}
            {multipleDevices ? <DeviceViewToggle /> : null}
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
            {/* 收件箱有筛选生效时设置按钮常驻，否则跟随段头 hover 出现。 */}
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
