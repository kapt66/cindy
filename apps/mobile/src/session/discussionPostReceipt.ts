import AsyncStorage from '@react-native-async-storage/async-storage';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { composerDocumentProjectedText, normalizeComposerDocument, type ComposerDocument } from './composerDocument';

type DiscussionScope = { accountKey: string; deviceId: string; sessionId: string };

export function discussionPostReceiptKey(scope: DiscussionScope, payload: { document: ComposerDocument } | { standaloneText: string }): string {
  const snapshot = 'document' in payload
    ? ['document', normalizeComposerDocument(payload.document)]
    : ['standalone', payload.standaloneText];
  const identity = JSON.stringify([scope.accountKey, scope.deviceId, scope.sessionId, snapshot]);
  return 'discussion-post:v2:' + bytesToHex(sha256(identity));
}

export function legacyDiscussionPostReceiptKey(scope: DiscussionScope, document: ComposerDocument, hasExtras: boolean): string | null {
  if (hasExtras || document.nodes.some(node => node.type !== 'text' || node.slashCommand)) return null;
  const text = composerDocumentProjectedText(document).trim();
  if (!text) return null;
  const identity = JSON.stringify([scope.accountKey, scope.deviceId, scope.sessionId, text]);
  return 'discussion-post:' + bytesToHex(sha256(identity));
}

type DiscussionPostReceipt = { clientId: string; status: 'pending' | 'confirmed' };

async function readReceipt(key: string): Promise<DiscussionPostReceipt | null> {
  const stored = await AsyncStorage.getItem(key);
  if (stored === null) return null;
  if (!stored.startsWith('{')) return { clientId: stored, status: 'pending' };
  const receipt = JSON.parse(stored) as Partial<DiscussionPostReceipt>;
  if (typeof receipt.clientId !== 'string' || (receipt.status !== 'pending' && receipt.status !== 'confirmed')) {
    throw new Error('Invalid discussion receipt');
  }
  return { clientId: receipt.clientId, status: receipt.status };
}

function writeReceipt(key: string, receipt: DiscussionPostReceipt): Promise<void> {
  return AsyncStorage.setItem(key, JSON.stringify(receipt));
}

export async function confirmDiscussionPost(
  key: string,
  readRows: (clientId: string) => Promise<readonly { clientId: string; role: string }[]>,
): Promise<'none' | 'unknown' | 'confirmed'> {
  const receipt = await readReceipt(key);
  if (!receipt) return 'none';
  if (receipt.status === 'confirmed') return 'confirmed';
  const { clientId } = receipt;
  const rows = await readRows(clientId).catch(() => []);
  if (!rows.some(row => row.clientId === clientId && (row.role === 'human_chat' || row.role === 'user'))) return 'unknown';
  await writeReceipt(key, { clientId, status: 'confirmed' });
  return 'confirmed';
}

export async function completeDiscussionPost(key: string, clearDraft: () => Promise<void>): Promise<boolean> {
  const receipt = await readReceipt(key);
  if (receipt?.status !== 'confirmed') return false;
  await clearDraft();
  await AsyncStorage.removeItem(key);
  return true;
}

export async function sendDiscussionPost(
  key: string, clientId: string, post: (onNotSent: () => void) => Promise<void>,
): Promise<{ kind: 'accepted' } | { kind: 'not-sent'; error: unknown } | { kind: 'unknown' }> {
  // A crash or a lost reply leaves enough information to reconcile by the original ID.
  await writeReceipt(key, { clientId, status: 'pending' });
  let notSent = false;
  try {
    await post(() => { notSent = true; });
  } catch (error) {
    if (!notSent) return { kind: 'unknown' };
    await AsyncStorage.removeItem(key);
    return { kind: 'not-sent', error };
  }
  await writeReceipt(key, { clientId, status: 'confirmed' });
  return { kind: 'accepted' };
}
