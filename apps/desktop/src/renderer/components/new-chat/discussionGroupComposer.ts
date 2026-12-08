import type { Node } from '@tiptap/pm/model';

export interface DiscussionGroupComposer {
  readonly executorRoleName: string;
  readonly members?: readonly { id: string; name: string }[];
}

export function discussionMentionText(name: string, preceding = ''): string {
  return `${preceding && !/\s/.test(preceding) ? ' ' : ''}@${name} `;
}

export function discussionMentionNames(group: DiscussionGroupComposer, query: string): string[] {
  const prefix = query.toLocaleLowerCase();
  return [...new Set([group.executorRoleName, ...(group.members?.map(member => member.name) ?? [])])]
    .filter(name => name && name.toLocaleLowerCase().startsWith(prefix));
}

export function discussionPasteParagraphs(text: string) {
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => ({
    type: 'paragraph',
    content: line ? [{ type: 'text', text: line }] : [],
  }));
}

export function isDiscussionTextDraft(doc: Node, hasAttachments: boolean): boolean {
  if (hasAttachments) return false;
  let textOnly = true;
  doc.descendants(node => {
    if (!node.isText && node.type.name !== 'paragraph' && node.type.name !== 'hardBreak') textOnly = false;
    return textOnly;
  });
  return textOnly;
}

export function hasDiscussionAttachment(data: Pick<DataTransfer, 'files' | 'items' | 'types'> | null): boolean {
  return Boolean(data && (data.files.length || data.types.includes('Files') || Array.from(data.items).some(item => item.kind === 'file')));
}
