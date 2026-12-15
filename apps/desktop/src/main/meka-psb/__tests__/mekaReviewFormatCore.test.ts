import { describe, expect, it } from 'vitest';
import { formatMekaReviewText } from '../mekaReviewFormatCore.js';

const input = {
  jiraKey: 'GAME-12', jiraTitle: '调整 | 启动。', submitSummary: '兼容 50%, key=a --- 修复',
  description: '改动一\n改动二', reviewers: ['a@example.test', 'b@example.test'],
};
const metadata = 'Meka-Meta: jira=GAME-12 | reviewers=a@example.test,b@example.test';
const metadataTail = ' ---';
const title = 'GAME-12 调整 | 启动。兼容 50%, key=a --- 修复';
const trailers = 'Meka-Jira: GAME-12\nMeka-Reviewers: a@example.test,b@example.test';

describe('Meka review formatting', () => {
  it('uses the same subject and multiline body for Perforce and the Git commit', () => {
    const review = formatMekaReviewText(input);
    expect(review.p4('author@example.test')).toBe(title + '\n\n' + input.description + '\n\n' + metadata + ' | author=author@example.test' + metadataTail);
    expect(review.git('author@example.test')).toEqual({
      title, commitMessage: title + '\n\n' + input.description + '\n\n' + trailers + '\nMeka-Author: author@example.test',
      description: '改动一 改动二 --- ' + metadata + ' | author=author@example.test' + metadataTail,
    });
  });

  it('shortens only the MR preview at a UTF-8 boundary and preserves the complete commit', () => {
    const body = '🎮'.repeat(1200) + '\n第二段';
    const result = formatMekaReviewText({ ...input, description: body }).git('author@example.test');
    const footer = metadata + ' | author=author@example.test' + metadataTail;
    const room = 1_000 - Buffer.byteLength(' --- ' + footer);
    expect(Buffer.byteLength(result.description)).toBeLessThanOrEqual(1_000);
    expect(result.description).toBe('🎮'.repeat(Math.floor(room / 4)) + ' --- ' + footer);
    expect(result.commitMessage).toBe(title + '\n\n' + body + '\n\n' + trailers + '\nMeka-Author: author@example.test');
  });

  it('keeps a footer at exactly 1000 bytes and rejects a larger footer before publication', () => {
    const emptyFooter = formatMekaReviewText({ ...input, description: '', reviewers: [] }).git().description;
    const size = 1_000 - Buffer.byteLength(emptyFooter);
    const full = formatMekaReviewText({ ...input, reviewers: ['x'.repeat(size)] }).git().description;
    expect(Buffer.byteLength(full)).toBe(1_000);
    expect(full).toBe(emptyFooter.replace('reviewers= ---', 'reviewers=' + 'x'.repeat(size) + ' ---'));
    expect(() => formatMekaReviewText({ ...input, reviewers: ['x'.repeat(size + 1)] }).git()).toThrow(expect.objectContaining({
      details: expect.objectContaining({ code: 'MEKA_REVIEW_METADATA_TOO_LARGE', stage: 'preflight' }),
    }));
  });

  it('escapes metadata delimiters in identities and omits an empty author', () => {
    const text = formatMekaReviewText({ ...input, reviewers: ['a%|=,---@example.test'] });
    expect(text.p4('  ')).toContain('Meka-Meta: jira=GAME-12 | reviewers=a%25%7C%3D%2C%2D%2D%2D@example.test ---');
    expect(text.git('a%---@example.test').description).toContain(' | author=a%25%2D%2D%2D@example.test ---');
    expect(text.git('  ').description).not.toContain('author=');
    expect(text.git('  ').commitMessage).not.toContain('Meka-Author:');
  });
});
