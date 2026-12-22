import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { undo, history } from '@tiptap/pm/history';
import { JsxEmit, ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { discussionMentionNames, discussionMentionText, discussionPasteParagraphs, hasDiscussionAttachment, isDiscussionTextDraft } from '../discussionGroupComposer';

const schema = new Schema({ nodes: {
  doc: { content: 'paragraph+' },
  paragraph: { content: 'inline*' },
  text: { group: 'inline' },
  mentionChip: { inline: true, group: 'inline', atom: true },
  hardBreak: { inline: true, group: 'inline' },
} });
const paragraph = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : []);
const source = readFileSync(new URL('../ChatInput.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const viewSource = readFileSync(new URL('../../../features/cc-agent/CCAgentSessionView.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function evaluate<T>(code: string, bindings: Record<string, unknown>): T {
  return runInNewContext(transpileModule(code, {
    compilerOptions: { target: ScriptTarget.ES2022, jsx: JsxEmit.React },
  }).outputText, bindings) as T;
}

function createDispatch(onSend: () => Promise<boolean>, attached = false) {
  const start = source.indexOf('    async (deliveryMode:', source.indexOf('  const dispatchSend ='));
  const end = source.indexOf('      if (sessionModelLoading) return;', start);
  if (start <= 0 || end <= start) throw new Error('dispatchSend discussion branch not found');
  const owner = {};
  const doc = schema.node('doc', null, [paragraph('/plan'), paragraph('@AI hello')]);
  const isRestoringRef = { current: false };
  const clearContent = vi.fn(() => expect(isRestoringRef.current).toBe(true));
  const editor = { isDestroyed: false, state: { doc }, commands: { clearContent } };
  const storageKeyForDraftRef = { current: 'task' };
  const drafts = new Map([['task', { text: doc.toJSON(), attachments: attached ? ['file'] : [] }]]);
  const clearComposerDraft = vi.fn((key: string) => { drafts.delete(key); });
  const toast = { error: vi.fn() };
  const dispatch = evaluate<() => Promise<void>>(`(${source.slice(start, end)} })`, {
    editor, disabled: false, sendBlocked: false, sessionModelLoading: true, discussionGroupRef: { current: { executorRoleName: 'AI' } },
    sessionId: 'task', storageKey: 'task', storageKeyForDraftRef, queueEditingClientId: null,
    dispatchSendInFlightKeysRef: { current: new Set() }, latestAttachmentsRef: { current: attached ? ['file'] : [] },
    browserCommentsRef: { current: [] }, folderTransfers: { hasPending: false }, waitingForFoldersRef: { current: false },
    isDiscussionTextDraft, discussionTextOnlyRef: { current: 'Text only' }, toast,
    getDataOwnerGeneration: () => owner, isDataOwnerGenerationCurrent: (value: unknown) => value === owner,
    captureSendFocusForRestore: vi.fn(), setSendDispatchInFlight: vi.fn(), clearComposerTypingActivity: vi.fn(),
    draftSaveSchedulerRef: { current: { flush: vi.fn() } }, isRestoringRef, flushComposerDraft: vi.fn(),
    getComposerDraft: (key: string) => drafts.get(key), clearComposerDraft,
    onSend, sendModel: '', sendEffort: '', activePermissionMode: 'default', bindReviewAction: () => undefined,
    historyIndexRef: { current: 0 }, hydratedHistoryDocumentRef: { current: null }, draftRef: { current: null },
  });
  return { dispatch, clearContent, clearComposerDraft, toast, editor, drafts, storageKeyForDraftRef, isRestoringRef };
}

describe('team chat composer', () => {
  it('offers only the executor and members and replaces a typed mention with ordinary undoable text', () => {
    const group = { executorRoleName: 'AI', members: [{ id: '1', name: 'Lin' }, { id: '2', name: 'AI' }] };
    expect(discussionMentionNames(group, '')).toEqual(['AI', 'Lin']);
    expect(discussionMentionNames(group, 'a')).toEqual(['AI']);
    expect(discussionMentionNames(group, 'project')).toEqual([]);
    expect(discussionMentionText('AI', 'i')).toBe(' @AI ');
    expect(discussionMentionText('AI', ' ')).toBe('@AI ');
    const doc = schema.node('doc', null, [paragraph('Hi @A!')]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 6), plugins: [history()] });
    const completed = state.apply(state.tr.insertText(discussionMentionText('AI'), 4, state.selection.from));
    expect(completed.doc.textContent).toBe('Hi @AI !');
    expect(isDiscussionTextDraft(completed.doc, false)).toBe(true);
    const restore = vi.fn();
    expect(undo(completed, restore)).toBe(true);
    expect(completed.apply(restore.mock.calls[0][0]).doc.eq(doc)).toBe(true);
  });

  it('keeps slash commands and list prefixes as plain clipboard text and rejects attachments and chips', () => {
    const plain = schema.nodeFromJSON({ type: 'doc', content: discussionPasteParagraphs('/plan\r\n1. discussion\n') });
    expect(plain.textBetween(0, plain.content.size, '\n')).toBe('/plan\n1. discussion\n');
    expect(isDiscussionTextDraft(plain, false)).toBe(true);
    expect(isDiscussionTextDraft(plain, true)).toBe(false);
    const withChip = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('draft '), schema.node('mentionChip')])]);
    expect(isDiscussionTextDraft(withChip, false)).toBe(false);
    expect(withChip.firstChild?.lastChild?.type.name).toBe('mentionChip');
    const transfer = (types: string[], items: { kind: string }[] = []) => ({ types, items, files: [] }) as unknown as DataTransfer;
    expect(hasDiscussionAttachment(transfer(['Files']))).toBe(true);
    expect(hasDiscussionAttachment(transfer([], [{ kind: 'file' }]))).toBe(true);
    expect(hasDiscussionAttachment(transfer(['text/plain']))).toBe(false);
  });

  it.each([{ attached: false, accepted: true }, { attached: false, accepted: false }, { attached: true, accepted: false }])(
    'sends plain text before Agent model and command handling and preserves rejected drafts (%j)', async ({ attached, accepted }) => {
      const onSend = vi.fn(async () => accepted);
      const { dispatch, clearContent, clearComposerDraft, toast, isRestoringRef } = createDispatch(onSend, attached);
      await dispatch();
      if (attached) {
        expect(onSend).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledWith('Text only');
      } else {
        expect(onSend).toHaveBeenCalledExactlyOnceWith('/plan\n@AI hello', '', '', 'default', undefined, undefined,
          { expectedDiscussionMode: 'group' });
      }
      expect(clearContent).toHaveBeenCalledTimes(accepted ? 1 : 0);
      expect(clearComposerDraft.mock.calls).toEqual(accepted ? [['task']] : []);
      expect(isRestoringRef.current).toBe(false);
    },
  );

  it.each(['unchanged', 'edited', 'new attachment'] as const)('settles an accepted draft after switching sessions (%s)', async change => {
    const receipt = Promise.withResolvers<boolean>();
    const onSend = vi.fn(() => receipt.promise);
    const { dispatch, editor, storageKeyForDraftRef, drafts, clearContent, clearComposerDraft } = createDispatch(onSend);
    const sending = dispatch();
    expect(onSend).toHaveBeenCalledOnce();
    storageKeyForDraftRef.current = 'next';
    editor.state.doc = schema.node('doc', null, [paragraph('Next session draft')]);
    drafts.set('next', { text: editor.state.doc.toJSON(), attachments: [] });
    if (change === 'edited') drafts.set('task', { text: editor.state.doc.toJSON(), attachments: [] });
    if (change === 'new attachment') drafts.get('task')!.attachments.push('new-file');
    receipt.resolve(true);
    await sending;
    expect(clearContent).not.toHaveBeenCalled();
    expect(drafts.get('next')?.text).toEqual(editor.state.doc.toJSON());
    expect(clearComposerDraft.mock.calls).toEqual(change === 'unchanged' ? [['task']] : []);
  });

  it.each([
    [{ kind: 'human_chat', messageId: 'row' }, true],
    [{ kind: 'queued', clientId: 'input' }, true],
    [{ kind: 'queued', clientId: 'other' }, false],
    [{ kind: 'mode_mismatch', mode: 'agent' }, false],
  ] as const)('reports only a valid receipt to the composer after navigation (%j)', async (receipt, accepted) => {
    const start = viewSource.indexOf("      if (sessionId && discussionBridge && discussion === 'group') {");
    const end = viewSource.indexOf("      const deliveryMode = opts?.deliveryMode ?? 'queue';", start);
    if (start <= 0 || end <= start) throw new Error('sessionDiscussion group send branch not found');
    let current = true;
    const requestFollowLatest = vi.fn();
    const refreshDiscussion = vi.fn();
    const onInputCreated = vi.fn();
    const onDeferredAccepted = vi.fn();
    const send = evaluate<() => Promise<boolean>>(`(async () => { ${viewSource.slice(start, end)} })`, {
      sessionId: 'task', discussion: 'group', discussionScope: {}, discussionDeviceId: undefined,
      discussionBridge: { post: async () => { current = false; return receipt; } },
      discussionCurrent: () => current, getDiscussionMode: () => 'group',
      collabSendState: { current: { dualCollab: false, groupChannel: false, localSingleMode: undefined, aiCollabReadOnly: false } },
      composerLocalMode: undefined, groupChannel: false, showDiscussionRetry: vi.fn(),
      message: '@AI hello', files: [], mentions: [],
      opts: { expectedDiscussionMode: 'group', firstMessageIdentity: { clientId: 'input' }, onInputCreated, onDeferredAccepted },
      requestFollowLatest, refreshDiscussion,
    });
    await expect(send()).resolves.toBe(accepted);
    expect(requestFollowLatest).not.toHaveBeenCalled();
    expect(refreshDiscussion).not.toHaveBeenCalled();
    expect(onInputCreated).not.toHaveBeenCalled();
    expect(onDeferredAccepted).not.toHaveBeenCalled();
  });

  it.each(['file', 'directory', 'mention', 'session link', 'ghost media', 'attachment ticket'] as const)(
    'rejects %s drops on the outer team chat surface', kind => {
      const section = viewSource.indexOf("aria-label={t('ccAgent.layout.chatDropAreaAria')}");
      const addFiles = vi.fn(), addFolderPath = vi.fn(), addFileMention = vi.fn();
      const attachGhostMediaToSession = vi.fn(), getDroppedFileItems = vi.fn();
      const toast = { error: vi.fn() };
      const dragCounterRef = { current: 0 };
      const setIsDragOver = vi.fn();
      const bindings = {
        discussionGroup: { executorRoleName: 'AI' }, t: (key: string) => key,
        i18n: { language: 'en' }, cindyMakeInputLocked: false, dragCounterRef, setIsDragOver,
        COMPOSER_MENTION_MIME: 'mention', SESSION_LINK_DROP_MIME: 'session link',
        isComposerAttachmentDrag: () => kind === 'attachment ticket',
        hasSplitGroupSessionType: () => false, isGlobalDropIntercepted: () => false, hasDiscussionAttachment,
        getGhostMediaHandoverFromDataTransfer: () => kind === 'ghost media' ? { uri: 'ghost' } : null,
        attachmentState: { addFiles, addFolderPath, addFileMention }, attachGhostMediaToSession, getDroppedFileItems,
        consumeComposerMentionDrop: vi.fn(() => true), toast,
      };
      const event = {
        dataTransfer: { types: kind === 'file' || kind === 'directory' ? ['Files'] : [kind], files: [], items: [], dropEffect: 'copy' },
        preventDefault: vi.fn(), stopPropagation: vi.fn(), nativeEvent: {},
      };
      for (const name of ['onDragEnter', 'onDragOver', 'onDrop']) {
        const tag = `${name}={`;
        const start = viewSource.indexOf(tag, section) + tag.length;
        const end = viewSource.indexOf('\n        }}', start);
        if (start <= section || end <= start) throw new Error(`drop handler ${name} not found`);
        evaluate<(value: typeof event) => void>(`(${viewSource.slice(start, end)} })`, bindings)(event);
      }
      expect(event.dataTransfer.dropEffect).toBe('none');
      expect(setIsDragOver.mock.calls).toEqual([[false]]);
      expect(dragCounterRef.current).toBe(0);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('sessionCollab.textOnly');
      expect(bindings.consumeComposerMentionDrop).not.toHaveBeenCalled();
      expect(getDroppedFileItems).not.toHaveBeenCalled();
      expect(attachGhostMediaToSession).not.toHaveBeenCalled();
      expect([addFiles.mock.calls.length, addFolderPath.mock.calls.length, addFileMention.mock.calls.length]).toEqual([0, 0, 0]);
    },
  );

  it('suppresses the inline composer plugin header and its portal in team chat', () => {
    const headerStart = source.indexOf('  const pluginHeader =');
    const headerEnd = source.indexOf('\n\n  const permissionControlsDisabled', headerStart);
    if (headerStart <= 0 || headerEnd <= headerStart) throw new Error('pluginHeader not found');
    const computePluginHeader = (isDiscussionGroup: boolean) => evaluate<unknown>(
      `(() => { ${source.slice(headerStart, headerEnd)} return pluginHeader; })()`,
      { isDiscussionGroup, pluginUiCandidates: { header: true }, remoteHostId: null, deviceLinkDeviceId: null, sessionId: 'task', PluginUiSlot: () => 'slot', React: { createElement: (type: unknown, props: unknown) => ({ type, props }) } },
    );
    expect(computePluginHeader(true)).toBeNull();
    expect(computePluginHeader(false)).toBeTruthy();

    const showStart = viewSource.indexOf('  const showComposerHeader =');
    const showEnd = viewSource.indexOf('\n  const composerCenter', showStart);
    if (showStart <= 0 || showEnd <= showStart) throw new Error('showComposerHeader not found');
    const computeShowHeader = (discussionGroup: unknown) => evaluate<boolean>(
      `(() => { ${viewSource.slice(showStart, showEnd)} return showComposerHeader; })()`,
      { discussionGroup, hasComposerHeader: true, session: { remoteHostId: null }, originDeviceId: null },
    );
    expect(computeShowHeader({ executorRoleName: 'AI' })).toBe(false);
    expect(computeShowHeader(null)).toBe(true);

    const targetTag = 'composerHeaderTarget={';
    const targetStart = viewSource.indexOf(targetTag) + targetTag.length;
    const targetEnd = viewSource.indexOf('}\n', targetStart);
    if (targetStart <= targetTag.length || targetEnd <= targetStart) throw new Error('composerHeaderTarget not found');
    const targetNode = {};
    const computeTarget = (discussionGroup: unknown, showComposerHeader: boolean) => evaluate<unknown>(
      `(${viewSource.slice(targetStart, targetEnd)})`,
      { discussionGroup, showComposerHeader, voiceModeOpen: false, voiceSurfaceAvailable: false, composerHeaderTarget: targetNode },
    );
    expect(computeTarget({ executorRoleName: 'AI' }, true)).toBeNull();
    expect(computeTarget(null, false)).toBeNull();
    expect(computeTarget(null, true)).toBe(targetNode);
  });
});
