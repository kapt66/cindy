import { describe, expect, it } from 'vitest';
import { formatMekaReviewText } from '../mekaReviewFormatCore.js';

const input = {
  jiraKey: 'GAME-12', jiraTitle: '调整 | 启动。', submitSummary: '兼容 50%, key=a --- 修复',
  description: '改动一\n改动二', reviewers: ['a@example.test', 'b@example.test'],
};
const metadata = 'Meka-Meta: jira=GAME-12 | reviewers=a@example.test,b@example.test';
const metadataTail = ' | jira_title=调整 %7C 启动。 | summary=兼容 50%25%2C key%3Da %2D%2D%2D 修复 ---';
const title = 'GAME-12 调整 | 启动。兼容 50%, key=a --- 修复';
const trailers = 'Meka-Jira: GAME-12\nMeka-Jira-Title: 调整 | 启动。\nMeka-Summary: 兼容 50%, key=a --- 修复\nMeka-Reviewers: a@example.test,b@example.test';

describe('Meka review formatting', () => {
  it('uses the same subject and multiline body for Perforce and the Git commit', () => {
    const review = formatMekaReviewText(input);
    expect(review.p4('author@example.test')).toBe(title + '\n\n' + input.description + '\n\n' + metadata + ' | author=author@example.test' + metadataTail);
    expect(review.git()).toEqual({ title, commitMessage: title + '\n\n' + input.description + '\n\n' + trailers,
      description: '改动一 改动二 --- ' + metadata + metadataTail });
  });

  it('shortens only the MR preview at a UTF-8 boundary and preserves the complete commit', () => {
    const body = '🎮'.repeat(1200) + '\n第二段';
    const result = formatMekaReviewText({ ...input, description: body }).git();
    const footer = metadata + metadataTail;
    const room = 1_000 - Buffer.byteLength(' --- ' + footer);
    expect(Buffer.byteLength(result.description)).toBeLessThanOrEqual(1_000);
    expect(result.description).toBe('🎮'.repeat(Math.floor(room / 4)) + ' --- ' + footer);
    expect(result.commitMessage).toBe(title + '\n\n' + body + '\n\n' + trailers);
  });

  it('keeps a footer at exactly 1000 bytes and rejects a larger footer before publication', () => {
    const emptyFooter = formatMekaReviewText({ ...input, description: '', submitSummary: '' }).git().description;
    const size = 1_000 - Buffer.byteLength(emptyFooter);
    const full = formatMekaReviewText({ ...input, submitSummary: 'x'.repeat(size) }).git().description;
    expect(Buffer.byteLength(full)).toBe(1_000);
    expect(full).toBe(emptyFooter.replace('summary= ---', 'summary=' + 'x'.repeat(size) + ' ---'));
    expect(() => formatMekaReviewText({ ...input, submitSummary: 'x'.repeat(size + 1) }).git()).toThrow(expect.objectContaining({
      details: expect.objectContaining({ code: 'MEKA_REVIEW_METADATA_TOO_LARGE', stage: 'preflight' }),
    }));
  });
});
