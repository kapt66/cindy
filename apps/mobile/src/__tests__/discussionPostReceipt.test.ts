// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { completeDiscussionPost, confirmDiscussionPost, discussionPostReceiptKey, legacyDiscussionPostReceiptKey, sendDiscussionPost } from '../session/discussionPostReceipt';
import { appendComposerNode, composerDocumentsEqual, composerDocumentProjectedText, emptyComposerDocument, migrateLegacyComposerDraft, serializeComposerDocument, textComposerDocument, type ComposerDocument } from '../session/composerDocument';
import { createComposerDraftSource } from '../session/composerDraftSource';

const storage = vi.hoisted(() => new Map<string, string>());
const readItem = vi.hoisted(() => vi.fn(async (key: string) => storage.get(key) ?? null));
const writeDraft = vi.hoisted(() => vi.fn(async (entries: [string, string][]) => {
  for (const [key, value] of entries) storage.set(key, value);
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    async setItem(key: string, value: string) { storage.set(key, value); },
    getItem: readItem,
    async removeItem(key: string) { storage.delete(key); },
    async multiRemove(keys: string[]) { keys.forEach(key => storage.delete(key)); },
    async multiGet(keys: string[]) { return keys.map(key => [key, storage.get(key) ?? null]); },
    multiSet: writeDraft,
  },
}));

const scope = { accountKey: 'account', deviceId: 'peer', sessionId: 'task' };
const document = textComposerDocument('team update');
const key = discussionPostReceiptKey(scope, { document });
const legacyKey = legacyDiscussionPostReceiptKey(scope, document, false)!;
const quoted = appendComposerNode(document, { type: 'quote', quote: { text: 'added after send', sourcePath: 'src/a.ts' } });
beforeEach(() => { storage.clear(); readItem.mockClear(); });

describe('discussion delivery receipts', () => {
  it('retains a possibly-written request and reconciles the original ID after a mode change', async () => {
    expect(await sendDiscussionPost(key, 'original', async () => { throw new Error('ACK lost'); }))
      .toEqual({ kind: 'unknown' });
    const read = vi.fn(async (_id: string) => [{ clientId: 'different', role: 'human_chat' }]);
    expect(await confirmDiscussionPost(key, read)).toBe('unknown');
    expect(read).toHaveBeenCalledExactlyOnceWith('original');
    const findExact = vi.fn(async (_id: string) => [{ clientId: 'original', role: 'human_chat' }]);
    expect(await confirmDiscussionPost(key, findExact)).toBe('confirmed');
    expect(findExact).toHaveBeenCalledExactlyOnceWith('original');
    const skipLookup = vi.fn();
    expect(await confirmDiscussionPost(key, skipLookup)).toBe('confirmed');
    expect(skipLookup).not.toHaveBeenCalled();
    await completeDiscussionPost(key, async () => {});
    expect(await confirmDiscussionPost(key, vi.fn())).toBe('none');
  });

  it('releases the original draft when transport guarantees the request did not leave', async () => {
    const error = new Error('no write');
    expect(await sendDiscussionPost(key, 'original', async onNotSent => { onNotSent(); throw error; }))
      .toEqual({ kind: 'not-sent', error });
    const read = vi.fn();
    expect(await confirmDiscussionPost(key, read)).toBe('none');
    expect(read).not.toHaveBeenCalled();
  });

  it('ignores read failures and never shares a receipt across accounts', async () => {
    await sendDiscussionPost(key, 'original', async () => { throw new Error('ACK lost'); });
    expect(await confirmDiscussionPost(key, async () => { throw new Error('history not found'); })).toBe('unknown');
    expect(await confirmDiscussionPost(discussionPostReceiptKey({ ...scope, accountKey: 'other' }, { document }), vi.fn())).toBe('none');
  });

  it('reads a legacy raw client ID as a pending receipt', async () => {
    storage.set(legacyKey, 'legacy-id');
    const read = vi.fn(async () => [{ clientId: 'legacy-id', role: 'human_chat' }]);
    expect(await confirmDiscussionPost(legacyKey, read)).toBe('confirmed');
    expect(read).toHaveBeenCalledExactlyOnceWith('legacy-id');
    expect(JSON.parse(storage.get(legacyKey)!)).toEqual({ clientId: 'legacy-id', status: 'confirmed' });
    expect(legacyDiscussionPostReceiptKey(scope, document, true)).toBeNull();
    expect(legacyDiscussionPostReceiptKey(scope, quoted, false)).toBeNull();
  });

  it('keeps the complete document identity separate from standalone text and legacy receipts', () => {
    expect(composerDocumentProjectedText(quoted)).toBe(composerDocumentProjectedText(document));
    expect(discussionPostReceiptKey(scope, { document: quoted })).not.toBe(key);
    expect(discussionPostReceiptKey(scope, { standaloneText: 'team update' })).not.toBe(key);
    expect(legacyKey).not.toBe(key);
  });

  it('recovers a confirmed send after remount between confirmation and durable draft cleanup', async () => {
    const { textComposerDocument, emptyComposerDocument } = await import('../session/composerDocument');
    const before = textComposerDocument('team update');
    const after = emptyComposerDocument();
    const { __testing } = await import('../session/composerDraftStore');
    const documentKey = __testing.documentStorageKeyForSession(scope.sessionId);
    const textKey = __testing.storageKeyForSession(scope.sessionId);
    storage.set(documentKey, JSON.stringify(before));
    storage.set(textKey, 'team update');
    const post = vi.fn(async () => {});
    expect(await sendDiscussionPost(key, 'original', post)).toEqual({ kind: 'accepted' });
    expect(JSON.parse(storage.get(key)!)).toEqual({ clientId: 'original', status: 'confirmed' });

    // reset-modules: simulate remount with fresh receipt and draft store caches
    vi.resetModules();
    const reopened = await import('../session/discussionPostReceipt');
    const drafts = await import('../session/composerDraftStore');
    const read = vi.fn();
    expect(await reopened.confirmDiscussionPost(key, read)).toBe('confirmed');
    expect(read).not.toHaveBeenCalled();
    expect(await drafts.readComposerDocumentDraft(scope.sessionId)).toEqual(before);

    const clearDraft = () => drafts.reconcileCommittedComposerDraft(scope.sessionId, { before, after }, () => {});
    writeDraft.mockRejectedValueOnce(new Error('disk busy'));
    await expect(reopened.completeDiscussionPost(key, clearDraft)).rejects.toThrow('disk busy');
    expect(await drafts.readComposerDocumentDraft(scope.sessionId)).toEqual(before);
    expect(await reopened.confirmDiscussionPost(key, read)).toBe('confirmed');
    expect(await reopened.completeDiscussionPost(key, clearDraft)).toBe(true);
    expect(storage.get(documentKey)).toBe(JSON.stringify(after));
    expect(storage.get(textKey)).toBe('');
    expect(storage.has(key)).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
  });
});

const page = readFileSync('app/sessions/[sessionId].tsx', 'utf8').replace(/\r\n/g, '\n');
function pageSection(start: string, end: string): string {
  const from = page.indexOf(start);
  const to = page.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`Missing discussion page section from ${start} to ${end}`);
  return page.slice(from, to);
}
const usePageDraftSource = ts.transpileModule(`
  ${pageSection('function readImmediateComposerDraftScope(', 'const MemoizedSessionScreenContent =')}
  return function usePageDraft(deviceId: string, accountGeneration: number) {
    const auth = { accountGeneration };
    const { sessionId } = scope;
    const routeDraft = null;
    const deviceIdRef = useRef(deviceId);
    deviceIdRef.current = deviceId;
    const outboxSessionAliveRef = useRef(sessionId);
    const [sending, setSending] = useState(false);
    const sendInFlightRef = useRef(false);
    ${pageSection('const activeComposerDraftScopeKey =', 'const conversationShareSvgRef =')}
    const applyComposerDocument = useCallback((document: ComposerDocument) => {
      composerDocumentRef.current = document;
      composerDraftSource.setDocument(document);
    }, [composerDraftSource]);
    ${pageSection('const hydrationPendingUploadCountRef =', '  useEffect(() => {\n    if (!composerDraftHydrated')}
    ${pageSection('async function send(options:', '\n    return messageAccepted;')}
      return messageAccepted;
    }
    const edit = (document: ComposerDocument) => {
      applyComposerDocument(document);
      saveComposerDocumentDraft(sessionId, document);
    };
    return { ready: composerDraftHydrated, document: composerDocumentRef.current, send, edit };
  };
`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

async function mountDraft(initial: ComposerDocument, props = { deviceId: scope.deviceId, generation: 1 }) {
  // reset-modules: isolate per-test draft and quote store module caches
  vi.resetModules();
  const drafts = await import('../session/composerDraftStore');
  const quotes = await import('../session/chatQuoteStore');
  const documentKey = drafts.__testing.documentStorageKeyForSession(scope.sessionId);
  storage.set(documentKey, JSON.stringify(initial));
  storage.set(drafts.__testing.storageKeyForSession(scope.sessionId), composerDocumentProjectedText(initial));
  const post = vi.fn(async () => {});
  const setError = vi.fn();
  const bindings = {
    ...drafts, ...quotes, scope,
    useCallback, useEffect, useRef, useState, createComposerDraftSource,
    textComposerDocument, emptyComposerDocument, composerDocumentProjectedText, composerDocumentsEqual,
    migrateLegacyComposerDraft, appendComposerNode, serializeComposerDocument,
    completeDiscussionPost, confirmDiscussionPost, discussionPostReceiptKey, legacyDiscussionPostReceiptKey, sendDiscussionPost,
    getMobileAuthOwner: () => ({ accountKey: scope.accountKey }),
    isMobileAuthOwnerCurrent: () => true,
    isSharedTaskPeer: () => true,
    Platform: { OS: 'ios' },
    readRouteParam: () => undefined,
    params: {},
    boundByokNeedsReselection: false,
    setModelSheetOpen: vi.fn(),
    exitQuestionReading: vi.fn(),
    composerDraftEditedAt: () => undefined,
    readSyncedComposerDraft: async () => undefined,
    preserveRecoveredLocalDraft: vi.fn(),
    reconcileMobileOutboxDrafts: async () => {},
    attachments: [], attachmentsRef: { current: [] }, pendingUploads: [], getPendingUploadCount: () => 0,
    setError, formatRemoteError: String,
    messageEditSubmittingRef: { current: false }, voiceState: 'idle', messageEditingRef: { current: null },
    remoteSessionStore: { acquireSessionMessageWork: () => ({ release() {} }) },
    beginSendHandoff: () => undefined,
    getCurrentMobileOutboxRecords: () => [],
    voiceDictationScope: () => ({}), voiceDictationMarks: { has: () => false },
    composerInputRef: { current: { blur: vi.fn() } }, slashCommandsRef: { current: [] }, queueEditingRef: { current: null },
    canUseComposer: true, currentSession: { id: scope.sessionId },
    setComposerVoiceHoldArmed: vi.fn(), Keyboard: { dismiss: vi.fn() },
    hasPastePlaceholders: () => false,
    t: (key: string) => key, liveDiscussion: { current: { getRoute: () => 'group', post } },
    createOutboxClientId: () => 'new-message', requestMessageListFollowLatest: vi.fn(), requestSync: async () => {},
  };
  const usePageDraft: (deviceId: string, generation: number) => {
    ready: boolean;
    document: ComposerDocument;
    send(options?: { independentText?: string }): Promise<unknown>;
    edit(document: ComposerDocument): void;
  } = new Function(...Object.keys(bindings), usePageDraftSource)(...Object.values(bindings));
  const view = renderHook(({ deviceId, generation }) => usePageDraft(deviceId, generation), { initialProps: props });
  return { ...view, documentKey, post, setError };
}

function pauseReceiptRead(receiptKey: string) {
  let release!: () => void;
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const paused = new Promise<void>(resolve => { release = resolve; });
  let intercept = true;
  readItem.mockImplementation(async key => {
    const value = storage.get(key) ?? null;
    if (intercept && key === receiptKey) {
      intercept = false;
      started();
      await paused;
    }
    return value;
  });
  return { reading, release };
}

describe('discussion draft hydration', () => {
  it.each([key, legacyKey])('preserves a quote added to the same text before reopening (%s)', async receiptKey => {
    await sendDiscussionPost(receiptKey, 'sent', async () => {});
    const view = await mountDraft(quoted);
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    expect(view.result.current.document).toEqual(quoted);
    expect(storage.get(view.documentKey)).toBe(JSON.stringify(quoted));
    expect(storage.has(receiptKey)).toBe(true);
    await act(async () => { await view.result.current.send(); });
    expect(view.setError).toHaveBeenLastCalledWith('sharedTask.discussion.textOnly');
    expect(view.post).not.toHaveBeenCalled();
  });

  it.each([key, legacyKey])('clears only a matching confirmed draft on reopen (%s)', async receiptKey => {
    await sendDiscussionPost(receiptKey, 'sent', async () => {});
    const view = await mountDraft(document);
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    expect(view.result.current.document).toEqual(emptyComposerDocument());
    expect(storage.has(receiptKey)).toBe(false);
    expect(view.post).not.toHaveBeenCalled();
  });

  it('preserves a quote appended to the live draft while its plain post awaits ACK', async () => {
    const view = await mountDraft(document);
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    let accept!: () => void;
    view.post.mockImplementationOnce(() => new Promise<void>(resolve => { accept = resolve; }));
    let sent!: Promise<unknown>;
    await act(async () => { sent = view.result.current.send(); });
    expect(view.post).toHaveBeenCalledOnce();
    await act(async () => {
      view.result.current.edit(quoted);
      accept();
      await sent;
    });
    expect(view.result.current.document).toEqual(quoted);
    expect(storage.get(view.documentKey)).toBe(JSON.stringify(quoted));
    expect(storage.has(key)).toBe(false);
  });

  it('gates send during a same-session device switch and checks the new device receipt', async () => {
    const otherKey = discussionPostReceiptKey({ ...scope, deviceId: 'other' }, { document });
    await sendDiscussionPost(otherKey, 'other-sent', async () => {});
    const pending = pauseReceiptRead(key);
    const view = await mountDraft(document);
    await pending.reading;
    await view.result.current.send({ independentText: 'new update' });
    expect(view.post).not.toHaveBeenCalled();
    view.rerender({ deviceId: 'other', generation: 1 });
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    expect(view.result.current.document).toEqual(emptyComposerDocument());
    expect(storage.has(otherKey)).toBe(false);
    await act(async () => { pending.release(); });
    await act(async () => { await view.result.current.send({ independentText: 'new update' }); });
    expect(view.post).toHaveBeenCalledExactlyOnceWith('new-message', 'new update', expect.any(Function));
  });

  it.each([{ deviceId: 'other', generation: 1 }, { deviceId: scope.deviceId, generation: 2 }])(
    'fences stale hydration when returning to the same scope after %j', async intermediate => {
      await sendDiscussionPost(key, 'sent', async () => {});
      const pending = pauseReceiptRead(key);
      const view = await mountDraft(document);
      await pending.reading;
      storage.delete(key);
      view.rerender(intermediate);
      view.rerender({ deviceId: scope.deviceId, generation: 1 });
      await waitFor(() => expect(view.result.current.ready).toBe(true));
      await act(async () => { pending.release(); });
      expect(view.result.current.document).toEqual(document);
      expect(storage.get(view.documentKey)).toBe(JSON.stringify(document));
      await act(async () => { await view.result.current.send({ independentText: 'new update' }); });
      expect(view.post).toHaveBeenCalledExactlyOnceWith('new-message', 'new update', expect.any(Function));
    },
  );

  it('rejects a cached send callback after a same-session round trip to another device', async () => {
    const view = await mountDraft(document);
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    const sendFromFirstDeviceScope = view.result.current.send;
    view.rerender({ deviceId: 'other', generation: 1 });
    view.rerender({ deviceId: scope.deviceId, generation: 1 });
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    await act(async () => { await sendFromFirstDeviceScope({ independentText: 'stale' }); });
    expect(view.post).not.toHaveBeenCalled();
    await act(async () => { await view.result.current.send({ independentText: 'current' }); });
    expect(view.post).toHaveBeenCalledExactlyOnceWith('new-message', 'current', expect.any(Function));
  });
});
