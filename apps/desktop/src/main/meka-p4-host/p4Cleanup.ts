import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { detectDigestDrift, exclusiveType, type FileDigests } from './p4Guards.js';
import { containsPath, readBounded } from './p4WorkspaceFiles.js';
import { withPrivateReviewDirectory, type CleanupFile } from './p4ReviewJournal.js';
import { changeForm, createdChange, depotDigest, describeShelf, finishPostShelveRevert, opened, positive, reason, spec, type P4Record, type ReviewOperation, type ShelfRequest } from './p4AtomicRunner.js';

export interface CleanupRequest extends ShelfRequest { submittedChangelist: number; expectedDigests: FileDigests; backupDir?: string }
export interface CleanupResult {
  status: 'completed' | 'blocked'; submittedChangelist?: number; preservedFiles: string[];
  continuationCl?: number; backupDir?: string; recoveryId?: string; blocker?: { file: string; reason: string }[];
  shelfRetained?: true;
}
function hasLock(state: P4Record) {
  return state.otherLock !== undefined || state.unresolved !== undefined ||
    (exclusiveType(state.type ?? state.headType ?? '') && state.otherOpen !== undefined);
}
export async function cleanup(input: CleanupRequest, op: ReviewOperation): Promise<CleanupResult> {
  const { receipt, workspace, run, binding, signal, write, reconcile, save, writableRoots } = op;
  const submitted = binding.submitted;
  const shelf = receipt.shelf;
  const result: CleanupResult = { status: 'blocked', submittedChangelist: submitted?.changelist, preservedFiles: [], recoveryId: receipt.id };
  let activeFile = shelf?.files[0]?.path ?? '';
  const blockers: NonNullable<CleanupResult['blocker']> = [];
  const completed = () => ({ ...result, status: 'completed' as const, ...(receipt.shelfRetained ? { shelfRetained: true as const } : {}) });
  try {
    if (!submitted || !shelf || receipt.changelist !== positive(input.changelist) ||
        submitted.changelist !== positive(input.submittedChangelist) || submitted.shelfRevision !== shelf.version ||
        detectDigestDrift(shelf.digests, input.expectedDigests).length ||
        (receipt.submittedChangelist && receipt.submittedChangelist !== submitted.changelist)) {
      throw new Error('Missing or mismatched host review and submission receipts');
    }
    receipt.submittedChangelist = submitted.changelist;
    result.continuationCl = receipt.continuationCl;
    const existingBackups = receipt.backups?.at(-1)?.path;
    if (existingBackups) result.backupDir = path.dirname(existingBackups);
    if (receipt.finished) {
      result.preservedFiles = receipt.cleanup?.filter(f => f.nextAction).map(f => f.path) ?? [];
      return completed();
    }
    await save();
    if (receipt.pending?.step === 'dispose review shelf') throw new Error('Shelf disposal outcome requires server verification');
    const versions = binding.shelfVersions, serverVersion = shelf.serverVersion;
    async function verifyShelfVersion() {
      if (versions && serverVersion && serverVersion !== await versions.readVersion({ receipt, signal })) {
        throw new Error('Shelved version differs from review receipt');
      }
    }
    await verifyShelfVersion();
    await describeShelf(run, receipt, shelf);
    await verifyShelfVersion();
    await finishPostShelveRevert(op);
    const postRevert = receipt.postShelveRevert?.shelfRevision === shelf.version
      ? new Map(receipt.postShelveRevert.files.map(file => [file.path, file])) : new Map();
    const old = receipt.changelist!;
    const members = await opened(workspace, run, undefined, old);
    for (const member of members) {
      const original = shelf.files.find(f => f.path === member.path);
      if (member.action !== original?.action || member.movedFile !== original?.movedFile ||
          member.depotFile !== original?.depotFile || member.filetype !== original?.filetype) {
        blockers.push({ file: member.path, reason: 'Original changelist membership, action, or move pair changed' });
      }
    }
    const [change] = await run(['describe', '-s', String(submitted.changelist)]);
    if (change?.change !== String(submitted.changelist) || change.status !== 'submitted') throw new Error('Submitted changelist cannot be verified');

    const readState = async (plan: { path: string; depotFile: string }) => {
      const disk = await workspace.pathFor(plan.path);
      const [state] = await run(['fstat'], { argLines: [spec(disk)] });
      if (!state || state.depotFile !== plan.depotFile || state.clientFile !== disk || hasLock(state)) {
        throw new Error('File mapping changed, locked or unresolved');
      }
      return state;
    };
    async function saveBackup(file: string, digest: string) {
      const existing = receipt.backups?.find(entry => entry.file === file && entry.digest === digest);
      if (existing) {
        const directory = path.dirname(existing.path);
        const observed = await withPrivateReviewDirectory(directory, writableRoots, false, backups => backups.digest(path.basename(existing.path)));
        if (observed !== digest) throw new Error('Backup no longer matches local bytes');
        return existing.path;
      }
      let parent = op.backupRoot;
      if (input.backupDir) {
        const temp = await realpath(os.tmpdir());
        if (!path.isAbsolute(input.backupDir) || !containsPath(temp, input.backupDir) || await realpath(input.backupDir) !== input.backupDir ||
            containsPath(workspace.root, input.backupDir) || containsPath(input.backupDir, workspace.root)) throw new Error('Invalid backup directory');
        parent = path.join(input.backupDir, path.basename(op.backupRoot));
      }
      const name = randomUUID() + '-' + path.basename(file);
      await withPrivateReviewDirectory(parent, writableRoots, true, async backups => {
        await backups.write(name, async write => {
          const observed = await workspace.withFile(file, async (source, info) => {
            const sha = createHash('sha256');
            await readBounded(source, info, async bytes => {
              sha.update(bytes);
              await write(bytes);
            });
            return sha.digest('hex');
          });
          if (observed !== digest) throw new Error('File changed during backup');
        });
        await backups.sync();
      });
      const destination = path.join(parent, name);
      result.backupDir = parent;
      (receipt.backups ??= []).push({ file, digest, path: destination });
      await save();
      return destination;
    }

    const recorded = new Map(receipt.cleanup?.map(p => [p.path, p]));
    const plans: CleanupFile[] = [];
    for (const file of shelf.files) {
      activeFile = file.path;
      try {
        const { raw: digest, review } = await workspace.reviewDigests(file.path, file.filetype, shelf.digestFormat);
        const before = recorded.get(file.path);
        const expected = shelf.digests[file.path];
        const reverted = postRevert.get(file.path);
        const changed = (shelf.digestFormat ? review : digest) !== expected;
        const backup = !reverted && digest !== null && changed ? await saveBackup(file.path, digest) : undefined;
        const [revision] = await run(['files'], { argLines: [file.depotFile + '@=' + submitted.changelist] });
        if (revision?.depotFile !== file.depotFile || revision.change !== String(submitted.changelist) ||
            revision.action !== file.action || revision.type !== file.filetype) throw new Error('Submitted file identity or action differs from review');
        const deleted = revision.action.endsWith('delete');
        const filetype = shelf.digestFormat ? file.filetype : undefined;
        if ((deleted ? null : await depotDigest(run, file.depotFile + '@=' + submitted.changelist, filetype, shelf.digestFormat)) !== expected) {
          throw new Error('Submitted bytes differ from review snapshot');
        }
        const state = await readState(file), target = deleted ? 0 : positive(revision.rev), have = Number(state.haveRev ?? 0);
        if (!Number.isSafeInteger(have) || have < 0 || have > positive(revision.rev) || (before && ![before.have, before.target].includes(have))) {
          throw new Error('Client revision changed');
        }
        if (reverted) {
          if (state.action || state.movedFile || (have !== reverted.have && have !== target)) {
            throw new Error('File opened again or client revision changed after local revert');
          }
          const targetDigest = before?.syncAfterRevert ? before.syncAfterRevert.targetDigest
            : deleted ? null : await depotDigest(run, file.depotFile + '@=' + submitted.changelist);
          if (digest !== (have === target ? targetDigest : reverted.baselineDigest)) {
            throw new Error('Local bytes changed after revert; sync skipped to preserve the file');
          }
          const plan: CleanupFile = before ?? { path: file.path, depotFile: file.depotFile, originalAction: file.action, originalMovedFile: file.movedFile,
            have: reverted.have, target, digest: reverted.baselineDigest, syncAfterRevert: { targetDigest } };
          if (!plan.syncAfterRevert || plan.target !== target) throw new Error('Local revert cleanup plan changed');
          plans.push(plan);
          continue;
        }
        const retained = receipt.continuationCl && state.change === String(receipt.continuationCl);
        if (state.action && (retained ? state.action !== before?.nextAction : state.change !== String(old) || state.action !== file.action)) {
          throw new Error('File opened in another changelist or with another action');
        }
        if (!state.action && !before && have !== target) throw new Error('Missing proof of original file state');
        const nextAction = changed ? digest === null ? 'delete' : deleted ? 'add' : 'edit' : undefined;
        const plan: CleanupFile = before ?? { path: file.path, depotFile: file.depotFile, originalAction: file.action,
          originalMovedFile: file.movedFile, have, target, digest, nextAction, backup };
        if (plan.digest !== digest || plan.target !== target) {
          throw new Error('Local bytes or submitted revision changed during cleanup');
        }
        plans.push(plan);
        if (file.movedFile || file.action.startsWith('move/')) {
          blockers.push({ file: file.path, reason: 'P4 move pair requires manual reconciliation: ' + (file.movedFile ?? 'unknown pair') });
        }
      } catch (error) { blockers.push({ file: activeFile, reason: reason(error) }); }
    }
    if (plans.length === shelf.files.length) {
      receipt.cleanup = plans;
      await save();
    }
    if (blockers.length) return { ...result, blocker: blockers };

    const changed = plans.filter(p => p.nextAction);
    if (changed.length && !receipt.continuationCl) {
      await write('create continuation CL', ['change', '-i'], {
        apply: rows => { receipt.continuationCl = createdChange(rows); },
        stdin: changeForm(receipt.identity, 'Meka continuation for review CL ' + old),
      });
    }
    const next = receipt.continuationCl;
    result.continuationCl = next;
    async function continuationMembers(complete: boolean) {
      if (!next) return;
      const [form] = await run(['change', '-o', String(next)]);
      if (form?.Change !== String(next) || form.Client !== receipt.identity.client || form.User !== receipt.identity.owner || form.Status !== 'pending') {
        throw new Error('Continuation changelist ownership changed');
      }
      const files = await opened(workspace, run, undefined, next);
      if (files.some(f => !changed.some(p => p.path === f.path && p.nextAction === f.action && p.depotFile === f.depotFile) || f.movedFile) ||
          (complete && files.length !== changed.length)) throw new Error('Continuation changelist membership changed');
    }
    await continuationMembers(false);

    async function verifyBytes(plan: CleanupFile) {
      if (await workspace.digest(plan.path) !== plan.digest) throw new Error('Local bytes changed during cleanup');
    }
    async function verifySyncedRevert(plan: CleanupFile) {
      const state = await readState(plan);
      return !state.action && !state.movedFile && Number(state.haveRev ?? 0) === plan.target &&
        await workspace.digest(plan.path) === plan.syncAfterRevert!.targetDigest;
    }
    async function syncRevertedFile(plan: CleanupFile) {
      const step = 'sync reverted file ' + plan.path;
      const synced = () => verifySyncedRevert(plan);
      await reconcile(step, synced);
      if (receipt.pending?.step === step) throw new Error('Cannot verify outcome of ' + step);
      if (!await synced()) {
        if (plan.progress?.includes('synced')) throw new Error('Previously verified workspace state changed: ' + step);
        const name = spec(await workspace.pathFor(plan.path));
        await write(step, ['sync'], { argLines: [name + (plan.target ? '#' + plan.target : '#none')], beforeLaunch: async () => {
          const state = await readState(plan);
          if (state.action || state.movedFile || Number(state.haveRev ?? 0) !== plan.have) {
            throw new Error('Checkout state changed before syncing the reverted file');
          }
          await verifyBytes(plan);
        } });
        if (!await synced()) throw new Error('Unable to verify ' + step);
      }
      if (!plan.progress?.includes('synced')) {
        (plan.progress ??= []).push('synced');
        await save();
      }
    }
    async function processFile(plan: CleanupFile) {
      activeFile = plan.path;
      if (plan.syncAfterRevert) return syncRevertedFile(plan);
      await verifyBytes(plan);
      const state = () => readState(plan);
      const name = spec(await workspace.pathFor(plan.path));
      const reverted = () => state().then(s => !s.action || s.change === String(next));
      const synced = () => state().then(s => Number(s.haveRev ?? 0) === plan.target);
      const moved = () => state().then(s => s.change === String(next) && s.action === plan.nextAction && !s.movedFile);
      const issue = async (progress: NonNullable<CleanupFile['progress']>[number], verb: string, args: string[], fileSpec: string, verify: () => Promise<boolean>) => {
        const step = verb + ' ' + plan.path;
        await reconcile(step, verify);
        if (receipt.pending?.step === step) throw new Error('Cannot verify outcome of ' + step);
        if (!await verify()) {
          if (plan.progress?.includes(progress)) throw new Error('Previously verified workspace state changed: ' + step);
          await verifyBytes(plan);
          await write(step, args, { argLines: [fileSpec] });
        }
        if (!await verify()) throw new Error('Unable to verify ' + step);
        if (!plan.progress?.includes(progress)) {
          (plan.progress ??= []).push(progress);
          await save();
        }
      };
      const live = await state();
      if (live.action && live.change !== String(next) && (live.change !== String(old) || live.action !== plan.originalAction ||
          live.movedFile !== plan.originalMovedFile)) throw new Error('Original action or changelist changed');
      await issue('closed', 'close old checkout', ['revert', '-k', '-c', String(old)], name, reverted);
      await issue('synced', 'update have revision', ['sync', '-k'], name + (plan.target ? '#' + plan.target : '#none'), synced);
      if (plan.nextAction) {
        const disk = await workspace.pathFor(plan.path), action = plan.nextAction;
        const flags = action === 'add' ? (/[@#%]/.test(disk) ? ['-f'] : []) : ['-k'];
        await issue('preserved', 'open continuation', [action, ...flags, '-c', String(next)], action === 'add' ? disk : name, moved);
        result.preservedFiles.push(plan.path);
      }
      await verifyBytes(plan);
    }
    const pendingPlan = plans.find(p => ['close old checkout', 'update have revision', 'open continuation', 'sync reverted file']
      .some(step => receipt.pending?.step === step + ' ' + p.path));
    if (receipt.pending && !pendingPlan) throw new Error('Unresolved P4 command: ' + receipt.pending.step);
    if (pendingPlan) await processFile(pendingPlan);
    for (const plan of [...changed, ...plans.filter(p => !p.nextAction)]) if (plan !== pendingPlan) await processFile(plan);
    await continuationMembers(true);
    if ((await opened(workspace, run, undefined, old)).length) throw new Error('Old changelist is no longer empty');
    for (const plan of plans) {
      activeFile = plan.path;
      if (plan.syncAfterRevert) {
        if (!await verifySyncedRevert(plan)) throw new Error('Final reverted file state was not verified');
        continue;
      }
      await verifyBytes(plan);
      const state = await readState(plan);
      if (Number(state.haveRev ?? 0) !== plan.target || state.movedFile ||
          (plan.nextAction ? state.change !== String(next) || state.action !== plan.nextAction : !!state.action)) {
        throw new Error('Final workspace state was not verified');
      }
    }
    await describeShelf(run, receipt, shelf);
    if (!versions || !serverVersion) {
      receipt.shelfRetained = true;
      receipt.finished = true;
      await save();
      return completed();
    }
    await write('dispose review shelf', [], {
      apply: () => { receipt.finished = true; },
      atomic: () => versions.disposeAtomically({ receipt, expectedServerVersion: serverVersion, signal }),
    });
    return completed();
  } catch (error) {
    return { ...result, blocker: [{ file: activeFile, reason: reason(error) }] };
  }
}
