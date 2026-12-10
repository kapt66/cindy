// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '@/i18n';
import { formatWorkspaceOccupancy } from '../occupancyLabel';

function occupancy(patch: {
  occupied?: boolean;
  byMe?: boolean;
  personName?: string;
} = {}) {
  return {
    occupied: true,
    byMe: false,
    personName: '',
    ...patch,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
});

describe('formatWorkspaceOccupancy', () => {
  it('shows the person name and appends （你） when the occupant is me', () => {
    expect(
      formatWorkspaceOccupancy(occupancy({ byMe: true, personName: '张三' }), i18n.t),
    ).toBe('张三（你）');
  });

  it('shows the other person’s name without a suffix', () => {
    expect(formatWorkspaceOccupancy(occupancy({ personName: '李四' }), i18n.t)).toBe('李四');
  });

  it('falls back to 你 / 他人 when PSB gave no name', () => {
    expect(formatWorkspaceOccupancy(occupancy({ byMe: true }), i18n.t)).toBe('你');
    expect(formatWorkspaceOccupancy(occupancy({ byMe: false }), i18n.t)).toBe('他人');
  });

  it('keeps 无 for a free workspace', () => {
    expect(
      formatWorkspaceOccupancy(occupancy({ occupied: false }), i18n.t),
    ).toBe('无');
  });

  it('uses locale-specific brackets / pronouns instead of hardcoding them', async () => {
    await i18n.changeLanguage('en');
    expect(formatWorkspaceOccupancy(occupancy({ byMe: true, personName: 'Ada' }), i18n.t)).toBe(
      'Ada (you)',
    );
  });
});
