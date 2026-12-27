import { AppWindow, Bot, Cpu, FileCode2, FileInput, FilePen, FolderOpen, FolderPlus, GitBranch, Globe, GraduationCap, KeyRound, LayoutTemplate, Library, MapPin, Megaphone, MessageCircleQuestion, Network, PanelLeft, PanelRight, Puzzle, Radio, Smartphone, Sparkles, Terminal, Wrench, type LucideIcon } from 'lucide-react';

import type { GhostPermissionItem } from '../../../../shared/ghost';

const PERMISSION_ICON: Record<GhostPermissionItem['kind'], LucideIcon> = {
  cindy: Sparkles,
  agent: Bot,
  executor: Wrench,
  node: Cpu,
  tool: Wrench,
  command: Terminal,
  panel: PanelRight,
  'main-view': AppWindow,
  'task-view': PanelRight,
  code: FileCode2,
  subscribe: Radio,
  card: LayoutTemplate,
  network: Globe,
  notify: Megaphone,
  confirm: MessageCircleQuestion,
  fs: FilePen,
  library: Library,
  deviceSync: Radio,
  'session-context': MapPin,
  pick: FolderOpen,
  preview: AppWindow,
  'browser-extension': Puzzle,
  skill: GraduationCap,
  reveal: FolderOpen,
  workspace: FolderPlus,
  'meka-p4': GitBranch,
  'meka-provider-hub': Network,
  mcpr: Network,
  'live-screen': Smartphone,
  'file-opener': FileInput,
};

export function permissionItemIcon(item: GhostPermissionItem): LucideIcon {
  if (item.labelKey === 'panelLeft') return PanelLeft;
  if (
    item.labelKey === 'networkSecret' ||
    item.labelKey === 'networkSecretOauth' ||
    item.labelKey === 'networkSecretGhCli' ||
    item.labelKey === 'networkSecretIdentity'
  ) {
    return KeyRound;
  }
  return PERMISSION_ICON[item.kind] ?? Puzzle;
}
