import { createHash } from 'node:crypto';
import path from 'node:path';

import { listAllFiles, readFile } from '@cindy/file-browser-core';
import { parseFrontmatter } from '../../../../../packages/maker-core/src/agents/shared/customization-scanner.js';
import type { MekaProjectMetadataItemType } from '../../shared/meka-projects.js';
import type { MekaProjectFile } from '../../shared/meka-projects.js';
import { createLogger } from '../logger.js';

const log = createLogger('meka-projects:metadata-scanner');

export interface DiscoveredMekaProjectMetadata {
  itemType: MekaProjectMetadataItemType;
  sourcePath: string;
  rootPath?: string;
  subProjectPath: string | null;
  name: string;
  description?: string;
  contentFingerprint: string;
}

export function mergeDiscoveredMekaProjectMetadata(
  current: MekaProjectFile,
  discovered: readonly DiscoveredMekaProjectMetadata[],
): MekaProjectFile {
  const previous = new Map(
    current.metadata.map((item) => [
      `${item.rootPath ?? ''}|${item.sourcePath}|${item.itemType}`,
      item,
    ]),
  );
  return {
    ...current,
    metadata: discovered.map((item) => {
      const old = previous.get(`${item.rootPath ?? ''}|${item.sourcePath}|${item.itemType}`);
      return {
        ...item,
        disciplines: old?.disciplines ?? [],
        domains: old?.domains ?? [],
        enabled: old?.enabled ?? true,
        ...(old?.displayName ? { displayName: old.displayName } : {}),
        ...(old?.description ? { description: old.description } : {}),
        ...(old?.notes ? { notes: old.notes } : {}),
      };
    }),
  };
}

export const METADATA_SCAN_EXCLUDED_DIRECTORIES = [
  '.git',
  '.svn',
  '.hg',
  'node_modules',
  '__pycache__',
  'vendor',
  '.venv',
  '.cache',
  '.vs',
  '.idea',
  '.vscode-test',
  'dist',
  'build',
  'out',
  '.next',
  'target',
  'bin',
  'obj',
  'Library',
  'library',
  'Temp',
  'temp',
  'Logs',
  'UserSettings',
  'AssetDepotOutput',
  'ChuangXiangEditorCache',
] as const;

const METADATA_SCAN_EXCLUDED_DIRECTORIES_GLOB =
  `!**/{${METADATA_SCAN_EXCLUDED_DIRECTORIES.join(',')}}/**`;

const METADATA_SCAN_GLOBS = [
  '**/AGENTS.md',
  '**/CLAUDE.md',
  '**/SKILL.md',
  '**/.cursorrules',
  '**/rules.md',
  '**/.mcp.json',
  '**/mcp.json',
  '**/.p4ignore',
  METADATA_SCAN_EXCLUDED_DIRECTORIES_GLOB,
] as const;

function metadataType(sourcePath: string): MekaProjectMetadataItemType | null {
  const name = path.posix.basename(sourcePath);
  if (name === 'AGENTS.md' || name === 'CLAUDE.md') return 'agents-md';
  if (name === 'SKILL.md') return 'skill';
  if (name === '.cursorrules' || name === 'rules.md') return 'rule';
  if (name === '.mcp.json' || name === 'mcp.json') return 'mcp';
  return null;
}

function canonicalPath(candidate: string): string | null {
  const slashed = candidate.replaceAll('\\', '/').replace(/^\.\/+/, '');
  const normalized = path.posix.normalize(slashed);
  if (
    !slashed ||
    normalized !== slashed ||
    path.posix.isAbsolute(slashed) ||
    normalized === '..' ||
    normalized.startsWith('../')
  )
    return null;
  return normalized;
}

export function inferMekaSubProjectPath(
  sourcePath: string,
  files: readonly string[],
): string | null {
  const owners = files
    .filter((file) => path.posix.basename(file) === '.p4ignore')
    .map((file) => path.posix.dirname(file))
    .filter((dir) => dir !== '.')
    .sort((a, b) => b.length - a.length || a.localeCompare(b));
  const owner = owners.find((dir) => sourcePath === dir || sourcePath.startsWith(`${dir}/`));
  if (owner) return owner;
  if (!files.includes('.p4ignore') && owners.length === 0) return null;
  return sourcePath.includes('/') ? sourcePath.split('/')[0]! : null;
}

function fallbackName(sourcePath: string, type: MekaProjectMetadataItemType): string {
  if (type === 'skill') return path.posix.basename(path.posix.dirname(sourcePath)) || 'skill';
  if (type === 'mcp') return 'mcp';
  return path.posix.basename(sourcePath);
}

const REFERENCE_DESCRIPTION_MAX_LENGTH = 300;

const DESCRIPTION_SENTENCE_BREAK = /[。！？；!?;]|\.(?=\s|$)/;

function boundDescription(raw: string): string | undefined {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  if (collapsed.length <= REFERENCE_DESCRIPTION_MAX_LENGTH) return collapsed;
  const characters = Array.from(collapsed);
  if (characters.length <= REFERENCE_DESCRIPTION_MAX_LENGTH) return collapsed;
  const head = characters.slice(0, REFERENCE_DESCRIPTION_MAX_LENGTH - 3).join('').trimEnd();
  return `${head}...`;
}

function firstSentence(text: string): string {
  const match = DESCRIPTION_SENTENCE_BREAK.exec(text);
  if (!match || match.index === 0) return text;
  return text.slice(0, match.index + match[0].length);
}

function stripFrontmatterBlock(content: string): string {
  const normalized = content.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return normalized;
  for (let index = 1; index < lines.length; index += 1) {
    const delimiter = lines[index]!.trim();
    if (delimiter === '---' || delimiter === '...') return lines.slice(index + 1).join('\n');
  }
  return normalized;
}

const REFERENCE_LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])\s+/;

function probeReferenceBody(content: string): { heading?: string; paragraph?: string } {
  const lines = stripFrontmatterBlock(content).split(/\r?\n/);
  const paragraph: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const fenceMarker = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      if (fenceMarker && fenceMarker[1]!.startsWith(fence)) fence = null;
      continue;
    }
    if (fenceMarker) {
      if (paragraph.length > 0) break;
      fence = fenceMarker[1]!.slice(0, 1);
      continue;
    }
    const heading = /^\s{0,3}#{1,6}(?:\s+(.*))?$/.exec(line);
    if (heading) {
      if (paragraph.length > 0) break;
      const text = (heading[1] ?? '').replace(/\s+#+\s*$/, '').trim();
      if (text) return { heading: text };
      continue;
    }
    if (!line.trim()) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (/^\s{0,3}(?:=+|-{2,}|[*_]{3,})\s*$/.test(line)) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(line.trim().replace(REFERENCE_LIST_MARKER, ''));
  }
  return paragraph.length > 0 ? { paragraph: paragraph.join(' ') } : {};
}

function describe(
  sourcePath: string,
  type: MekaProjectMetadataItemType,
  content: string,
): { name: string; description?: string } {
  if (type === 'skill') {
    const parsed = parseFrontmatter(content);
    const rawName = parsed.frontmatter?.name;
    return {
      name:
        typeof rawName === 'string' && rawName.trim()
          ? rawName.trim()
          : fallbackName(sourcePath, type),
      ...(parsed.description ? { description: parsed.description } : {}),
    };
  }
  if (type === 'mcp') {
    try {
      const parsed = JSON.parse(content) as {
        mcpServers?: Record<string, unknown>;
        servers?: Record<string, unknown>;
      };
      const ids = Object.keys(parsed.mcpServers ?? parsed.servers ?? {}).sort();
      if (ids.length > 0)
        return { name: ids.length === 1 ? ids[0]! : `${ids[0]} +${ids.length - 1}` };
    } catch {
    }
  }
  if (type === 'agents-md' || type === 'rule') {
    const parsed = parseFrontmatter(content);
    const frontmatterTitle = parsed.frontmatter?.title;
    const fromFrontmatter =
      boundDescription(parsed.description ?? '') ??
      boundDescription(typeof frontmatterTitle === 'string' ? frontmatterTitle : '');
    if (fromFrontmatter) {
      return { name: fallbackName(sourcePath, type), description: fromFrontmatter };
    }
    const body = probeReferenceBody(content);
    const fromBody =
      boundDescription(body.heading ?? '') ??
      boundDescription(firstSentence(body.paragraph ?? ''));
    return {
      name: fallbackName(sourcePath, type),
      ...(fromBody ? { description: fromBody } : {}),
    };
  }
  return { name: fallbackName(sourcePath, type) };
}

function isBareAgentsInclude(content: string): boolean {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length === 1 && lines[0] === '@AGENTS.md';
}

function isAcceptableClaudeAlias(claudeContent: string, agentsContent: string): boolean {
  return claudeContent === agentsContent || isBareAgentsInclude(claudeContent);
}

function warnOnDivergentClaudeAliases(
  root: string,
  items: readonly Pick<DiscoveredMekaProjectMetadata, 'itemType' | 'sourcePath'>[],
  contents: ReadonlyMap<string, string>,
): void {
  for (const item of items) {
    if (item.itemType !== 'agents-md') continue;
    if (path.posix.basename(item.sourcePath) !== 'CLAUDE.md') continue;
    const siblingPath = path.posix.join(path.posix.dirname(item.sourcePath), 'AGENTS.md');
    const claudeContent = contents.get(item.sourcePath);
    const agentsContent = contents.get(siblingPath);
    if (claudeContent === undefined || agentsContent === undefined) continue;
    if (isAcceptableClaudeAlias(claudeContent, agentsContent)) continue;
    try {
      log.warn(
        'Meka project CLAUDE.md does not alias its sibling AGENTS.md: make it a bare `@AGENTS.md` include, make it byte-identical, or accept the divergence deliberately and record the reason in that item\'s notes in the project metadata panel',
        {
          root,
          claudePath: path.join(root, item.sourcePath),
          agentsPath: path.join(root, siblingPath),
          claudeBytes: Buffer.byteLength(claudeContent, 'utf8'),
          agentsBytes: Buffer.byteLength(agentsContent, 'utf8'),
        },
      );
    } catch {
    }
  }
}

export async function discoverLocalMekaProjectMetadata(
  projectRoot: string,
  rgPath: string,
  additionalRoots: readonly string[] = [],
): Promise<DiscoveredMekaProjectMetadata[]> {
  if (!path.isAbsolute(projectRoot)) throw new Error('project root must be absolute');
  if (additionalRoots.some((root) => !path.isAbsolute(root))) {
    throw new Error('additional project roots must be absolute');
  }
  const primaryRoot = path.resolve(projectRoot);
  const rootKey = (root: string) =>
    process.platform === 'win32' ? path.normalize(root).toLowerCase() : path.normalize(root);
  const uniqueAdditionalRoots: string[] = [];
  const seenRoots = new Set([rootKey(primaryRoot)]);
  for (const additionalRoot of additionalRoots) {
    const root = path.resolve(additionalRoot);
    const key = rootKey(root);
    if (!seenRoots.has(key)) {
      seenRoots.add(key);
      uniqueAdditionalRoots.push(root);
    }
  }
  const roots = [
    { root: primaryRoot, rootPath: undefined as string | undefined },
    ...uniqueAdditionalRoots.map((root) => ({ root, rootPath: root })),
  ];
  const discovered = await Promise.all(
    roots.map(async ({ root, rootPath }) => {
      const listed = await listAllFiles({
        workdir: root,
        rgPath,
        globs: METADATA_SCAN_GLOBS,
      });
      if (listed.truncated) {
        throw new Error(`Meka project metadata scan was truncated: ${root}`);
      }
      const files = [
        ...new Set(listed.files.map(canonicalPath).filter((item): item is string => Boolean(item))),
      ].sort((a, b) => a.localeCompare(b));
      const candidates = files
        .map((sourcePath) => ({ sourcePath, itemType: metadataType(sourcePath) }))
        .filter(
          (item): item is { sourcePath: string; itemType: MekaProjectMetadataItemType } =>
            item.itemType !== null,
        );
      const contents = new Map<string, string>();
      const items = await Promise.all(
        candidates.map(async ({ sourcePath, itemType }) => {
          const content = (await readFile(root, sourcePath)).content;
          contents.set(sourcePath, content);
          return {
            itemType,
            sourcePath,
            ...(rootPath ? { rootPath } : {}),
            subProjectPath: inferMekaSubProjectPath(sourcePath, files),
            ...describe(sourcePath, itemType, content),
            contentFingerprint: createHash('sha256').update(content, 'utf8').digest('hex'),
          };
        }),
      );
      warnOnDivergentClaudeAliases(root, items, contents);
      return items;
    }),
  );
  return discovered.flat();
}
