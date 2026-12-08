import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  BookOpen,
  BriefcaseBusiness,
  Check,
  ChevronRight,
  Copy,
  Info,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Trash2,
  X,
  Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import {
  PluginManagementLayout,
  PluginManagementPage,
} from '@/features/plugin/PluginManagementLayout';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { Tip } from '@/components/ui/tooltip';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { emitMekaProjectsRolesChanged } from '@/lib/mekaProjectsRolesBus';
import type {
  MekaProject,
  MekaProjectFile,
  MekaProjectMetadata,
  MekaProjectMetadataConfigItem,
  MekaProjectMetadataItemType,
  MekaProjectMetadataSelection,
  MekaRoleMcpEntry,
  MekaRoleMcpInlineConfig,
  MekaRoleManifestFile,
  MekaRoleRule,
  MekaRoleSkillEntry,
  MekaRoleSkillSelection,
  MekaSkillCatalogEntry,
  MekaWorkflowType,
} from '../../../shared/meka-projects';
import { MEKA_GENERAL_DISCIPLINE, isMekaDefaultRole } from '../../../shared/meka-projects';
import { parseJiraIssueFromLink } from '../../../shared/jira';
import { MekaProjectRemoteInstances } from './MekaProjectRemoteInstances';
import { openRemoteWorkspaceAdminTab } from '@/features/remote-workspace/admin/remoteWorkspaceAdminTab';
import { useRemoteProjectBackend } from '@/hooks/useRemoteProjectBackend';
import { MekaProjectCreateDialog, type MekaProjectCreateInput } from './MekaProjectCreateDialog';

type DraftProject = {
  displayName: string;
  description: string;
  path: string;
  additionalPaths: string[];
  formalWorkflowEnabled: boolean;
  workflowType: MekaWorkflowType;
  jiraProjectKey: string;
  gitlabProjectUrl: string;
  disciplines: string[];
  domains: string[];
  rules: MekaRoleRule[];
  mcp: MekaRoleMcpEntry[];
};

/**
 * Per-list keys of the entries Main derived from a role's `useProjectDefaults` /
 * `includeAllProjectMetadata` / `includeAllBundledSkills` switches rather than from the manifest's
 * own lists, attached by `meka-role:read-manifest`.
 *
 * A derived row is laid back down by the runtime on every resolve, so removing it from the draft
 * cannot stick: the user deletes the row, the save succeeds, and the row returns. Only the row's
 * checkbox (`enabled: false`) is an exclusion the runtime honours, which is why the panel offers no
 * remove affordance for these keys and keeps the checkbox instead.
 *
 * **Display-only, never persisted.** Main attaches it to the read result and
 * `normalizeMekaRoleManifest` — a whitelist rebuild — drops it before anything reaches disk, so a
 * draft that still carries it writes the same manifest as one that does not.
 */
interface MekaRoleDerivedEntryKeys {
  rules: string[];
  skills: string[];
  mcp: string[];
  metadata: string[];
}

/**
 * A role draft that also carries {@link MekaRoleDerivedEntryKeys}. The field travels on the object
 * `read-manifest` returns (and therefore on the draft `saveRole` re-reads afterwards), so it is part
 * of the draft's *shape*, not of the persisted manifest.
 */
type MekaRoleDraft = MekaRoleManifestFile & { derivedEntryKeys?: MekaRoleDerivedEntryKeys };

/** The keys of one list, as a lookup. A draft without the field (new role, degraded read) has none. */
function derivedKeySet(keys: readonly string[] | undefined): ReadonlySet<string> {
  return new Set(keys ?? []);
}

const inputClass =
  'h-10 w-full rounded-full border border-[var(--settings-input-border)] bg-[var(--settings-input-bg)] px-4 text-13 text-[var(--settings-input-text)] outline-none transition-colors placeholder:text-[var(--settings-input-placeholder)] focus:border-[var(--settings-input-border-focus)] disabled:cursor-default disabled:opacity-55';
const textAreaClass =
  'min-h-24 w-full resize-y rounded-lg border border-[var(--settings-input-border)] bg-[var(--settings-input-bg)] px-4 py-3 text-13 leading-[1.538] text-[var(--settings-input-text)] outline-none transition-colors placeholder:text-[var(--settings-input-placeholder)] focus:border-[var(--settings-input-border-focus)] disabled:cursor-default disabled:opacity-55';
const buttonClass =
  'inline-flex h-9 select-none items-center justify-center gap-2 rounded-full border border-[var(--button-secondary-border)] bg-[var(--button-secondary-bg)] px-4 text-13 font-medium text-[var(--button-secondary-fg)] transition-colors hover:bg-[var(--button-secondary-hover-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40';
const detailSectionClass = 'mt-9 first:mt-0';
const detailSurfaceClass =
  'rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-5';
const fieldLabelClass = 'flex flex-col gap-2 text-13 text-[var(--text-secondary)]';
const compactButtonClass =
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-[var(--button-secondary-border)] bg-[var(--button-secondary-bg)] px-3 text-12 text-[var(--button-secondary-fg)] transition-colors hover:bg-[var(--button-secondary-hover-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40';
const METADATA_TYPE_ORDER: readonly MekaProjectMetadataItemType[] = [
  'skill',
  'rule',
  'mcp',
  'agents-md',
];

function DetailSectionHeader({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 text-[var(--text-tertiary)]">{icon}</span>
        <div className="min-w-0">
          <h2 className="text-16 font-medium leading-[1.5] text-[var(--text-primary)]">{title}</h2>
          {description ? (
            <p className="mt-1 text-13 leading-[1.538] text-[var(--text-secondary)]">{description}</p>
          ) : null}
        </div>
      </div>
      {action}
    </div>
  );
}

/**
 * Subtitle for a project card. An unreadable project has no trustworthy description, and its
 * registered name may be an unusable identifier — the registered path is then the only thing
 * that tells the user which directory went missing.
 */
function projectCardSubtitle(project: MekaProject): string | null {
  if (project.configUnavailable) return project.path ?? project.name;
  return project.description || project.path || null;
}

function projectDraft(project: MekaProject, file?: MekaProjectFile | null): DraftProject {
  const basic = file?.basic;
  return {
    displayName: basic?.displayName ?? project.displayName,
    description: basic?.description ?? project.description ?? '',
    path: basic?.path ?? project.path ?? '',
    additionalPaths: basic?.additionalPaths ?? project.additionalPaths ?? [],
    formalWorkflowEnabled:
      basic?.formalWorkflowEnabled === true || project.formalWorkflowEnabled === true,
    workflowType: basic?.workflowType ?? project.workflowType ?? 'none',
    jiraProjectKey: basic?.jiraProjectKey ?? project.jiraProjectKey ?? '',
    gitlabProjectUrl: basic?.gitlabProjectUrl ?? project.gitlabProjectUrl ?? '',
    disciplines: basic?.disciplines ?? [MEKA_GENERAL_DISCIPLINE],
    domains: basic?.domains ?? [],
    rules: cloneValue(file?.roleDefaults?.rules ?? []),
    mcp: cloneValue(file?.roleDefaults?.mcp ?? []),
  };
}

function emptyRoleDraft(projectId: string): MekaRoleManifestFile {
  return {
    schemaVersion: 1,
    projectId,
    id: '',
    name: '',
    displayName: '',
    description: '',
    prompt: '',
    policyProviderRefs: [],
    rules: [],
    skills: [],
    promptFragments: [],
    mcp: [],
    projectMetadataSelection: [],
  };
}

function roleFileForCreate(
  role: MekaRoleManifestFile,
): Omit<MekaRoleManifestFile, 'id' | 'name' | 'projectId'> {
  const roleFile: Partial<MekaRoleManifestFile> = { ...role };
  delete roleFile.id;
  delete roleFile.name;
  delete roleFile.projectId;
  return roleFile as Omit<MekaRoleManifestFile, 'id' | 'name' | 'projectId'>;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

/**
 * Key-order-insensitive comparison key for drafts. Drafts are rebuilt from several sources
 * (project file, project row, metadata list) whose key order is not guaranteed, so a plain
 * `JSON.stringify` could report a change that the user never made and would wrongly show
 * Save/Cancel.
 */
function stableKey(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });
}

function metadataConfig(item: MekaProjectMetadata): MekaProjectMetadataConfigItem {
  return {
    ...(item.rootPath ? { rootPath: item.rootPath } : {}),
    sourcePath: item.sourcePath,
    itemType: item.itemType,
    subProjectPath: item.subProjectPath,
    name: item.name,
    contentFingerprint: item.contentFingerprint,
    disciplines: item.disciplines,
    domains: item.domains,
    enabled: item.enabled,
    ...(item.displayName ? { displayName: item.displayName } : {}),
    ...(item.description ? { description: item.description } : {}),
    ...(item.notes ? { notes: item.notes } : {}),
  };
}

function projectFileFromDraft(
  file: MekaProjectFile,
  project: DraftProject,
  metadata: readonly MekaProjectMetadata[],
): MekaProjectFile {
  return {
    ...file,
    basic: {
      ...file.basic,
      displayName: project.displayName.trim(),
      description: project.description.trim() || undefined,
      path: project.path.trim(),
      additionalPaths: [
        ...new Set(project.additionalPaths.map((item) => item.trim()).filter(Boolean)),
      ],
      formalWorkflowEnabled: project.formalWorkflowEnabled,
      workflowType: project.formalWorkflowEnabled ? project.workflowType : 'none',
      jiraProjectKey: project.jiraProjectKey.trim() || undefined,
      gitlabProjectUrl: project.gitlabProjectUrl.trim() || undefined,
      disciplines: [...project.disciplines],
      domains: [...project.domains],
    },
    metadata: metadata.map(metadataConfig),
    ...(file.roleDefaults || project.rules.length > 0 || project.mcp.length > 0
      ? {
          roleDefaults: {
            ...file.roleDefaults,
            rules: cloneValue(project.rules),
            mcp: cloneValue(project.mcp),
          },
        }
      : {}),
  };
}

function safeConfigId(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
}

function parseProjectMcpJson(value: string): MekaRoleMcpInlineConfig[] {
  const parsed: unknown = JSON.parse(value);
  const candidates: Array<{ id?: unknown; config: unknown }> = [];
  if (Array.isArray(parsed)) {
    for (const config of parsed) candidates.push({ config });
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    'mcpServers' in parsed &&
    parsed.mcpServers &&
    typeof parsed.mcpServers === 'object' &&
    !Array.isArray(parsed.mcpServers)
  ) {
    for (const [id, config] of Object.entries(parsed.mcpServers)) candidates.push({ id, config });
  } else {
    candidates.push({ config: parsed });
  }

  const entries = candidates.map(({ id: fallbackId, config }) => {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('MCP JSON entries must be objects');
    }
    const raw = config as Record<string, unknown>;
    const id = safeConfigId(String(raw.id ?? fallbackId ?? ''));
    if (!id) throw new Error('MCP JSON entry requires an id');
    const command = typeof raw.command === 'string' ? raw.command.trim() : '';
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    const rawTransport = typeof raw.transport === 'string' ? raw.transport : raw.type;
    const transport: MekaRoleMcpInlineConfig['transport'] =
      rawTransport === 'http' || rawTransport === 'streamable-http'
        ? 'http'
        : rawTransport === 'sse'
          ? 'sse'
          : command
            ? 'stdio'
            : 'sse';
    if (transport === 'stdio' && !command) throw new Error(`MCP ${id} requires command`);
    if (transport !== 'stdio' && !url) throw new Error(`MCP ${id} requires url`);
    const args = Array.isArray(raw.args)
      ? raw.args.map((arg) => {
          if (typeof arg !== 'string') throw new Error(`MCP ${id} args must be strings`);
          return arg;
        })
      : undefined;
    let env: Record<string, string> | undefined;
    if (raw.env !== undefined) {
      if (!raw.env || typeof raw.env !== 'object' || Array.isArray(raw.env)) {
        throw new Error(`MCP ${id} env must be an object`);
      }
      env = {};
      for (const [key, rawValue] of Object.entries(raw.env)) {
        if (typeof rawValue !== 'string') throw new Error(`MCP ${id} env values must be strings`);
        env[key] = rawValue;
      }
    }
    return {
      id,
      transport,
      enabled: raw.enabled !== false,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(url ? { url } : {}),
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
    } satisfies MekaRoleMcpInlineConfig;
  });
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error(`MCP ${entry.id} is duplicated`);
    ids.add(entry.id);
  }
  return entries;
}

function isRoleSkillSelection(
  item: MekaRoleSkillSelection | MekaRoleSkillEntry,
): item is MekaRoleSkillSelection {
  return 'skillId' in item;
}

function isInlineMcp(item: MekaRoleMcpEntry): item is MekaRoleMcpInlineConfig {
  return 'transport' in item;
}

function VocabEditor({
  values,
  disabled,
  locked = [],
  placeholder,
  onChange,
}: {
  values: string[];
  disabled?: boolean;
  locked?: readonly string[];
  placeholder: string;
  onChange: (values: string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const lockedValues = useMemo(() => new Set(locked), [locked]);
  const add = () => {
    const value = draft.trim();
    if (!value || values.includes(value)) return;
    onChange([...values, value]);
    setDraft('');
  };

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {values.map((value) => (
          <span
            key={value}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-chip)] px-3 text-12 text-[var(--text-secondary)]"
          >
            {value}
            {!disabled && !lockedValues.has(value) ? (
              <button
                type="button"
                className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                onClick={() => onChange(values.filter((item) => item !== value))}
                aria-label={value}
              >
                ×
              </button>
            ) : null}
          </span>
        ))}
      </div>
      {!disabled ? (
        <div className="mt-3 flex gap-2">
          <input
            className={inputClass}
            value={draft}
            placeholder={placeholder}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                add();
              }
            }}
          />
          <button
            type="button"
            className={compactButtonClass}
            onClick={add}
            disabled={!draft.trim()}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

interface SelectableItem {
  key: string;
  label: string;
  description?: string;
  disciplines: string[];
  domains: string[];
  selected: boolean;
  disabled?: boolean;
  metadataSelection?: MekaProjectMetadataSelection;
  onToggle: (enabled: boolean) => void;
}

/** Group resource chips by discipline and expose discipline/domain bulk toggles. */
function SelectableChipList({
  items,
  disabled,
  emptyLabel,
  onBulkToggle,
}: {
  items: SelectableItem[];
  disabled?: boolean;
  emptyLabel?: string;
  onBulkToggle?: (items: SelectableItem[], enabled: boolean) => void;
}): ReactNode {
  const { t } = useTranslation();
  if (items.length === 0)
    return emptyLabel ? <p className="text-13 text-[var(--text-tertiary)]">{emptyLabel}</p> : null;

  const disciplineSet = new Set<string>();
  const domainSet = new Set<string>();
  for (const item of items) {
    for (const discipline of item.disciplines.length > 0
      ? item.disciplines
      : [MEKA_GENERAL_DISCIPLINE])
      disciplineSet.add(discipline);
    for (const domain of item.domains) domainSet.add(domain);
  }
  const groupForDiscipline = (value: string) =>
    items.filter((item) =>
      (item.disciplines.length > 0 ? item.disciplines : [MEKA_GENERAL_DISCIPLINE]).includes(value),
    );
  const groupForDomain = (value: string) => items.filter((item) => item.domains.includes(value));
  const toggleGroup = (group: SelectableItem[]) => {
    const active = group.filter((item) => !item.disabled);
    const turnOn = !active.length || !active.every((item) => item.selected);
    if (onBulkToggle) {
      onBulkToggle(active, turnOn);
      return;
    }
    for (const item of active) if (item.selected !== turnOn) item.onToggle(turnOn);
  };
  const bulkChip = (value: string, group: SelectableItem[], kind: 'discipline' | 'domain') => {
    const active = group.filter((item) => !item.disabled);
    const on = active.length > 0 && active.every((item) => item.selected);
    const mixed = !on && active.some((item) => item.selected);
    return (
      <button
        key={`${kind}:${value}`}
        type="button"
        disabled={disabled}
        aria-pressed={on}
        onClick={() => toggleGroup(group)}
        className={cn(
          'inline-flex items-center gap-1 rounded-full px-2 py-1 text-12 transition-colors disabled:opacity-50',
          on
            ? 'bg-[var(--accent-cta-bg)] text-[var(--accent-pure-cta-fg)]'
            : mixed
              ? 'bg-[var(--surface-chip)] text-[var(--text-primary)] ring-1 ring-[var(--accent-cta-bg)]'
              : 'bg-[var(--surface-chip)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
        )}
      >
        {value}
        {mixed ? (
          <span className="text-10" aria-hidden="true">
            ●
          </span>
        ) : null}
      </button>
    );
  };
  const groups = new Map<string, SelectableItem[]>();
  for (const item of items) {
    const key = item.disciplines[0] ?? MEKA_GENERAL_DISCIPLINE;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const groupOrder = [MEKA_GENERAL_DISCIPLINE, '策划', '程序', '美术', 'QA'];
  const groupKeys = [...groups.keys()].sort((a, b) => {
    const ai = groupOrder.indexOf(a);
    const bi = groupOrder.indexOf(b);
    if (ai < 0 && bi < 0) return a.localeCompare(b);
    if (ai < 0) return 1;
    if (bi < 0) return -1;
    return ai - bi;
  });
  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-[var(--border-default)] pt-4">
      {disciplineSet.size > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-11 text-[var(--text-secondary)]">{t('meka.disciplines')}</span>
          {[...disciplineSet].map((value) =>
            bulkChip(value, groupForDiscipline(value), 'discipline'),
          )}
        </div>
      ) : null}
      {domainSet.size > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-11 text-[var(--text-secondary)]">{t('meka.domains')}</span>
          {[...domainSet].map((value) => bulkChip(value, groupForDomain(value), 'domain'))}
        </div>
      ) : null}
      {groupKeys.map((key) => (
        <div key={key} className="flex flex-col gap-1.5">
          <span className="text-12 font-medium text-[var(--text-primary)]">{key}</span>
          <div className="flex flex-wrap gap-1.5">
            {(groups.get(key) ?? []).map((item) => (
              <button
                key={item.key}
                type="button"
                disabled={disabled || item.disabled}
                aria-pressed={item.selected}
                onClick={() => item.onToggle(!item.selected)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-1 text-12 transition-colors disabled:opacity-40',
                  item.selected
                    ? 'bg-[var(--accent-cta-bg)] text-[var(--accent-pure-cta-fg)]'
                    : 'bg-[var(--surface-chip)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                <span>{item.label}</span>
                {item.description ? (
                  <Tip text={item.description} side="top">
                    <Info size={11} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                  </Tip>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function metadataToSelectable(
  items: readonly MekaProjectMetadata[],
  itemTypes: readonly MekaProjectMetadataItemType[],
  selections: readonly MekaProjectMetadataSelection[],
  onChange: (next: MekaProjectMetadataSelection[]) => void,
): SelectableItem[] {
  const selected = new Map(
    selections.map((item) => [
      metadataKey(item.rootPath, item.sourcePath, item.itemType),
      item.enabled,
    ]),
  );
  return items
    .filter((item) => itemTypes.includes(item.itemType))
    .map((item) => {
      const key = metadataKey(item.rootPath, item.sourcePath, item.itemType);
      const metadataSelection: MekaProjectMetadataSelection = {
        ...(item.rootPath ? { rootPath: item.rootPath } : {}),
        sourcePath: item.sourcePath,
        itemType: item.itemType,
        enabled: true,
      };
      return {
        key,
        label: item.displayName ?? item.name,
        description: item.description,
        disciplines: item.disciplines ?? [],
        domains: item.domains ?? [],
        selected: selected.get(key) === true,
        disabled: !item.enabled,
        metadataSelection,
        onToggle: (enabled) =>
          onChange([
            ...selections.filter(
              (entry) => metadataKey(entry.rootPath, entry.sourcePath, entry.itemType) !== key,
            ),
            { ...metadataSelection, enabled },
          ]),
      };
    });
}

function metadataKey(
  rootPath: string | undefined,
  sourcePath: string,
  itemType: MekaProjectMetadataItemType,
): string {
  return `${rootPath ?? ''}\0${itemType}\0${sourcePath}`;
}

/**
 * Reports one resolved source of a role manifest. This is deliberately a `<span>` and not a
 * checkbox: the fact comes from the manifest rather than from a control, and the panel offers no
 * way to change it, so there is no hit region for §5's pointer-target rules to apply to.
 */
function InheritedRoleSourceBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-chip)] px-2 py-1 text-12 text-[var(--text-primary)]">
      <Check size={12} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
      {label}
    </span>
  );
}

/**
 * Reports where the expanded entries of the list below come from.
 *
 * A role carrying `useProjectDefaults` absorbs the project's `roleDefaults`, a role carrying
 * `includeAllProjectMetadata` absorbs every enabled project metadata item, and a role carrying
 * `includeAllBundledSkills` absorbs every skill the bundled catalog scans; Main expands all three
 * before the panel reads the manifest, so the list below already shows the effective entries. Those
 * groups are owned outside the role: the project-owned ones follow the project as it changes and the
 * catalog-owned ones follow the package, and an expanded entry can sit next to an entry the role
 * itself declares, which is why the note points at the badges above rather than at the whole list.
 * The note states that ownership instead of explaining an empty list.
 *
 * `roleReadOnly` decides whether the note may also claim the role is read-only. These flags are
 * kept by copied and project-owned roles as well, and those roles stay fully editable, so tying the
 * read-only clause to the flags would tell the user that an editable panel cannot be saved.
 */
function InheritedRoleSourcesNotice({
  roleReadOnly,
  useProjectDefaults,
  includeAllProjectMetadata,
  includeAllBundledSkills,
  testId,
}: {
  roleReadOnly: boolean;
  useProjectDefaults?: boolean;
  includeAllProjectMetadata?: boolean;
  includeAllBundledSkills?: boolean;
  testId: string;
}) {
  const { t } = useTranslation();
  if (
    useProjectDefaults !== true &&
    includeAllProjectMetadata !== true &&
    includeAllBundledSkills !== true
  ) {
    return null;
  }
  return (
    <div
      data-testid={testId}
      className="mb-3 flex flex-col gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {useProjectDefaults === true ? (
          <InheritedRoleSourceBadge label={t('meka.roleInheritsProjectDefaults')} />
        ) : null}
        {includeAllProjectMetadata === true ? (
          <InheritedRoleSourceBadge label={t('meka.roleIncludesAllProjectMetadata')} />
        ) : null}
        {includeAllBundledSkills === true ? (
          <InheritedRoleSourceBadge label={t('meka.roleIncludesAllBundledSkills')} />
        ) : null}
      </div>
      <p className="text-12 leading-[1.67] text-[var(--text-secondary)]">
        {t(
          roleReadOnly
            ? 'meka.roleInheritedSourcesNote'
            : 'meka.roleInheritedSourcesNoteEditable',
        )}
      </p>
    </div>
  );
}

function MetadataSelectionList({
  metadata,
  itemTypes,
  selections,
  disabled,
  onChange,
}: {
  metadata: readonly MekaProjectMetadata[];
  itemTypes: readonly MekaProjectMetadataItemType[];
  selections: readonly MekaProjectMetadataSelection[];
  disabled?: boolean;
  onChange: (selections: MekaProjectMetadataSelection[]) => void;
}) {
  const items = metadataToSelectable(metadata, itemTypes, selections, onChange);
  return (
    <SelectableChipList
      items={items}
      disabled={disabled}
      emptyLabel={undefined}
      onBulkToggle={(group, enabled) => {
        const keys = new Set(group.map((item) => item.key));
        const next = selections.filter(
          (entry) => !keys.has(metadataKey(entry.rootPath, entry.sourcePath, entry.itemType)),
        );
        if (enabled) {
          next.push(
            ...group.flatMap((item) =>
              item.metadataSelection ? [{ ...item.metadataSelection, enabled: true }] : [],
            ),
          );
        }
        onChange(next);
      }}
    />
  );
}

function RoleSkillsEditor({
  skills,
  catalog,
  projectItems,
  projectSelections,
  derivedSkillKeys,
  onProjectMetadataChange,
  disabled,
  onChange,
}: {
  skills: Array<MekaRoleSkillSelection | MekaRoleSkillEntry>;
  catalog: readonly MekaSkillCatalogEntry[];
  projectItems: readonly MekaProjectMetadata[];
  projectSelections: readonly MekaProjectMetadataSelection[];
  /** Keys Main derived from this role's switches; those rows are excluded by checkbox, not removed. */
  derivedSkillKeys: ReadonlySet<string>;
  onProjectMetadataChange: (next: MekaProjectMetadataSelection[]) => void;
  disabled?: boolean;
  onChange: (skills: Array<MekaRoleSkillSelection | MekaRoleSkillEntry>) => void;
}) {
  const { t } = useTranslation();
  const selections = skills.filter(isRoleSkillSelection);
  const legacyEntries = skills.filter(
    (item): item is MekaRoleSkillEntry => !isRoleSkillSelection(item),
  );
  const knownIds = new Set(catalog.map((item) => item.skillId));
  const unknownSelections = selections.filter((item) => !knownIds.has(item.skillId));
  const selectedById = new Map(selections.map((item) => [item.skillId, item]));
  const setSelected = (skillId: string, enabled: boolean) =>
    onChange(
      skills.some((entry) => isRoleSkillSelection(entry) && entry.skillId === skillId)
        ? skills.map((entry) =>
            isRoleSkillSelection(entry) && entry.skillId === skillId
              ? { ...entry, enabled }
              : entry,
          )
        : [...skills, { skillId, enabled }],
    );
  const items: SelectableItem[] = [
    ...catalog.map((item) => ({
      key: `catalog:${item.skillId}`,
      label: item.displayName ?? item.skillId,
      description: item.description || item.purpose,
      disciplines: [item.category],
      domains: item.subCategory ? [item.subCategory] : [],
      selected: selectedById.get(item.skillId)?.enabled === true,
      onToggle: (enabled: boolean) => setSelected(item.skillId, enabled),
    })),
    ...metadataToSelectable(projectItems, ['skill'], projectSelections, onProjectMetadataChange),
  ];
  const bulkToggle = (group: SelectableItem[], enabled: boolean) => {
    const catalogItems = group.filter((item) => item.key.startsWith('catalog:'));
    const metadataItems = group.filter((item) => !item.key.startsWith('catalog:'));
    const ids = new Set(catalogItems.map((item) => item.key.slice('catalog:'.length)));
    const known = new Set(skills.filter(isRoleSkillSelection).map((entry) => entry.skillId));
    const missing = catalogItems.filter((item) => !known.has(item.key.slice('catalog:'.length)));
    if (catalogItems.length > 0) {
      const next = skills.map((entry) =>
        isRoleSkillSelection(entry) && ids.has(entry.skillId) ? { ...entry, enabled } : entry,
      );
      onChange(
        enabled
          ? [
              ...next,
              ...missing.map((item) => ({
                skillId: item.key.slice('catalog:'.length),
                enabled: true,
              })),
            ]
          : next,
      );
    }
    if (metadataItems.length > 0) {
      const keys = new Set(metadataItems.map((item) => item.key));
      const next = projectSelections.filter(
        (entry) => !keys.has(metadataKey(entry.rootPath, entry.sourcePath, entry.itemType)),
      );
      if (enabled) {
        next.push(
          ...metadataItems.flatMap((item) =>
            item.metadataSelection ? [{ ...item.metadataSelection, enabled: true }] : [],
          ),
        );
      }
      onProjectMetadataChange(next);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <SelectableChipList
        items={items}
        disabled={disabled}
        emptyLabel={t('meka.skillsEmpty')}
        onBulkToggle={bulkToggle}
      />
      {unknownSelections.length > 0 || legacyEntries.length > 0 ? (
        <div>
          <div className="mb-2 text-12 font-medium text-[var(--text-secondary)]">
            {t('meka.legacySkillReferences')}
          </div>
          <div className="flex flex-col gap-2">
            {unknownSelections.map((item) => (
              <div
                key={item.skillId}
                className="flex min-w-0 items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-2.5"
              >
                <input
                  type="checkbox"
                  checked={item.enabled}
                  disabled={disabled}
                  onChange={(event) => setSelected(item.skillId, event.target.checked)}
                />
                <span className="min-w-0 flex-1 truncate text-12 text-[var(--text-secondary)]">
                  {item.skillId}
                </span>
                {!disabled && !derivedSkillKeys.has(item.skillId) ? (
                  <button
                    type="button"
                    className="text-[var(--text-tertiary)] hover:text-[var(--error-fg-strong)]"
                    onClick={() =>
                      onChange(
                        skills.filter(
                          (current) =>
                            !isRoleSkillSelection(current) || current.skillId !== item.skillId,
                        ),
                      )
                    }
                    aria-label={t('meka.remove')}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ))}
            {legacyEntries.map((item, index) => (
              <div
                key={`${item.id}:${item.path}:${index}`}
                className="flex min-w-0 items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-2.5"
              >
                <span className="min-w-0 flex-1 truncate text-12 text-[var(--text-secondary)]">
                  {item.path}
                </span>
                {!disabled && !derivedSkillKeys.has(item.id) ? (
                  <button
                    type="button"
                    className="text-[var(--text-tertiary)] hover:text-[var(--error-fg-strong)]"
                    onClick={() =>
                      onChange(
                        skills.filter(
                          (current) =>
                            isRoleSkillSelection(current) ||
                            current.id !== item.id ||
                            current.path !== item.path,
                        ),
                      )
                    }
                    aria-label={t('meka.remove')}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {catalog.length === 0 && skills.length === 0 ? (
        <p className="text-13 text-[var(--text-tertiary)]">{t('meka.skillsEmpty')}</p>
      ) : null}
    </div>
  );
}

function RoleMcpEditor({
  entries,
  derivedEntryIds,
  disabled,
  onChange,
}: {
  entries: MekaRoleMcpEntry[];
  /** Keys Main derived from this role's switches; those rows are excluded by checkbox, not removed. */
  derivedEntryIds: ReadonlySet<string>;
  disabled?: boolean;
  onChange: (entries: MekaRoleMcpEntry[]) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const add = () => {
    const providerId = safeConfigId(draft);
    if (!providerId || entries.some((item) => item.id === providerId)) return;
    onChange([...entries, { id: providerId, providerId, enabled: true }]);
    setDraft('');
  };

  return (
    <div>
      <div className="flex flex-col gap-3">
        {entries.map((entry, index) => (
          <div
            key={`${entry.id}:${index}`}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3"
          >
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={entry.enabled !== false}
                disabled={disabled}
                onChange={(event) =>
                  onChange(
                    entries.map((current, currentIndex) =>
                      currentIndex === index
                        ? { ...current, enabled: event.target.checked }
                        : current,
                    ),
                  )
                }
              />
              <span className="min-w-0 flex-1 truncate text-12 font-medium text-[var(--text-primary)]">
                {entry.id}
              </span>
              <span className="text-10 text-[var(--text-tertiary)]">
                {isInlineMcp(entry) ? entry.transport : t('meka.providerReference')}
              </span>
              {!disabled && !derivedEntryIds.has(entry.id) ? (
                <button
                  type="button"
                  className="text-[var(--text-tertiary)] hover:text-[var(--error-fg-strong)]"
                  onClick={() =>
                    onChange(entries.filter((_, currentIndex) => currentIndex !== index))
                  }
                  aria-label={t('meka.remove')}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {isInlineMcp(entry) ? (
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className={fieldLabelClass}>
                  <span>{entry.transport === 'stdio' ? t('meka.command') : t('meka.url')}</span>
                  <input
                    className={inputClass}
                    disabled={disabled}
                    value={entry.transport === 'stdio' ? (entry.command ?? '') : (entry.url ?? '')}
                    onChange={(event) =>
                      onChange(
                        entries.map((current, currentIndex) => {
                          if (currentIndex !== index || !isInlineMcp(current)) return current;
                          return current.transport === 'stdio'
                            ? { ...current, command: event.target.value }
                            : { ...current, url: event.target.value };
                        }),
                      )
                    }
                  />
                </label>
                {entry.transport === 'stdio' ? (
                  <label className={fieldLabelClass}>
                    <span>{t('meka.arguments')}</span>
                    <input
                      className={inputClass}
                      disabled={disabled}
                      value={(entry.args ?? []).join(' ')}
                      onChange={(event) =>
                        onChange(
                          entries.map((current, currentIndex) =>
                            currentIndex === index && isInlineMcp(current)
                              ? {
                                  ...current,
                                  args: event.target.value
                                    .split(/\s+/)
                                    .map((value) => value.trim())
                                    .filter(Boolean),
                                }
                              : current,
                          ),
                        )
                      }
                    />
                  </label>
                ) : null}
              </div>
            ) : (
              <label className={cn(fieldLabelClass, 'mt-3')}>
                <span>{t('meka.providerId')}</span>
                <input
                  className={inputClass}
                  disabled={disabled}
                  value={entry.providerId}
                  onChange={(event) =>
                    onChange(
                      entries.map((current, currentIndex) =>
                        currentIndex === index && !isInlineMcp(current)
                          ? { ...current, providerId: event.target.value }
                          : current,
                      ),
                    )
                  }
                />
              </label>
            )}
          </div>
        ))}
      </div>
      {!disabled ? (
        <div className="mt-3 flex gap-2">
          <input
            className={inputClass}
            value={draft}
            placeholder={t('meka.providerIdPlaceholder')}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                add();
              }
            }}
          />
          <button
            type="button"
            className={compactButtonClass}
            onClick={add}
            disabled={!safeConfigId(draft)}
          >
            <Plus size={13} aria-hidden="true" />
            {t('meka.add')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ProjectMcpEditor({
  entries,
  disabled,
  onChange,
}: {
  entries: MekaRoleMcpEntry[];
  disabled?: boolean;
  onChange: (entries: MekaRoleMcpEntry[]) => void;
}) {
  const { t } = useTranslation();
  const [id, setId] = useState('');
  const [transport, setTransport] = useState<MekaRoleMcpInlineConfig['transport']>('stdio');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');
  const [env, setEnv] = useState('');
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  const parseEnv = (): Record<string, string> | undefined => {
    if (!env.trim()) return undefined;
    try {
      const parsed: unknown = JSON.parse(env);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        !Object.values(parsed).every((value) => typeof value === 'string')
      ) {
        return undefined;
      }
      return parsed as Record<string, string>;
    } catch {
      return undefined;
    }
  };

  const canAdd =
    !!safeConfigId(id) &&
    !entries.some((entry) => entry.id === safeConfigId(id)) &&
    (transport === 'stdio' ? !!command.trim() : !!url.trim()) &&
    (!env.trim() || parseEnv() !== undefined);

  const add = () => {
    if (!canAdd) return;
    const entry: MekaRoleMcpInlineConfig = {
      id: safeConfigId(id),
      transport,
      enabled: true,
      ...(transport === 'stdio'
        ? {
            command: command.trim(),
            ...(args.trim()
              ? {
                  args: args
                    .split(/\s+/)
                    .map((value) => value.trim())
                    .filter(Boolean),
                }
              : {}),
          }
        : { url: url.trim() }),
      ...(parseEnv() ? { env: parseEnv() } : {}),
    };
    onChange([...entries, entry]);
    setId('');
    setCommand('');
    setArgs('');
    setUrl('');
    setEnv('');
  };

  const addJson = () => {
    try {
      const parsed = parseProjectMcpJson(jsonDraft);
      const existingIds = new Set(entries.map((entry) => entry.id));
      const duplicate = parsed.find((entry) => existingIds.has(entry.id));
      if (duplicate) throw new Error(`MCP ${duplicate.id} already exists`);
      onChange([...entries, ...parsed]);
      setJsonDraft('');
      setJsonError(null);
    } catch (error) {
      setJsonError(error instanceof Error ? error.message : t('meka.mcpJsonInvalid'));
    }
  };

  return (
    <div>
      <div className="flex flex-col gap-3">
        {entries.map((entry, index) => (
          <div
            key={`${entry.id}:${index}`}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3"
          >
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={entry.enabled !== false}
                disabled={disabled}
                onChange={(event) =>
                  onChange(
                    entries.map((current, currentIndex) =>
                      currentIndex === index
                        ? { ...current, enabled: event.target.checked }
                        : current,
                    ),
                  )
                }
              />
              <span className="min-w-0 flex-1 truncate text-12 font-medium text-[var(--text-primary)]">
                {entry.id}
              </span>
              <span className="text-10 text-[var(--text-tertiary)]">
                {isInlineMcp(entry) ? entry.transport : t('meka.providerReference')}
              </span>
              {!disabled ? (
                <button
                  type="button"
                  className="text-[var(--text-tertiary)] hover:text-[var(--error-fg-strong)]"
                  onClick={() =>
                    onChange(entries.filter((_, currentIndex) => currentIndex !== index))
                  }
                  aria-label={t('meka.remove')}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {isInlineMcp(entry) ? (
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className={fieldLabelClass}>
                  <span>{entry.transport === 'stdio' ? t('meka.command') : t('meka.url')}</span>
                  <input
                    className={inputClass}
                    disabled={disabled}
                    value={entry.transport === 'stdio' ? (entry.command ?? '') : (entry.url ?? '')}
                    onChange={(event) =>
                      onChange(
                        entries.map((current, currentIndex) => {
                          if (currentIndex !== index || !isInlineMcp(current)) return current;
                          return current.transport === 'stdio'
                            ? { ...current, command: event.target.value }
                            : { ...current, url: event.target.value };
                        }),
                      )
                    }
                  />
                </label>
                {entry.transport === 'stdio' ? (
                  <label className={fieldLabelClass}>
                    <span>{t('meka.arguments')}</span>
                    <input
                      className={inputClass}
                      disabled={disabled}
                      value={(entry.args ?? []).join(' ')}
                      onChange={(event) =>
                        onChange(
                          entries.map((current, currentIndex) =>
                            currentIndex === index && isInlineMcp(current)
                              ? {
                                  ...current,
                                  args: event.target.value
                                    .split(/\s+/)
                                    .map((value) => value.trim())
                                    .filter(Boolean),
                                }
                              : current,
                          ),
                        )
                      }
                    />
                  </label>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {!disabled ? (
        <div className="mt-3 flex flex-col gap-4">
          <div className="border-b border-[var(--border-default)] pb-4">
            <label className={fieldLabelClass}>
              <span>{t('meka.mcpJson')}</span>
              <textarea
                className={cn(textAreaClass, 'min-h-28 font-mono text-12')}
                value={jsonDraft}
                placeholder={t('meka.mcpJsonPlaceholder')}
                onChange={(event) => {
                  setJsonDraft(event.target.value);
                  setJsonError(null);
                }}
              />
            </label>
            <div className="mt-2 flex items-center gap-3">
              <button
                type="button"
                className={compactButtonClass}
                onClick={addJson}
                disabled={!jsonDraft.trim()}
              >
                <Plus size={13} aria-hidden="true" />
                {t('meka.parseMcpJson')}
              </button>
              {jsonError ? (
                <span className="text-12 text-[var(--error-fg-strong)]">{jsonError}</span>
              ) : null}
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className={fieldLabelClass}>
            <span>{t('meka.mcpId')}</span>
            <input
              className={inputClass}
              value={id}
              placeholder={t('meka.mcpIdPlaceholder')}
              onChange={(event) => setId(event.target.value)}
            />
            </label>
            <label className={fieldLabelClass}>
            <span>{t('meka.mcpTransport')}</span>
            <select
              className={inputClass}
              value={transport}
              onChange={(event) =>
                setTransport(event.target.value as MekaRoleMcpInlineConfig['transport'])
              }
            >
              <option value="stdio">stdio</option>
              <option value="sse">sse</option>
              <option value="http">http</option>
            </select>
            </label>
            {transport === 'stdio' ? (
            <>
              <label className={fieldLabelClass}>
                <span>{t('meka.command')}</span>
                <input
                  className={inputClass}
                  value={command}
                  placeholder={t('meka.mcpCommandPlaceholder')}
                  onChange={(event) => setCommand(event.target.value)}
                />
              </label>
              <label className={fieldLabelClass}>
                <span>{t('meka.arguments')}</span>
                <input
                  className={inputClass}
                  value={args}
                  placeholder={t('meka.mcpArgumentsPlaceholder')}
                  onChange={(event) => setArgs(event.target.value)}
                />
              </label>
            </>
            ) : (
              <label className={fieldLabelClass}>
              <span>{t('meka.url')}</span>
              <input
                className={inputClass}
                value={url}
                placeholder={t('meka.mcpUrlPlaceholder')}
                onChange={(event) => setUrl(event.target.value)}
              />
              </label>
            )}
            <label className={cn(fieldLabelClass, 'md:col-span-2')}>
            <span>{t('meka.mcpEnvironment')}</span>
            <textarea
              className={cn(textAreaClass, 'min-h-16 font-mono text-12')}
              value={env}
              placeholder={t('meka.mcpEnvironmentPlaceholder')}
              onChange={(event) => setEnv(event.target.value)}
            />
            </label>
            <button
            type="button"
            className={cn(compactButtonClass, 'md:col-span-2 md:justify-self-start')}
            onClick={add}
            disabled={!canAdd}
          >
            <Plus size={13} aria-hidden="true" />
            {t('meka.add')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function MekaProjectRoleEditorRoute() {
  const { t } = useTranslation();
  const { backend } = useRemoteProjectBackend();
  const { confirm } = useConfirmDialog();
  const [searchParams] = useSearchParams();
  const requestedProjectId = searchParams.get('projectId');
  const requestedRoleId = searchParams.get('roleId');
  const [projects, setProjects] = useState<MekaProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [project, setProject] = useState<DraftProject | null>(null);
  // Last loaded/saved project draft. Save and Cancel only exist while the draft differs
  // from it, so "no edit in progress" is a real state and not just an equal-looking draft.
  const [projectBaseline, setProjectBaseline] = useState<DraftProject | null>(null);
  const [projectFile, setProjectFile] = useState<MekaProjectFile | null>(null);
  // The draft (and its last-effective twin) keep the display-only `derivedEntryKeys` Main attaches
  // to `read-manifest`: `saveRole` re-reads the manifest after writing, so the field is still there
  // once the draft is replaced — and both sides carry it, so it never shows up as a pending edit.
  const [role, setRole] = useState<MekaRoleDraft | null>(null);
  const [roleEffective, setRoleEffective] = useState<MekaRoleDraft | null>(null);
  const [metadata, setMetadata] = useState<MekaProjectMetadata[]>([]);
  const [metadataEffective, setMetadataEffective] = useState<MekaProjectMetadata[]>([]);
  const [skillCatalog, setSkillCatalog] = useState<MekaSkillCatalogEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const actionRunningRef = useRef(false);
  const [projectLoadFailed, setProjectLoadFailed] = useState(false);
  const [gitRemoteFetching, setGitRemoteFetching] = useState(false);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [creatingRole, setCreatingRole] = useState(false);

  const selectedProject = useMemo(
    () => projects.find((item) => item.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  /**
   * Install a freshly loaded/saved project configuration as both the draft and its
   * baseline. Every path that *produces* a new effective value goes through here — load,
   * save, and metadata rediscovery — so "unchanged" always means unchanged since the last
   * real write. Cancel is the exception by design: it restores the existing baseline
   * instead of producing a new one.
   */
  const applyLoadedProject = useCallback((target: MekaProject, file: MekaProjectFile | null) => {
    const draft = file ? cloneValue(projectDraft(target, file)) : null;
    setProject(draft);
    setProjectBaseline(draft ? cloneValue(draft) : null);
  }, []);

  const reload = useCallback(async (preferredId?: string | null) => {
    const next = await window.electronAPI.localDb.mekaProjects.list();
    setProjects(next);
    setSelectedProjectId((current) => {
      if (preferredId !== undefined) {
        return preferredId && next.some((item) => item.id === preferredId) ? preferredId : null;
      }
      return current && next.some((item) => item.id === current) ? current : null;
    });
    emitMekaProjectsRolesChanged();
    return next;
  }, []);

  useEffect(() => {
    void reload(requestedProjectId)
      .then((nextProjects) => {
        if (!requestedProjectId || !requestedRoleId) return;
        const requestedProject = nextProjects.find((item) => item.id === requestedProjectId);
        if (requestedProject?.roles.some((item) => item.id === requestedRoleId)) {
          setSelectedRoleId(requestedRoleId);
        }
      })
      .catch(() => toast.error(t('meka.failed')))
      .finally(() => setProjectsLoaded(true));
  }, [reload, requestedProjectId, requestedRoleId, t]);

  useEffect(() => {
    void window.electronAPI.localDb.mekaSkillCatalog
      .list()
      .then(setSkillCatalog)
      .catch(() => setSkillCatalog([]));
  }, []);

  useEffect(() => {
    if (!selectedProject) {
      setProject(null);
      setProjectBaseline(null);
      setProjectFile(null);
      setProjectLoadFailed(false);
      setRole(null);
      setRoleEffective(null);
      setSelectedRoleId(null);
      setMetadata([]);
      setMetadataEffective([]);
      return;
    }
    let cancelled = false;
    setProject(null);
    setProjectBaseline(null);
    setProjectFile(null);
    setProjectLoadFailed(false);
    setMetadata([]);
    setMetadataEffective([]);
    setSelectedRoleId((current) =>
      current && selectedProject.roles.some((item) => item.id === current) ? current : null,
    );
    void Promise.all([
      window.electronAPI.localDb.mekaProjectMetadata.loadProject(selectedProject.id),
      window.electronAPI.localDb.mekaProjectMetadata.list(selectedProject.id),
    ])
      .then(([nextFile, nextMetadata]) => {
        if (!cancelled) {
          setProjectFile(nextFile);
          applyLoadedProject(selectedProject, nextFile);
          setProjectLoadFailed(false);
          setMetadata(cloneValue(nextMetadata));
          setMetadataEffective(cloneValue(nextMetadata));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProject(null);
          setProjectBaseline(null);
          setProjectFile(null);
          setProjectLoadFailed(true);
          setMetadata([]);
          setMetadataEffective([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [applyLoadedProject, selectedProject]);

  useEffect(() => {
    if (creatingRole) return;
    if (!selectedRoleId) {
      setRole(null);
      setRoleEffective(null);
      return;
    }
    let cancelled = false;
    setRole(null);
    setRoleEffective(null);
    void window.electronAPI.localDb.mekaRoles
      .readManifest(selectedRoleId)
      .then((nextRole) => {
        if (!cancelled) {
          setRole(nextRole ? cloneValue(nextRole) : null);
          setRoleEffective(nextRole ? cloneValue(nextRole) : null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRole(null);
          setRoleEffective(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [creatingRole, selectedRoleId]);

  const run = useCallback(
    async (action: () => Promise<void>) => {
      if (actionRunningRef.current) return;
      actionRunningRef.current = true;
      setBusy(true);
      try {
        await action();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('meka.failed'));
      } finally {
        actionRunningRef.current = false;
        setBusy(false);
      }
    },
    [t],
  );

  const createProject = () => {
    setCreateDialogOpen(true);
  };

  const confirmCreateProject = async (input: MekaProjectCreateInput) => {
    await run(async () => {
      const created = await window.electronAPI.localDb.mekaProjects.create(input);
      await reload(created.id);
      setCreateDialogOpen(false);
      toast.success(t('meka.saved'));
    });
  };

  const cancelProjectDraft = () => {
    if (!projectBaseline) return;
    setProject(cloneValue(projectBaseline));
    setMetadata(cloneValue(metadataEffective));
  };

  const cancelRoleDraft = () => {
    if (creatingRole) {
      setCreatingRole(false);
      setSelectedRoleId(null);
      setRole(null);
      setRoleEffective(null);
      return;
    }
    setRole(roleEffective ? cloneValue(roleEffective) : null);
  };

  const parseJiraProjectKeyFromClipboard = async () => {
    if (!project) return;
    try {
      const parsed = parseJiraIssueFromLink(await navigator.clipboard.readText());
      if (!parsed) {
        toast.error(t('meka.jiraKeyParseFailed'));
        return;
      }
      setProject((current) =>
        current ? { ...current, jiraProjectKey: parsed.projectKey } : current,
      );
    } catch {
      toast.error(t('meka.jiraKeyParseFailed'));
    }
  };

  const fetchGitRemoteUrl = async () => {
    if (!selectedProject || !project) return;
    setGitRemoteFetching(true);
    try {
      const url = await window.electronAPI.localDb.mekaProjectMetadata.gitRemote(
        selectedProject.id,
      );
      if (!url) {
        toast.error(t('meka.gitRemoteNotFound'));
        return;
      }
      setProject((current) => (current ? { ...current, gitlabProjectUrl: url } : current));
    } catch {
      toast.error(t('meka.gitRemoteNotFound'));
    } finally {
      setGitRemoteFetching(false);
    }
  };

  const addAdditionalPath = async () => {
    if (!project || selectionReadOnly) return;
    const result = await window.electronAPI.dialog.showOpenDirectory(
      project.path.trim() ? { defaultPath: project.path.trim() } : undefined,
    );
    const selected = result.success ? result.path?.trim() : null;
    if (
      !selected ||
      project.additionalPaths.includes(selected) ||
      selected === project.path.trim()
    ) {
      return;
    }
    setProject((current) =>
      current ? { ...current, additionalPaths: [...current.additionalPaths, selected] } : current,
    );
  };

  const saveProject = () => {
    if (!project || !projectFile) return;
    void run(async () => {
      if (!selectedProject) return;
      const savedFile = await window.electronAPI.localDb.mekaProjectMetadata.saveProject({
        projectId: selectedProject.id,
        project: projectFileFromDraft(projectFile, project, metadata),
      });
      const savedMetadata = await window.electronAPI.localDb.mekaProjectMetadata.list(
        selectedProject.id,
      );
      setProjectFile(cloneValue(savedFile));
      setMetadata(cloneValue(savedMetadata));
      setMetadataEffective(cloneValue(savedMetadata));
      const nextProjects = await reload(selectedProject.id);
      // Install the saved file as the new baseline, using the freshly reloaded row: the
      // closure's `selectedProject` still carries the pre-save values, and `projectDraft`
      // falls back to those for any field the file omits (e.g. `formalWorkflowEnabled`),
      // which would briefly display the old value with no way to notice it.
      const freshProject =
        nextProjects.find((item) => item.id === selectedProject.id) ?? selectedProject;
      applyLoadedProject(freshProject, savedFile);
      toast.success(t('meka.saved'));
    });
  };

  const deleteProject = () => {
    if (
      !selectedProject ||
      selectedProject.isBuiltin ||
      !window.confirm(t('meka.confirmDeleteProject'))
    ) {
      return;
    }
    void run(async () => {
      await window.electronAPI.localDb.mekaProjects.delete(selectedProject.id);
      await reload(null);
    });
  };

  /**
   * Exit for a registration whose configuration can no longer be read. The detail page cannot
   * offer Save or Delete there (there is no project file to edit), so without this the project
   * becomes permanently stuck in the list. Only the app's registration is removed — the
   * project-owned files and the sessions created in it are untouched.
   */
  const removeUnavailableProject = async () => {
    if (!selectedProject || selectedProject.isBuiltin) return;
    const target = selectedProject;
    const confirmed = await confirm({
      title: t('meka.removeProjectRegistrationTitle', { name: target.displayName }),
      description: t('meka.removeProjectRegistrationDescription'),
      confirmText: t('meka.removeProjectRegistrationAction'),
      cancelText: t('logic.confirm.cancel'),
    });
    if (!confirmed) return;
    await run(async () => {
      await window.electronAPI.localDb.mekaProjects.delete(target.id);
      await reload(null);
      toast.success(t('meka.projectRegistrationRemoved'));
    });
  };

  const resetBuiltinProject = async () => {
    if (!selectedProject?.isBuiltin || selectedProject.configSource !== 'project') return;
    const confirmed = await confirm({
      title: t('meka.resetBuiltinProjectTitle'),
      description: t('meka.resetBuiltinProjectDescription'),
      confirmText: t('meka.resetBuiltinProjectAction'),
      cancelText: t('logic.confirm.cancel'),
    });
    if (!confirmed) return;
    await run(async () => {
      await window.electronAPI.localDb.mekaProjects.resetBuiltin(selectedProject.id);
      await reload(selectedProject.id);
      toast.success(t('meka.resetBuiltinProjectDone'));
    });
  };

  const createRole = () => {
    if (!selectedProject) return;
    setCreatingRole(true);
    setSelectedRoleId(null);
    setRole(emptyRoleDraft(selectedProject.id));
    setRoleEffective(null);
  };

  const saveRole = () => {
    if (!selectedProject || !role) return;
    if (creatingRole && !role.displayName.trim()) {
      toast.error(t('meka.roleNameRequired'));
      return;
    }
    void run(async () => {
      if (creatingRole) {
        const created = await window.electronAPI.localDb.mekaRoles.create({
          projectId: selectedProject.id,
          roleFile: roleFileForCreate(role),
        });
        await reload(selectedProject.id);
        setCreatingRole(false);
        setSelectedRoleId(created.id);
        toast.success(t('meka.saved'));
        return;
      }
      await window.electronAPI.localDb.mekaRoles.update({
        projectId: selectedProject.id,
        roleFile: role,
      });
      const savedRole = await window.electronAPI.localDb.mekaRoles.readManifest(role.id);
      if (!savedRole) throw new Error('role manifest unavailable after save');
      setRole(cloneValue(savedRole));
      setRoleEffective(cloneValue(savedRole));
      await reload(selectedProject.id);
      toast.success(t('meka.saved'));
    });
  };

  const copyRole = () => {
    if (!selectedProject || !role) return;
    void run(async () => {
      const created = await window.electronAPI.localDb.mekaRoles.create({
        projectId: selectedProject.id,
        roleFile: {
          ...roleFileForCreate(role),
          displayName: t('meka.roleCopyName', { name: role.displayName }),
        },
      });
      await reload(selectedProject.id);
      setSelectedRoleId(created.id);
    });
  };

  const deleteRole = () => {
    if (!selectedProject || !role) return;
    const selectedRole = selectedProject.roles.find((item) => item.id === selectedRoleId);
    if (selectedRole?.isBuiltin) return;
    if (selectedProject.roles.length <= 1) {
      toast.error(t('meka.atLeastOneRole'));
      return;
    }
    if (!window.confirm(t('meka.confirmDeleteRole'))) return;
    void run(async () => {
      await window.electronAPI.localDb.mekaRoles.delete(role.id);
      setSelectedRoleId(null);
      await reload(selectedProject.id);
    });
  };

  const discoverMetadata = () => {
    if (!selectedProject) return;
    void run(async () => {
      const nextMetadata = await window.electronAPI.localDb.mekaProjectMetadata.discover(
        selectedProject.id,
      );
      const nextFile = await window.electronAPI.localDb.mekaProjectMetadata.loadProject(
        selectedProject.id,
      );
      setMetadata(cloneValue(nextMetadata));
      setMetadataEffective(cloneValue(nextMetadata));
      setProjectFile(cloneValue(nextFile));
      applyLoadedProject(selectedProject, nextFile);
    });
  };

  if (!selectedProject) {
    return (
      <>
        <PluginManagementLayout
          activeTab="meka-projects"
          headerActions={
            <button type="button" className={buttonClass} onClick={createProject} disabled={busy}>
              <Plus size={15} aria-hidden="true" />
              {t('meka.newProject')}
            </button>
          }
        >
          <main className="min-h-0 flex-1 overflow-y-auto bg-[var(--surface)] text-[var(--text-primary)] [scrollbar-gutter:stable_both-edges]">
            <PluginManagementPage>
              <header className="plugin-motion-page-header pb-2">
                <div className="min-w-0">
                  <h1 className="text-28 font-medium leading-tight text-[var(--text-primary)]">
                    {t('meka.title')}
                  </h1>
                  <p className="mt-2 max-w-2xl text-14 leading-[1.714] text-[var(--text-secondary)]">
                    {t('meka.subtitle')}
                  </p>
                </div>
              </header>

              {!projectsLoaded ? (
                <div className="plugin-motion-page-section mt-6 flex min-h-72 items-center justify-center text-13 text-[var(--text-secondary)]">
                  {t('meka.loading')}
                </div>
              ) : projects.length > 0 ? (
                <section className="plugin-motion-page-section mt-6 min-w-0">
                  <div className="mb-5 flex items-baseline gap-2">
                    <h2 className="text-20 font-medium text-[var(--text-primary)]">
                      {t('sidebar.tabs.projects')}
                    </h2>
                    <span className="text-13 tabular-nums text-[var(--text-tertiary)]">
                      {projects.length}
                    </span>
                  </div>
                  <div className="plugin-motion-stagger grid grid-cols-1 gap-3 md:grid-cols-2">
                    {projects.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSelectedRoleId(null);
                          setSelectedProjectId(item.id);
                        }}
                        className={cn(
                          'group flex w-full items-start gap-3 rounded-[12px] border-[0.5px] border-[var(--border-default)] px-3 py-2.5 text-left',
                          'bg-[var(--surface-elevated)]',
                          'transition-[background-color,border-color,transform] duration-[var(--motion-fast)] ease-out',
                          'hover:-translate-y-0.5 hover:border-[var(--text-tertiary)]',
                          'active:translate-y-0 active:scale-[0.992]',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                        )}
                        aria-label={item.displayName}
                      >
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-[22%] border-[0.5px] border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-primary)]">
                          <BriefcaseBusiness size={17} strokeWidth={1.75} aria-hidden="true" />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-13 font-medium text-[var(--text-primary)]">
                              {item.displayName}
                            </span>
                            {item.isBuiltin ? (
                              <span className="shrink-0 text-10 text-[var(--text-tertiary)]">
                                {t('meka.builtin')}
                              </span>
                            ) : null}
                            {item.configUnavailable ? (
                              // `--text-secondary` on this amber alpha surface falls just under
                              // 4.5:1 in Light. Primary stays readable in both modes while the
                              // amber fill still carries the warning signal.
                              <span className="shrink-0 rounded-full bg-[var(--warning-bg-soft)] px-2 py-0.5 text-10 text-[var(--text-primary)]">
                                {t('meka.configUnavailable')}
                              </span>
                            ) : null}
                          </span>
                          {projectCardSubtitle(item) ? (
                            <span className="line-clamp-1 text-12 leading-[1.333] text-[var(--text-secondary)]">
                              {projectCardSubtitle(item)}
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-lg border border-transparent text-[var(--text-secondary)] transition-[background-color,color,transform] group-hover:translate-x-0.5 group-hover:bg-[var(--surface-chip)] group-hover:text-[var(--text-primary)] group-active:translate-x-0 group-active:scale-95">
                          <ChevronRight size={15} strokeWidth={1.8} aria-hidden="true" />
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : (
                <div className="plugin-motion-page-section mt-7 flex min-h-72 flex-col items-center justify-center rounded-xl border-[0.5px] border-[var(--border-default)] p-8 text-center">
                  <BriefcaseBusiness
                    size={30}
                    className="text-[var(--text-tertiary)]"
                    aria-hidden="true"
                  />
                  <p className="mt-4 max-w-sm text-14 leading-[1.714] text-[var(--text-secondary)]">
                    {t('meka.empty')}
                  </p>
                  <button
                    className={cn(buttonClass, 'mt-5')}
                    onClick={createProject}
                    disabled={busy}
                  >
                    <Plus size={15} aria-hidden="true" />
                    {t('meka.newProject')}
                  </button>
                </div>
              )}
            </PluginManagementPage>
          </main>
        </PluginManagementLayout>
        <MekaProjectCreateDialog
          open={createDialogOpen}
          busy={busy}
          onOpenChange={setCreateDialogOpen}
          onCreate={confirmCreateProject}
        />
      </>
    );
  }

  if (!project || !projectFile || projectFile.projectId !== selectedProject.id) {
    return (
      <main className="flex h-full min-h-0 w-full flex-col bg-[var(--surface)] text-[var(--text-primary)]">
        <header
          className="flex h-[72px] w-full shrink-0 items-center gap-4 border-b border-[var(--cmd-palette-border)] px-4"
          style={WINDOW_DRAG_STYLE}
        >
          <button
            type="button"
            onClick={() => setSelectedProjectId(null)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--settings-section-desc)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            style={WINDOW_NO_DRAG_STYLE}
            aria-label={t('meka.backToProjects')}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <h1 className="truncate text-lg font-medium text-[var(--text-primary)]">
            {selectedProject.displayName}
          </h1>
        </header>
        {projectLoadFailed ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="max-w-md">
              <h2 className="text-15 font-medium text-[var(--text-primary)]">
                {t('meka.configUnavailableTitle')}
              </h2>
              <p className="mt-2 text-13 leading-[1.538] text-[var(--text-secondary)]">
                {t('meka.configUnavailableDescription', {
                  path: selectedProject.path ?? selectedProject.name,
                })}
              </p>
            </div>
            {!selectedProject.isBuiltin ? (
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => void removeUnavailableProject()}
              >
                <Trash2 size={14} aria-hidden="true" />
                {t('meka.removeProjectRegistrationAction')}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center text-13 text-[var(--text-secondary)]">
            {t('meka.loading')}
          </div>
        )}
      </main>
    );
  }

  const showingRole = creatingRole || selectedRoleId !== null;
  const selectedRoleSummary =
    selectedProject?.roles.find((item) => item.id === selectedRoleId) ?? null;
  // Bundled SAGA2 roles are editable in place; the first save materializes
  // their snapshot in the project-root .meka/project.json.
  const selectionReadOnly = false;
  // The shared default role is read-only because it is a shared factory contract, not because it
  // is empty: its content is decided by the app version, is identical for every project, and any
  // `roleDefaults` change on the project side is absorbed by it automatically. It is factory-full
  // rather than factory-empty — see `mekaDefaultRoleManifest` — so the panel reports its inherited
  // sources instead of offering an edit surface that has no persistence path behind it.
  const roleReadOnly =
    selectionReadOnly || (selectedRoleSummary ? isMekaDefaultRole(selectedRoleSummary) : false);
  // A new role is a pending change from the moment it exists; an existing one only counts as
  // edited once its draft actually differs from the last loaded/saved manifest.
  const roleDirty = creatingRole || (role !== null && stableKey(role) !== stableKey(roleEffective));
  const projectDirty =
    (project !== null &&
      projectBaseline !== null &&
      stableKey(project) !== stableKey(projectBaseline)) ||
    stableKey(metadata) !== stableKey(metadataEffective);
  // A read-only panel never has a draft to discard, so it offers Cancel for neither state.
  // This also covers the commit where switching away from a new-role draft still carries
  // that draft while the shared default role is already the selection.
  const canCancelDraft = showingRole ? roleDirty && !roleReadOnly : projectDirty;
  const canSaveDraft = showingRole ? roleDirty && !roleReadOnly : projectDirty;
  // Switch-derived rows have no remove affordance: the runtime lays them back down from the project
  // `roleDefaults` / the bundled catalog on every resolve, so their checkbox is the only exclusion
  // that survives a save. Read off the draft, which is where `read-manifest` put them.
  const derivedRuleKeys = derivedKeySet(role?.derivedEntryKeys?.rules);
  const derivedSkillKeys = derivedKeySet(role?.derivedEntryKeys?.skills);
  const derivedMcpKeys = derivedKeySet(role?.derivedEntryKeys?.mcp);

  return (
    <>
      <main className="flex h-full min-h-0 w-full flex-col bg-[var(--surface)] text-[var(--text-primary)]">
        <header
          className="flex h-[72px] w-full shrink-0 items-center gap-4 border-b border-[var(--cmd-palette-border)] pl-4 pr-6"
          style={WINDOW_DRAG_STYLE}
        >
          <button
            type="button"
            onClick={() => {
              setCreatingRole(false);
              setSelectedRoleId(null);
              setSelectedProjectId(null);
            }}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--settings-section-desc)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            style={WINDOW_NO_DRAG_STYLE}
            aria-label={t('meka.backToProjects')}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-1 overflow-hidden">
            <h1 className="truncate text-lg font-medium leading-none text-[var(--text-primary)]">
              {selectedProject.displayName}
            </h1>
            <div className="flex min-w-0 items-center gap-2 text-12 text-[var(--text-tertiary)]">
              <p className="min-w-0 truncate">{selectedProject.path ?? selectedProject.id}</p>
              <span
                className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-chip)] px-2 text-[var(--text-secondary)]"
                data-testid="meka-project-config-source"
              >
                <span>{t('meka.configurationSourceLabel')}:</span>
                <span>
                  {t(
                    selectedProject.configSource === 'builtin'
                      ? 'meka.configurationSourceBuiltin'
                      : 'meka.configurationSourceProject',
                  )}
                </span>
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2" style={WINDOW_NO_DRAG_STYLE}>
            {showingRole && !creatingRole && selectedRoleSummary?.isBuiltin ? (
              <button className={buttonClass} onClick={copyRole} disabled={busy || !role}>
                <Copy size={14} aria-hidden="true" />
                {t('meka.copyRole')}
              </button>
            ) : null}
            {!selectionReadOnly ? (
              <>
                {canCancelDraft ? (
                  <button
                    className={buttonClass}
                    onClick={showingRole ? cancelRoleDraft : cancelProjectDraft}
                  >
                    {t('logic.confirm.cancel')}
                  </button>
                ) : null}
                {canSaveDraft ? (
                  <button className={buttonClass} onClick={showingRole ? saveRole : saveProject}>
                    <Save size={14} aria-hidden="true" />
                    {showingRole ? t('meka.saveRole') : t('meka.save')}
                  </button>
                ) : null}
                {!creatingRole &&
                (showingRole
                  ? selectedRoleSummary?.isBuiltin === false
                  : !selectedProject.isBuiltin) ? (
                  <button
                    type="button"
                    onClick={showingRole ? deleteRole : deleteProject}
                    disabled={busy || (showingRole ? !role : !project)}
                    aria-label={showingRole ? t('meka.deleteRole') : t('meka.delete')}
                    className="grid size-9 shrink-0 place-items-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--error-bg)] hover:text-[var(--error-fg-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-40"
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                ) : null}
                {!showingRole &&
                selectedProject.isBuiltin &&
                selectedProject.configSource === 'project' ? (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => void resetBuiltinProject()}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    {t('meka.resetBuiltinProjectAction')}
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          <aside className="flex w-[260px] shrink-0 flex-col overflow-y-auto border-r border-[var(--cmd-palette-border)] px-3 py-4">
            <nav className="flex flex-col gap-1" aria-label={t('meka.projectNavigation')}>
              <button
                type="button"
                onClick={() => {
                  setCreatingRole(false);
                  setSelectedRoleId(null);
                }}
                aria-current={!showingRole ? 'page' : undefined}
                className={cn(
                  'flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-13 transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  !showingRole
                    ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]',
                )}
              >
                <BriefcaseBusiness size={16} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{t('meka.projectDetails')}</span>
              </button>
            </nav>

            <div className="mt-6 flex items-center justify-between gap-2 px-3">
              <h2 className="text-xs font-medium uppercase tracking-wider text-[var(--text-tertiary)]">
                {t('meka.roles')}
              </h2>
              <button
                type="button"
                onClick={createRole}
                disabled={busy}
                aria-label={t('meka.newRole')}
                className="grid size-7 shrink-0 place-items-center rounded-full text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-40"
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            </div>
            <nav className="mt-2 flex flex-col gap-1" aria-label={t('meka.roles')}>
              {selectedProject?.roles.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setCreatingRole(false);
                    setSelectedRoleId(item.id);
                  }}
                  aria-current={item.id === selectedRoleId ? 'page' : undefined}
                  className={cn(
                    'flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    item.id === selectedRoleId
                      ? 'bg-[var(--surface-chip)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Users size={15} className="shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-13 font-medium">
                    {item.displayName}
                  </span>
                </button>
              ))}
            </nav>
          </aside>

          <section className="min-w-0 flex-1 overflow-y-auto px-8 pb-16 pt-8 [scrollbar-gutter:stable]">
            {showingRole ? (
              role ? (
                <div className="mx-auto w-full max-w-[760px]">
                  <section className={detailSectionClass}>
                    <DetailSectionHeader
                      icon={<Users size={18} aria-hidden="true" />}
                      title={t('meka.roleBasicInfo')}
                      description={
                        selectedRoleSummary && isMekaDefaultRole(selectedRoleSummary)
                          ? t('meka.defaultRoleDescription')
                          : roleReadOnly
                            ? t('meka.builtinRoleReadOnly')
                            : t('meka.rolesDescription')
                      }
                    />
                    <div className={cn(detailSurfaceClass, 'mt-5')}>
                      <label className={fieldLabelClass}>
                        <span>{t('meka.roleName')}</span>
                        <input
                          className={inputClass}
                          value={role.displayName}
                          disabled={roleReadOnly}
                          onChange={(event) =>
                            setRole({ ...role, displayName: event.target.value })
                          }
                        />
                      </label>
                      <label className={cn(fieldLabelClass, 'mt-4')}>
                        <span>{t('meka.description')}</span>
                        <textarea
                          className={textAreaClass}
                          value={role.description ?? ''}
                          disabled={roleReadOnly}
                          onChange={(event) =>
                            setRole({ ...role, description: event.target.value })
                          }
                        />
                      </label>
                    </div>
                  </section>

                  <section className={detailSectionClass}>
                    <DetailSectionHeader
                      icon={<MessageSquarePlus size={18} aria-hidden="true" />}
                      title={t('meka.prompt')}
                      description={t('meka.promptDescription')}
                    />
                    <div className={cn(detailSurfaceClass, 'mt-5')}>
                      <textarea
                        className={cn(textAreaClass, 'min-h-72 font-mono text-12')}
                        value={role.prompt ?? ''}
                        disabled={roleReadOnly}
                        onChange={(event) => setRole({ ...role, prompt: event.target.value })}
                      />
                    </div>
                  </section>

                  <section className={detailSectionClass}>
                    <DetailSectionHeader
                      icon={<BookOpen size={18} aria-hidden="true" />}
                      title={t('meka.rules')}
                      description={t('meka.rulesDescription')}
                      action={
                        !roleReadOnly ? (
                          <button
                            type="button"
                            className={compactButtonClass}
                            onClick={() =>
                              setRole({
                                ...role,
                                rules: [
                                  ...(role.rules ?? []),
                                  {
                                    id: `rule-${Date.now().toString(36)}`,
                                    text: t('meka.newRuleText'),
                                    enabled: true,
                                  },
                                ],
                              })
                            }
                          >
                            <Plus size={13} aria-hidden="true" />
                            {t('meka.addRule')}
                          </button>
                        ) : undefined
                      }
                    />
                    <div className={cn(detailSurfaceClass, 'mt-5')}>
                      <InheritedRoleSourcesNotice
                        roleReadOnly={roleReadOnly}
                        useProjectDefaults={role.useProjectDefaults}
                        includeAllProjectMetadata={role.includeAllProjectMetadata}
                        includeAllBundledSkills={role.includeAllBundledSkills}
                        testId="meka-role-inherited-sources-rules"
                      />
                      <div className="flex flex-col gap-3">
                        {(role.rules ?? []).map((ruleItem, index) => (
                          <div key={ruleItem.id} className="flex items-start gap-3">
                            <input
                              className="mt-3"
                              type="checkbox"
                              checked={ruleItem.enabled}
                              disabled={roleReadOnly}
                              onChange={(event) =>
                                setRole({
                                  ...role,
                                  rules: (role.rules ?? []).map((item, itemIndex) =>
                                    itemIndex === index
                                      ? { ...item, enabled: event.target.checked }
                                      : item,
                                  ),
                                })
                              }
                            />
                            <textarea
                              className={cn(textAreaClass, 'min-h-16 flex-1')}
                              value={ruleItem.text}
                              disabled={roleReadOnly}
                              onChange={(event) =>
                                setRole({
                                  ...role,
                                  rules: (role.rules ?? []).map((item, itemIndex) =>
                                    itemIndex === index
                                      ? { ...item, text: event.target.value }
                                      : item,
                                  ),
                                })
                              }
                            />
                            {!roleReadOnly && !derivedRuleKeys.has(ruleItem.id) ? (
                              <button
                                type="button"
                                className="mt-3 text-[var(--text-tertiary)] hover:text-[var(--error-fg-strong)]"
                                onClick={() =>
                                  setRole({
                                    ...role,
                                    rules: (role.rules ?? []).filter(
                                      (_, itemIndex) => itemIndex !== index,
                                    ),
                                  })
                                }
                                aria-label={t('meka.remove')}
                              >
                                <Trash2 size={14} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
                        ))}
                        {(role.rules ?? []).length === 0 ? (
                          <p className="text-13 text-[var(--text-tertiary)]">
                            {t('meka.rulesEmpty')}
                          </p>
                        ) : null}
                      </div>
                      <MetadataSelectionList
                        metadata={metadata}
                        itemTypes={['rule', 'agents-md']}
                        selections={role.projectMetadataSelection ?? []}
                        disabled={roleReadOnly}
                        onChange={(projectMetadataSelection) =>
                          setRole({ ...role, projectMetadataSelection })
                        }
                      />
                    </div>
                  </section>

                  <section className={detailSectionClass}>
                    <DetailSectionHeader
                      icon={<BookOpen size={18} aria-hidden="true" />}
                      title={t('meka.skills')}
                      description={t('meka.skillsDescription')}
                    />
                    <div className={cn(detailSurfaceClass, 'mt-5')}>
                      <InheritedRoleSourcesNotice
                        roleReadOnly={roleReadOnly}
                        useProjectDefaults={role.useProjectDefaults}
                        includeAllProjectMetadata={role.includeAllProjectMetadata}
                        includeAllBundledSkills={role.includeAllBundledSkills}
                        testId="meka-role-inherited-sources-skills"
                      />
                      <RoleSkillsEditor
                        skills={role.skills}
                        catalog={skillCatalog}
                        projectItems={metadata}
                        projectSelections={role.projectMetadataSelection ?? []}
                        derivedSkillKeys={derivedSkillKeys}
                        onProjectMetadataChange={(projectMetadataSelection) =>
                          setRole((current) =>
                            current ? { ...current, projectMetadataSelection } : current,
                          )
                        }
                        disabled={roleReadOnly}
                        onChange={(skills) =>
                          setRole((current) => (current ? { ...current, skills } : current))
                        }
                      />
                    </div>
                  </section>

                  <section className={detailSectionClass}>
                    <DetailSectionHeader
                      icon={<RefreshCw size={18} aria-hidden="true" />}
                      title={t('meka.roleMcp')}
                      description={t('meka.roleMcpDescription')}
                    />
                    <div className={cn(detailSurfaceClass, 'mt-5')}>
                      <InheritedRoleSourcesNotice
                        roleReadOnly={roleReadOnly}
                        useProjectDefaults={role.useProjectDefaults}
                        includeAllProjectMetadata={role.includeAllProjectMetadata}
                        includeAllBundledSkills={role.includeAllBundledSkills}
                        testId="meka-role-inherited-sources-mcp"
                      />
                      <RoleMcpEditor
                        entries={role.mcp}
                        derivedEntryIds={derivedMcpKeys}
                        disabled={roleReadOnly}
                        onChange={(mcp) => setRole({ ...role, mcp })}
                      />
                      <MetadataSelectionList
                        metadata={metadata}
                        itemTypes={['mcp']}
                        selections={role.projectMetadataSelection ?? []}
                        disabled={roleReadOnly}
                        onChange={(projectMetadataSelection) =>
                          setRole({ ...role, projectMetadataSelection })
                        }
                      />
                    </div>
                  </section>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-13 text-[var(--text-tertiary)]">
                  {t('meka.loading')}
                </div>
              )
            ) : project ? (
              <div className="mx-auto w-full max-w-[760px]">
                <section className={detailSectionClass}>
                  <DetailSectionHeader
                    icon={<BriefcaseBusiness size={18} aria-hidden="true" />}
                    title={t('meka.projectBasicInfo')}
                    description={
                      selectionReadOnly
                        ? t('meka.builtinProjectReadOnly')
                        : t('meka.projectDetailsDescription')
                    }
                  />
                  <div className={cn(detailSurfaceClass, 'mt-5 space-y-4')}>
                    <label className={fieldLabelClass}>
                      <span>{t('meka.projectName')}</span>
                      <input
                        className={inputClass}
                        value={project.displayName}
                        disabled={selectionReadOnly}
                        onChange={(event) =>
                          setProject({ ...project, displayName: event.target.value })
                        }
                      />
                    </label>
                    <label className={fieldLabelClass}>
                      <span>{t('meka.description')}</span>
                      <textarea
                        className={textAreaClass}
                        value={project.description}
                        disabled={selectionReadOnly}
                        onChange={(event) =>
                          setProject({ ...project, description: event.target.value })
                        }
                      />
                    </label>
                  </div>
                </section>

                <section className={detailSectionClass}>
                  <DetailSectionHeader
                    icon={<MessageSquarePlus size={18} aria-hidden="true" />}
                    title={t('meka.projectConfiguration')}
                  />
                  <div className={cn(detailSurfaceClass, 'mt-5')}>
                    <div className="flex items-end gap-2">
                      <label className={cn(fieldLabelClass, 'min-w-0 flex-1')}>
                        <span>{t('meka.projectPath')}</span>
                        <input className={inputClass} value={project.path} disabled />
                      </label>
                    </div>
                    <div className="mt-5 border-t border-[var(--border-default)] pt-5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-13 text-[var(--text-secondary)]">
                            {t('meka.additionalPaths')}
                          </div>
                          <p className="mt-1 text-12 leading-[1.667] text-[var(--text-tertiary)]">
                            {t('meka.additionalPathsDescription')}
                          </p>
                        </div>
                        {!selectionReadOnly ? (
                          <button
                            type="button"
                            className={cn(compactButtonClass, 'shrink-0')}
                            onClick={() => void addAdditionalPath()}
                          >
                            <Plus size={13} aria-hidden="true" />
                            {t('meka.addAdditionalPath')}
                          </button>
                        ) : null}
                      </div>
                      <div className="mt-3 flex flex-col gap-2">
                        {project.additionalPaths.map((additionalPath) => (
                          <div
                            key={additionalPath}
                            className="flex min-w-0 items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-2"
                          >
                            <span className="min-w-0 flex-1 truncate text-12 text-[var(--text-secondary)]">
                              {additionalPath}
                            </span>
                            {!selectionReadOnly ? (
                              <button
                                type="button"
                                className="grid size-6 shrink-0 place-items-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]"
                                aria-label={t('meka.removeAdditionalPath')}
                                onClick={() =>
                                  setProject((current) =>
                                    current
                                      ? {
                                          ...current,
                                          additionalPaths: current.additionalPaths.filter(
                                            (item) => item !== additionalPath,
                                          ),
                                        }
                                      : current,
                                  )
                                }
                              >
                                <X size={13} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
                        ))}
                        {project.additionalPaths.length === 0 ? (
                          <p className="text-12 text-[var(--text-tertiary)]">
                            {t('meka.additionalPathsEmpty')}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-5 border-t border-[var(--border-default)] pt-5">
                      <div className="grid gap-4 md:grid-cols-2">
                        <label className={fieldLabelClass}>
                          <span>{t('meka.formalProvider')}</span>
                          <select
                            className={inputClass}
                            value={project.formalWorkflowEnabled ? project.workflowType : 'none'}
                            disabled={selectionReadOnly}
                            onChange={(event) => {
                              const workflowType = event.target.value as MekaWorkflowType;
                              setProject({
                                ...project,
                                formalWorkflowEnabled: workflowType !== 'none',
                                workflowType,
                              });
                              if (workflowType === 'gitlab' && !project.gitlabProjectUrl) {
                                void fetchGitRemoteUrl();
                              }
                            }}
                          >
                            <option value="none">{t('meka.formalDisabled')}</option>
                            <option value="jira">Jira</option>
                            <option value="gitlab">GitLab</option>
                          </select>
                        </label>
                        {project.workflowType === 'jira' && project.formalWorkflowEnabled ? (
                          <div className="flex items-end gap-2">
                            <label className={cn(fieldLabelClass, 'min-w-0 flex-1')}>
                              <span>{t('meka.jiraKey')}</span>
                              <input
                                className={inputClass}
                                value={project.jiraProjectKey}
                                disabled={selectionReadOnly}
                                onChange={(event) =>
                                  setProject({ ...project, jiraProjectKey: event.target.value })
                                }
                              />
                            </label>
                            {!selectionReadOnly ? (
                              <button
                                type="button"
                                className={cn(compactButtonClass, 'mb-1 shrink-0')}
                                onClick={() => void parseJiraProjectKeyFromClipboard()}
                              >
                                {t('meka.jiraLinkParse')}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                        {project.workflowType === 'gitlab' && project.formalWorkflowEnabled ? (
                          <div className="flex items-end gap-2">
                            <label className={cn(fieldLabelClass, 'min-w-0 flex-1')}>
                              <span>{t('meka.gitlabUrl')}</span>
                              <input
                                className={inputClass}
                                value={project.gitlabProjectUrl}
                                disabled={selectionReadOnly}
                                onChange={(event) =>
                                  setProject({ ...project, gitlabProjectUrl: event.target.value })
                                }
                              />
                            </label>
                            {!selectionReadOnly ? (
                              <button
                                type="button"
                                className={cn(compactButtonClass, 'mb-1 shrink-0')}
                                disabled={gitRemoteFetching}
                                onClick={() => void fetchGitRemoteUrl()}
                              >
                                {gitRemoteFetching
                                  ? t('meka.gitRemoteFetching')
                                  : t('meka.gitRemoteFetch')}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </section>

                {backend === 'mcpr' ? <MekaProjectRemoteInstances projectId={selectedProject.id} /> : (
                  <section className={detailSectionClass}>
                    <DetailSectionHeader
                      icon={<Server size={18} aria-hidden="true" />}
                      title={t('remoteWorkspace.sidebar.title')}
                      description={t('meka.psbProjectWorkspaceHint')}
                      action={(
                        <button type="button" className="text-13 font-medium text-[var(--text-primary)] hover:underline"
                          onClick={() => openRemoteWorkspaceAdminTab()}>
                          {t('meka.openPsbProjectWorkspaces')}
                        </button>
                      )}
                    />
                  </section>
                )}

                <section className={detailSectionClass}>
                  <DetailSectionHeader
                    icon={<BookOpen size={18} aria-hidden="true" />}
                    title={t('meka.disciplinesAndDomains')}
                  />
                  <div className={cn(detailSurfaceClass, 'mt-5 space-y-5')}>
                    <div>
                      <div className="mb-2 text-13 font-medium text-[var(--text-secondary)]">
                        {t('meka.disciplines')}
                      </div>
                      <p className="mb-3 text-12 leading-[1.667] text-[var(--text-secondary)]">
                        {t('meka.disciplinesDescription')}
                      </p>
                      <VocabEditor
                        values={project.disciplines}
                        locked={[MEKA_GENERAL_DISCIPLINE]}
                        disabled={selectionReadOnly}
                        placeholder={t('meka.vocabAddPlaceholder')}
                        onChange={(disciplines) => setProject({ ...project, disciplines })}
                      />
                    </div>
                    <div className="border-t border-[var(--border-default)] pt-5">
                      <div className="mb-2 text-13 font-medium text-[var(--text-secondary)]">
                        {t('meka.domains')}
                      </div>
                      <p className="mb-3 text-12 leading-[1.667] text-[var(--text-secondary)]">
                        {t('meka.domainsDescription')}
                      </p>
                      <VocabEditor
                        values={project.domains}
                        disabled={selectionReadOnly}
                        placeholder={t('meka.vocabAddPlaceholder')}
                        onChange={(domains) => setProject({ ...project, domains })}
                      />
                    </div>
                  </div>
                </section>

                <section className={detailSectionClass}>
                  <DetailSectionHeader
                    icon={<BookOpen size={18} aria-hidden="true" />}
                    title={t('meka.rules')}
                    description={t('meka.rulesDescription')}
                    action={
                      !selectionReadOnly ? (
                        <button
                          type="button"
                          className={compactButtonClass}
                          onClick={() =>
                            setProject((current) =>
                              current
                                ? {
                                    ...current,
                                    rules: [
                                      ...current.rules,
                                      {
                                        id: `rule-${Date.now().toString(36)}`,
                                        text: t('meka.newRuleText'),
                                        enabled: true,
                                      },
                                    ],
                                  }
                                : current,
                            )
                          }
                        >
                          <Plus size={13} aria-hidden="true" />
                          {t('meka.addRule')}
                        </button>
                      ) : undefined
                    }
                  />
                  <div className={cn(detailSurfaceClass, 'mt-5')}>
                    <div className="flex flex-col gap-3">
                      {project.rules.map((ruleItem, index) => (
                        <div key={ruleItem.id} className="flex items-start gap-3">
                          <input
                            className="mt-3"
                            type="checkbox"
                            checked={ruleItem.enabled}
                            disabled={selectionReadOnly}
                            onChange={(event) =>
                              setProject((current) =>
                                current
                                  ? {
                                      ...current,
                                      rules: current.rules.map((item, itemIndex) =>
                                        itemIndex === index
                                          ? { ...item, enabled: event.target.checked }
                                          : item,
                                      ),
                                    }
                                  : current,
                              )
                            }
                          />
                          <textarea
                            className={cn(textAreaClass, 'min-h-16 flex-1')}
                            value={ruleItem.text}
                            disabled={selectionReadOnly}
                            onChange={(event) =>
                              setProject((current) =>
                                current
                                  ? {
                                      ...current,
                                      rules: current.rules.map((item, itemIndex) =>
                                        itemIndex === index
                                          ? { ...item, text: event.target.value }
                                          : item,
                                      ),
                                    }
                                  : current,
                              )
                            }
                          />
                          {!selectionReadOnly ? (
                            <button
                              type="button"
                              className="mt-3 text-[var(--text-tertiary)] hover:text-[var(--error-fg-strong)]"
                              onClick={() =>
                                setProject((current) =>
                                  current
                                    ? {
                                        ...current,
                                        rules: current.rules.filter(
                                          (_, itemIndex) => itemIndex !== index,
                                        ),
                                      }
                                    : current,
                                )
                              }
                              aria-label={t('meka.remove')}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      ))}
                      {project.rules.length === 0 ? (
                        <p className="text-13 text-[var(--text-tertiary)]">
                          {t('meka.rulesEmpty')}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </section>

                <section className={detailSectionClass}>
                  <DetailSectionHeader
                    icon={<RefreshCw size={18} aria-hidden="true" />}
                    title={t('meka.roleMcp')}
                    description={t('meka.projectMcpDescription')}
                  />
                  <div className={cn(detailSurfaceClass, 'mt-5')}>
                    <ProjectMcpEditor
                      entries={project.mcp}
                      disabled={selectionReadOnly}
                      onChange={(mcp) =>
                        setProject((current) => (current ? { ...current, mcp } : current))
                      }
                    />
                  </div>
                </section>

                <section className={detailSectionClass}>
                  <DetailSectionHeader
                    icon={<BookOpen size={18} aria-hidden="true" />}
                    title={t('meka.metadata')}
                    action={
                      !selectionReadOnly ? (
                        <button className={buttonClass} onClick={discoverMetadata} disabled={busy}>
                          <span
                            className={busy ? 'inline-flex animate-spin motion-reduce:animate-none' : 'inline-flex'}
                            aria-hidden="true"
                          >
                            <RefreshCw size={14} />
                          </span>
                          {t('meka.discover')}
                        </button>
                      ) : undefined
                    }
                  />
                  <div className="mt-5 flex flex-col gap-4">
                    {METADATA_TYPE_ORDER.map((itemType) => {
                      const groupItems = metadata.filter((item) => item.itemType === itemType);
                      return (
                        <section
                          key={itemType}
                          className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-4"
                        >
                          <div className="mb-3 flex items-baseline gap-2">
                            <h3 className="text-14 font-medium text-[var(--text-primary)]">
                              {t(`meka.metadataTypes.${itemType}`)}
                            </h3>
                            <span className="text-12 tabular-nums text-[var(--text-tertiary)]">
                              {groupItems.length}
                            </span>
                          </div>
                          {groupItems.length > 0 ? (
                            <div className="flex flex-col gap-2">
                              {groupItems.map((item) => {
                                const itemIndex = metadata.indexOf(item);
                                return (
                                  <details
                                    key={`${item.rootPath ?? ''}:${item.itemType}:${item.sourcePath}`}
                                    className="group rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)]"
                                  >
                                    <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3">
                                      <ChevronRight
                                        size={14}
                                        className="shrink-0 text-[var(--text-tertiary)] transition-transform group-open:rotate-90"
                                        aria-hidden="true"
                                      />
                                      <span className="min-w-0 flex-1">
                                        <span className="block truncate text-13 font-medium text-[var(--text-primary)]">
                                          {item.displayName ?? item.name}
                                        </span>
                                        <span className="mt-0.5 block truncate text-11 text-[var(--text-tertiary)]">
                                          {t(`meka.metadataTypes.${item.itemType}`)} ·{' '}
                                          {item.rootPath
                                            ? `${item.rootPath}/${item.sourcePath}`
                                            : item.sourcePath}
                                        </span>
                                      </span>
                                      <input
                                        type="checkbox"
                                        checked={item.enabled}
                                        disabled={selectionReadOnly}
                                        onClick={(event) => event.stopPropagation()}
                                        onChange={(event) =>
                                          setMetadata(
                                            metadata.map((current, currentIndex) =>
                                              currentIndex === itemIndex
                                                ? { ...current, enabled: event.target.checked }
                                                : current,
                                            ),
                                          )
                                        }
                                        aria-label={t('meka.enabled')}
                                      />
                                    </summary>
                                    <div className="border-t border-[var(--border-default)] px-4 py-4">
                                      <div className="grid gap-4 md:grid-cols-2">
                                        <label className={fieldLabelClass}>
                                          <span>{t('meka.metadataDisplayName')}</span>
                                          <input
                                            className={inputClass}
                                            value={item.displayName ?? ''}
                                            disabled={selectionReadOnly}
                                            onChange={(event) =>
                                              setMetadata(
                                                metadata.map((current, currentIndex) =>
                                                  currentIndex === itemIndex
                                                    ? {
                                                        ...current,
                                                        displayName: event.target.value,
                                                      }
                                                    : current,
                                                ),
                                              )
                                            }
                                          />
                                        </label>
                                        <label className={fieldLabelClass}>
                                          <span>{t('meka.description')}</span>
                                          <input
                                            className={inputClass}
                                            value={item.description ?? ''}
                                            disabled={selectionReadOnly}
                                            onChange={(event) =>
                                              setMetadata(
                                                metadata.map((current, currentIndex) =>
                                                  currentIndex === itemIndex
                                                    ? {
                                                        ...current,
                                                        description: event.target.value,
                                                      }
                                                    : current,
                                                ),
                                              )
                                            }
                                          />
                                        </label>
                                      </div>
                                      <div className="mt-4 grid gap-4 md:grid-cols-2">
                                        <div>
                                          <div className="mb-2 text-12 text-[var(--text-secondary)]">
                                            {t('meka.disciplines')}
                                          </div>
                                          <VocabEditor
                                            values={item.disciplines}
                                            disabled={selectionReadOnly}
                                            placeholder={t('meka.vocabAddPlaceholder')}
                                            onChange={(disciplines) =>
                                              setMetadata(
                                                metadata.map((current, currentIndex) =>
                                                  currentIndex === itemIndex
                                                    ? { ...current, disciplines }
                                                    : current,
                                                ),
                                              )
                                            }
                                          />
                                        </div>
                                        <div>
                                          <div className="mb-2 text-12 text-[var(--text-secondary)]">
                                            {t('meka.domains')}
                                          </div>
                                          <VocabEditor
                                            values={item.domains}
                                            disabled={selectionReadOnly}
                                            placeholder={t('meka.vocabAddPlaceholder')}
                                            onChange={(domains) =>
                                              setMetadata(
                                                metadata.map((current, currentIndex) =>
                                                  currentIndex === itemIndex
                                                    ? { ...current, domains }
                                                    : current,
                                                ),
                                              )
                                            }
                                          />
                                        </div>
                                      </div>
                                      <label className={cn(fieldLabelClass, 'mt-4')}>
                                        <span>{t('meka.notes')}</span>
                                        <textarea
                                          className={textAreaClass}
                                          value={item.notes ?? ''}
                                          disabled={selectionReadOnly}
                                          onChange={(event) =>
                                            setMetadata(
                                              metadata.map((current, currentIndex) =>
                                                currentIndex === itemIndex
                                                  ? { ...current, notes: event.target.value }
                                                  : current,
                                              ),
                                            )
                                          }
                                        />
                                      </label>
                                    </div>
                                  </details>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="text-12 text-[var(--text-tertiary)]">
                              {t('meka.metadataTypeEmpty')}
                            </p>
                          )}
                        </section>
                      );
                    })}
                  </div>
                </section>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-13 text-[var(--text-tertiary)]">
                {t('meka.loading')}
              </div>
            )}
          </section>
        </div>
      </main>
      <MekaProjectCreateDialog
        open={createDialogOpen}
        busy={busy}
        onOpenChange={setCreateDialogOpen}
        onCreate={confirmCreateProject}
      />
    </>
  );
}
