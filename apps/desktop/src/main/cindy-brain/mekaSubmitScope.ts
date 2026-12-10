import { GHOST_CARD_ACTION_ID_RE } from '../../shared/ghost.js';
import type { MekaSubmitScope, MekaSubmitScopeFile } from '../../shared/mekaSubmitScope.js';

const MEKA_SCOPE_MAX_FILES = 500;
const MEKA_SCOPE_MAX_BYTES = 512 * 1024;
const MEKA_SCOPE_TOKEN = /^[A-Za-z0-9_-]{1,96}$/;
const MEKA_SCOPE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function mekaScopeObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function parseMekaSubmitScope(
  value: unknown,
  html: string,
  allowedActions?: ReadonlySet<string>,
): MekaSubmitScope | undefined {
  const scope = mekaScopeObject(value);
  const rawActions = mekaScopeObject(scope?.actions);
  if (scope?.kind !== 'meka-submit-scope' || scope.complete !== true ||
      typeof scope.scopeToken !== 'string' || !MEKA_SCOPE_TOKEN.test(scope.scopeToken) ||
      typeof scope.targetLabel !== 'string' || !scope.targetLabel.trim() || scope.targetLabel.length > 512 ||
      !Array.isArray(scope.files) || !scope.files.length || scope.files.length > MEKA_SCOPE_MAX_FILES ||
      mekaScopeObject(scope.counts)?.total !== scope.files.length || !rawActions) return;
  const actions: MekaSubmitScope['actions'] = { batchAction: '' };
  for (const key of ['batchAction', 'back', 'skip', 'cancel'] as const) {
    const action = rawActions[key];
    if (key !== 'batchAction' && (action === undefined || action === '')) continue;
    if (typeof action !== 'string' || !GHOST_CARD_ACTION_ID_RE.test(action) ||
        (allowedActions ? !allowedActions.has(action) : !html.includes(` data-ghost-action="${action}"`))) return;
    actions[key] = action;
  }

  const files: MekaSubmitScopeFile[] = [];
  const ids = new Set<string>();
  let bytes = Buffer.byteLength(JSON.stringify({ actions, scopeToken: scope.scopeToken, targetLabel: scope.targetLabel }));
  for (const item of scope.files) {
    const file = mekaScopeObject(item);
    if (!file || typeof file.id !== 'string' || !MEKA_SCOPE_ID.test(file.id) || ids.has(file.id) ||
        typeof file.path !== 'string' || !file.path.trim() || file.path.length > 4096 || file.path.includes('\0') ||
        typeof file.selected !== 'boolean' || typeof file.suggested !== 'boolean') return;
    const clean: MekaSubmitScopeFile = { id: file.id, path: file.path, selected: file.selected, suggested: file.suggested };
    for (const key of ['action', 'changelist'] as const) {
      const field = file[key];
      if (field === undefined) continue;
      if (typeof field !== 'string' || field.length > 128 || field.includes('\0')) return;
      clean[key] = field;
    }
    bytes += Buffer.byteLength(JSON.stringify(clean)) + 1;
    if (bytes > MEKA_SCOPE_MAX_BYTES) return;
    ids.add(file.id);
    files.push(clean);
  }
  return { scopeToken: scope.scopeToken, targetLabel: scope.targetLabel, files, actions };
}
