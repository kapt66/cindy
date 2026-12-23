import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { listMekaSkillCatalog } from '../skillCatalog.js';

describe('listMekaSkillCatalog', () => {
  const roots: string[] = [];
  const createTempDir = async (prefix: string) => {
    const root = await mkdtemp(path.join(os.tmpdir(), prefix));
    roots.push(root);
    return root;
  };

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('lists three-level bundled skills and reads their frontmatter', async () => {
    const root = await createTempDir('meka-skill-catalog-');
    const skillRoot = path.join(root, '通用', 'platform', 'platform-capabilities');
    await mkdir(skillRoot, { recursive: true });
    await writeFile(
      path.join(skillRoot, 'SKILL.md'),
      [
        '---',
        'name: platform-capabilities',
        'description: Platform capabilities',
        'metadata:',
        '  display-name: "平台外部能力"',
        '  purpose: Route repository work',
        '---',
        '# Platform',
      ].join('\n'),
      'utf8',
    );

    await expect(listMekaSkillCatalog(root)).resolves.toEqual([
      {
        skillId: 'platform-capabilities',
        displayName: '平台外部能力',
        category: '通用',
        subCategory: 'platform',
        description: 'Platform capabilities',
        purpose: 'Route repository work',
        filePath: '通用/platform/platform-capabilities/SKILL.md',
      },
    ]);
  });

  it('returns an empty catalog when the bundled root does not exist', async () => {
    const root = await createTempDir('meka-skill-catalog-missing-');
    await expect(listMekaSkillCatalog(path.join(root, 'missing'))).resolves.toEqual([]);
  });

  it('skips CP437/Latin1/CP1252 mojibake sibling directories for both GBK and UTF-8 bytes left behind by legacy non-UTF-8 Windows hotfix overlays', async () => {
    const root = await createTempDir('meka-skill-catalog-mojibake-');
    const skillBody = [
      '---',
      'name: meka-submit-flow',
      'description: Submit review flow',
      '---',
      '# Submit Flow',
    ].join('\n');
    for (const category of ['通用', '═¿╙├', 'Í¨ÓÃ', 'ΘÇÜτö¿', 'é€šç”¨']) {
      const skillRoot = path.join(root, category, 'platform', 'meka-submit-flow');
      await mkdir(skillRoot, { recursive: true });
      await writeFile(path.join(skillRoot, 'SKILL.md'), skillBody, 'utf8');
    }

    await expect(listMekaSkillCatalog(root)).resolves.toEqual([
      {
        skillId: 'meka-submit-flow',
        category: '通用',
        subCategory: 'platform',
        description: 'Submit review flow',
        filePath: '通用/platform/meka-submit-flow/SKILL.md',
      },
    ]);
  });
});
