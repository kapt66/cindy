import {
  defineSettings,
  type SettingsSearchModule,
} from './settingsSearchTypes';

export const mekaAssistantSettings = defineSettings({
  tab: {
    id: 'mekaAssistant',
    tab: 'meka-assistant',
    targetId: 'settings-panel-meka-assistant',
    titleKey: 'settings.tabs.mekaAssistant',
    sectionKey: 'settings.tabs.mekaAssistant',
  },
  p4: {
    id: 'settings.meka.p4.title',
    fallbackTargetId: 'settings-panel-meka-assistant',
    tab: 'meka-assistant',
    targetId: 'settings-search-target-meka-assistant-p4',
    titleKey: 'settings.meka.p4.title',
    sectionKey: 'settings.tabs.mekaAssistant',
    descriptionKey: 'settings.meka.p4.description',
    keywordKeys: ['settings.meka.p4.matchedTitle'],
    aliases: ['p4', 'saga2', '功能路径', '项目根', 'SAGA2 P4 路径', 'P4 路径'],
  },
  localServer: {
    id: 'settings.meka.localServer.title',
    fallbackTargetId: 'settings-panel-meka-assistant',
    tab: 'meka-assistant',
    targetId: 'settings-search-target-meka-assistant-local-server',
    titleKey: 'settings.meka.localServer.title',
    sectionKey: 'settings.tabs.mekaAssistant',
    descriptionKey: 'settings.meka.localServer.description',
    aliases: ['saga2', 'server', '本地服务器', '服务器路径'],
  },
  router: {
    id: 'settings.meka.router.title',
    fallbackTargetId: 'settings-panel-meka-assistant',
    tab: 'meka-assistant',
    targetId: 'settings-search-target-meka-assistant-router',
    titleKey: 'settings.meka.router.title',
    sectionKey: 'settings.tabs.mekaAssistant',
    descriptionKey: 'settings.meka.router.description',
    keywordKeys: [
      'settings.meka.router.disconnectConfirm.title',
      'settings.meka.router.disconnectConfirm.description',
      'settings.meka.router.clientsTitle',
      'settings.meka.router.templatesTitle',
    ],
    aliases: ['mcpr', 'mcp router', 'MCPRouter', '工具客户端'],
  },
  design: {
    id: 'settings.meka.design.title',
    fallbackTargetId: 'settings-panel-meka-assistant',
    tab: 'meka-assistant',
    targetId: 'settings-search-target-meka-assistant-design',
    titleKey: 'settings.meka.design.title',
    sectionKey: 'settings.tabs.mekaAssistant',
    descriptionKey: 'settings.meka.design.description',
    keywordKeys: [
      'settings.meka.design.conflict.title',
      'settings.meka.design.conflict.description',
      'settings.meka.design.disconnectConfirm.title',
      'settings.meka.design.disconnectConfirm.description',
      'settings.meka.design.dialogTitle',
    ],
    aliases: ['mekadesign', 'MekaDesign', '设计'],
  },
});

export default {
  id: 'meka-assistant',
  order: 18,
  entries: Object.values(mekaAssistantSettings),
} satisfies SettingsSearchModule;
