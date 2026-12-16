import { expect, it } from 'vitest';
import { MEKA_REVIEW_OPEN_STAGES, MEKA_REVIEW_TERMINAL_STAGES } from '../meka-review-submit.js';

it('matches the PSB v1 open and terminal stages exactly', () => {
  expect(MEKA_REVIEW_OPEN_STAGES).toEqual([
    'submitted',
    'pending_local_check',
    'local_checking',
    'local_fixing',
    'local_check_failed',
    'local_check_passed',
    'waiting_related_submissions',
    'merge_reviewing',
    'merge_review_failed',
    'merge_review_passed',
    'program_intervention',
    'auto_submitting',
    'merge_failed',
    'collecting',
    'organizing_cl',
    'paused_local_limit',
    'remote_reviewing',
    'gate_checking',
    'remote_fixing',
    'paused_remote_manual',
    'waiting_human_approval',
    'outcome_unknown',
    'local_cleaning',
    'paused_cleanup_blocked',
    'joint_reviewing',
    'joint_review_failed',
    'joint_review_passed',
  ]);
  expect(MEKA_REVIEW_TERMINAL_STAGES).toEqual(['completed', 'cancelled']);
});
