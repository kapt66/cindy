import type { AppShortcutCombo } from '../../shared/appShortcuts.js';
import { matchesElectronInput } from '../../shared/appShortcuts.js';
import { psbStreamCaptureIsPassthroughInput } from '../../shared/psb-workspace-admin.js';

export interface PsbStreamCaptureInput {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export interface PsbStreamCaptureHooks {
  installInputGuard(shouldSuppress: (input: PsbStreamCaptureInput) => boolean): () => void;
  onSenderReset(listener: () => void): () => void;
  onWindowInactive(listener: () => void): () => void;
  setIgnoreMenuShortcuts(ignore: boolean): void;
}

export interface PsbStreamCaptureDeps {
  collectHostCombos(): readonly AppShortcutCombo[];
  platform?: string;
  log?: { debug(message: string, fields?: Record<string, unknown>): void };
}

interface CaptureEntry {
  readonly hooks: PsbStreamCaptureHooks;
  readonly workspaceId: string | null;
  readonly disposers: Array<() => void>;
}

export interface SetPsbStreamCaptureActiveInput {
  readonly key: number;
  readonly hooks: PsbStreamCaptureHooks;
  readonly active: boolean;
  readonly workspaceId?: string | null;
}

export interface PsbStreamCaptureController {
  setActive(input: SetPsbStreamCaptureActiveInput): void;
  isActive(key: number): boolean;
  activeKeys(): number[];
  dispose(): void;
}

function combo(
  code: string,
  modifiers: Partial<Pick<AppShortcutCombo, 'meta' | 'ctrl' | 'alt' | 'shift'>> = {},
): AppShortcutCombo {
  return { code, meta: false, ctrl: false, alt: false, shift: false, ...modifiers };
}

function modCombo(
  code: string,
  platform: string,
  extra: Partial<Pick<AppShortcutCombo, 'meta' | 'ctrl' | 'alt' | 'shift'>> = {},
): AppShortcutCombo {
  return platform === 'darwin'
    ? combo(code, { ...extra, meta: true })
    : combo(code, { ...extra, ctrl: true });
}

export function psbStreamCaptureExtraHostCombos(platform: string): AppShortcutCombo[] {
  return [modCombo('KeyR', platform, { shift: true })];
}

export function psbStreamCaptureShouldSuppressInput(
  input: PsbStreamCaptureInput,
  hostCombos: readonly AppShortcutCombo[],
  platform: string,
): boolean {
  if (input.type !== 'keyDown' && input.type !== 'keyUp') return false;
  if (psbStreamCaptureIsPassthroughInput(input, platform)) return false;
  const matches = (combos: readonly AppShortcutCombo[]): boolean =>
    combos.some((candidate) => matchesElectronInput(input, candidate));
  return matches(hostCombos) || matches(psbStreamCaptureExtraHostCombos(platform));
}

export function createPsbStreamCaptureController(
  deps: PsbStreamCaptureDeps,
): PsbStreamCaptureController {
  const platform = deps.platform ?? process.platform;
  const entries = new Map<number, CaptureEntry>();

  function release(key: number): void {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    for (const dispose of entry.disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
      }
    }
    try {
      entry.hooks.setIgnoreMenuShortcuts(false);
    } catch {
    }
    deps.log?.debug('psb stream capture released', { key, workspaceId: entry.workspaceId });
  }

  function activate(input: SetPsbStreamCaptureActiveInput): void {
    const { key, hooks } = input;
    if (entries.has(key)) {
      return;
    }
    const entry: CaptureEntry = {
      hooks,
      workspaceId: input.workspaceId ?? null,
      disposers: [],
    };
    entries.set(key, entry);
    try {
      entry.disposers.push(
        hooks.installInputGuard((eventInput) =>
          psbStreamCaptureShouldSuppressInput(eventInput, deps.collectHostCombos(), platform),
        ),
      );
      entry.disposers.push(hooks.onSenderReset(() => release(key)));
      entry.disposers.push(hooks.onWindowInactive(() => release(key)));
      hooks.setIgnoreMenuShortcuts(true);
    } catch (error) {
      release(key);
      deps.log?.debug('psb stream capture activation failed', {
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    deps.log?.debug('psb stream capture activated', {
      key,
      workspaceId: entry.workspaceId,
    });
  }

  return {
    setActive(input) {
      if (input.active) activate(input);
      else release(input.key);
    },
    isActive: (key) => entries.has(key),
    activeKeys: () => [...entries.keys()],
    dispose() {
      for (const key of [...entries.keys()]) release(key);
    },
  };
}
