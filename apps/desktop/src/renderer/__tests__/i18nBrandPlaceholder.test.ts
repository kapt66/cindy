import { describe, it, expect } from 'vitest';

import { BRAND_NAME } from '@cindy/maker-shared/branding';
import { i18n } from '../i18n';
import { SUPPORTED_LOCALES } from '../../shared/locale';

describe('locale 品牌名插值', () => {
  it('{{appName}} 由 defaultVariables 注入为 BRAND_NAME(端到端)', () => {
    const rendered = i18n.t('update.moveToApplications.message');
    expect(rendered).toContain(BRAND_NAME);
    expect(rendered).not.toContain('{{appName}}');
  });

  it('数据库版本恢复页在全部已支持语言中使用当前产品展示名', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const t = i18n.getFixedT(locale);
      for (const key of [
        'localDbFatal.updateReady.description',
        'localDbFatal.preparing.description',
        'localDbFatal.applyExhausted.description',
      ]) {
        const rendered = t(key);
        expect(rendered).toContain(BRAND_NAME);
        expect(rendered).not.toContain('{{appName}}');
      }
    }
  });

  it('自动更新放弃后的手动安装引导使用当前产品展示名(全部已支持语言)', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const t = i18n.getFixedT(locale);
      for (const key of [
        'update.applyExhausted.description',
        'localDbFatal.applyExhausted.description',
      ]) {
        const rendered = t(key);
        expect(rendered).toContain(BRAND_NAME);
        expect(rendered).not.toContain('{{appName}}');
      }
    }
  });

  it('第四轮同步新增文案指应用自身时使用 {{appName}}(全部已支持语言)', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const t = i18n.getFixedT(locale);
      for (const key of [
        'taskMove.upgradeComputer',
        'taskMigration.limits',
        'taskMigration.defaultFolder',
        'usageHistory.description',
        'usageHistory.device.status.unsupported',
        'bots.groupChat.loadFailedDescription',
        'bots.groupChat.errors.hostNotReady',
      ]) {
        const rendered = t(key);
        expect(rendered).toContain(BRAND_NAME);
        expect(rendered).not.toContain('{{appName}}');
      }
    }
  });
});
