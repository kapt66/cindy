import { formatMekaReviewTitle, mekaReviewSingleLine } from '../../shared/meka-review-submit.js';
import { SubmitError, toStructuredSubmitError } from '../../shared/meka-submit-error.js';

const p4MetadataLimit = 8_192;
const mrDescriptionLimit = 1_000;

type ReviewTextInput = {
  jiraKey: string;
  jiraTitle?: string;
  submitSummary?: string;
  description?: string;
  reviewers: readonly string[];
};

const encodeMetadata = (value: string) => value.replace(/---|[%|=,]/gu,
  token => token === '---' ? '%2D%2D%2D' : encodeURIComponent(token));

export function formatMekaReviewText(input: ReviewTextInput) {
  const jiraKey = mekaReviewSingleLine(input.jiraKey);
  const jiraTitle = mekaReviewSingleLine(input.jiraTitle);
  const summary = mekaReviewSingleLine(input.submitSummary);
  const reviewers = input.reviewers.map(mekaReviewSingleLine);
  const body = input.description?.trim().toWellFormed() ?? '';
  const title = formatMekaReviewTitle({ jiraKey, jiraTitle, submitSummary: summary, description: body });

  function metadata(limit: number, author?: string) {
    const line = 'Meka-Meta: jira=' + encodeMetadata(jiraKey) + ' | reviewers=' + reviewers.map(encodeMetadata).join(',') +
      (author === undefined ? '' : ' | author=' + encodeMetadata(mekaReviewSingleLine(author))) +
      ' | jira_title=' + encodeMetadata(jiraTitle) + ' | summary=' + encodeMetadata(summary) + ' ---';
    if (Buffer.byteLength(line) > limit) {
      throw new SubmitError(toStructuredSubmitError(undefined, {
        code: 'MEKA_REVIEW_METADATA_TOO_LARGE', layer: 'scope_policy', stage: 'preflight',
        summary: 'The Meka-Meta line exceeds the limit of ' + limit + ' UTF-8 bytes.',
        suggestedActions: ['Shorten the summary, select fewer reviewers, or check the Jira title length.'],
      }));
    }
    return line;
  }

  return {
    p4(author: string) {
      return [title, body, metadata(p4MetadataLimit, author)].join('\n\n');
    },
    git() {
      const footer = metadata(mrDescriptionLimit);
      const separator = ' --- ';
      const prefix = Buffer.from(mekaReviewSingleLine(body));
      const room = mrDescriptionLimit - Buffer.byteLength(footer + separator);
      let end = Math.min(prefix.length, Math.max(0, room));
      while (end > 0 && end < prefix.length && (prefix[end] & 0xc0) === 0x80) end--;
      const preview = prefix.subarray(0, end).toString('utf8').trimEnd();
      const trailers = [
        'Meka-Jira: ' + jiraKey,
        'Meka-Jira-Title: ' + jiraTitle,
        'Meka-Summary: ' + summary,
        'Meka-Reviewers: ' + reviewers.join(','),
      ].map(line => line.trimEnd()).join('\n');
      return { title, description: preview ? preview + separator + footer : footer,
        commitMessage: [title, body, trailers].filter(Boolean).join('\n\n') };
    },
  };
}
