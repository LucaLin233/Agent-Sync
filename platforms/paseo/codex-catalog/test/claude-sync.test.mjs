// Claude model sync: drift, write recovery and concurrent applies — offline only.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, runSync } from '../claude-models-sync.mjs';
import {
  cleanupTempDirs, completeUpstream, fetchStub, paseoConfig, readStub,
  tempDir, writeTarget,
} from './claude-sync-helpers.mjs';

// Synthetic deployment trust source for remote-fetch paths in this test process.
process.env.CLAUDE_SYNC_TRUSTED_URL = 'https://models.example.invalid/v1/models';

after(() => cleanupTempDirs());

test('drift before backup and drift after backup both abort without touching target', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };

  // Drift after the upstream fetch (detected by drift check #1).
  const { impl: impl1 } = fetchStub({ payload: completeUpstream });
  let mutated1 = false;
  const outcome1 = await runSync({
    syncConfig, apply: true,
    fetchImpl: async (...args) => {
      if (!mutated1) {
        mutated1 = true;
        const doc = JSON.parse(readFileSync(target, 'utf8'));
        doc.externalWriter = 1;
        writeFileSync(target, JSON.stringify(doc, null, 2) + '\n');
      }
      return impl1(...args);
    },
    read: readStub(),
    write: atomicWrite,
  });
  assert.equal(outcome1.ok, false);
  assert.equal(outcome1.reason, 'target_drift');
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).externalWriter, 1);
  assert.equal(existsSync(`${target}.bak`), false);

  // Drift between backup write and target replacement (drift check #2).
  const target2 = writeTarget(dir, paseoConfig(), 'paseo2.json');
  const { impl: impl2 } = fetchStub({ payload: completeUpstream });
  const writes = [];
  const outcome2 = await runSync({
    syncConfig: { ...syncConfig, target: target2 }, apply: true, fetchImpl: impl2,
    read: readStub(),
    write: (path, text, mode) => {
      writes.push(path);
      atomicWrite(path, text, mode);
      if (path === `${target2}.bak`) {
        const doc = JSON.parse(readFileSync(target2, 'utf8'));
        doc.externalWriter = 2;
        writeFileSync(target2, JSON.stringify(doc, null, 2) + '\n');
      }
    },
  });
  assert.equal(outcome2.ok, false);
  assert.equal(outcome2.reason, 'target_drift');
  assert.equal(outcome2.backupWritten, true);
  assert.deepEqual(writes, [`${target2}.bak`]);
  assert.equal(JSON.parse(readFileSync(target2, 'utf8')).externalWriter, 2);
  assert.equal(existsSync(`${target2}.lock`), false);
});

test('write failure recovery only reverts own bytes and never overwrites another writer', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const { impl } = fetchStub({ payload: completeUpstream });
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };

  // Case 1: write throws before touching target; target stays original, no restore needed.
  const failBefore = await runSync({
    syncConfig, apply: true, fetchImpl: impl, read: readStub(),
    write: (path, text, mode) => {
      if (path === target) throw new Error('disk full');
      return atomicWrite(path, text, mode);
    },
  });
  assert.equal(failBefore.ok, false);
  assert.equal(failBefore.reason, 'write_failed');
  assert.equal(failBefore.targetState, 'original');
  assert.equal(failBefore.restored, false);
  assert.deepEqual(readFileSync(target), original);

  // Case 2: write wrote our bytes but threw, then another writer replaced target;
  // recovery must not overwrite the other writer's content.
  const failThenOther = await runSync({
    syncConfig, apply: true, fetchImpl: impl, read: readStub(),
    write: (path, text, mode) => {
      if (path === target) {
        atomicWrite(path, text, mode);
        const doc = JSON.parse(readFileSync(target, 'utf8'));
        doc.otherWriter = true;
        writeFileSync(target, JSON.stringify(doc, null, 2) + '\n');
        throw new Error('rename race');
      }
      return atomicWrite(path, text, mode);
    },
  });
  assert.equal(failThenOther.ok, false);
  assert.equal(failThenOther.reason, 'write_failed');
  assert.equal(failThenOther.targetState, 'diverged');
  assert.equal(failThenOther.restored, false);
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).otherWriter, true);

  // Case 3: write wrote our bytes and then failed; nobody else changed it, so
  // recovery restores original bytes and reports that after read-back.
  writeFileSync(target, original);
  const writes = [];
  let failOnce = true;
  const ownOnly = await runSync({
    syncConfig, apply: true, fetchImpl: impl, read: readStub(),
    write: (path, text, mode) => {
      writes.push(path);
      atomicWrite(path, text, mode);
      if (path === target && failOnce) {
        failOnce = false;
        throw new Error('post-write hook failed');
      }
    },
  });
  assert.equal(ownOnly.ok, false);
  assert.equal(ownOnly.targetState, 'restored');
  assert.equal(ownOnly.restored, true);
  assert.deepEqual(readFileSync(target), original);
  assert.deepEqual(writes.filter((p) => p === target).length, 2); // write + revert
});

test('post-write read-back mismatch reports drift and never overwrites the concurrent writer', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const { impl } = fetchStub({ payload: completeUpstream });
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  let reads = 0;
  const outcome = await runSync({
    syncConfig, apply: true, fetchImpl: impl,
    write: (path, text, mode) => {
      atomicWrite(path, text, mode);
      if (path === target) {
        // A different writer changes the target right after our rename.
        const doc = JSON.parse(readFileSync(target, 'utf8'));
        doc.racedWriter = true;
        writeFileSync(target, JSON.stringify(doc, null, 2) + '\n');
      }
    },
    read: (path) => {
      reads += 1;
      return readStub()(path);
    },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'target_drift');
  assert.equal(outcome.targetState, 'diverged');
  assert.equal(outcome.restored, false);
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).racedWriter, true);
  assert.equal(reads >= 3, true);
});

test('concurrent applies: one wins the lock, the other gets lock_busy and writes nothing', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const { impl } = fetchStub({ payload: completeUpstream, delayMs: 120 });
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  const [a, b] = await Promise.all([
    runSync({ syncConfig, apply: true, fetchImpl: impl }),
    runSync({ syncConfig, apply: true, fetchImpl: impl }),
  ]);
  const results = [a, b];
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(results.filter((r) => r.applied === true).length, 1);
  const busy = results.find((r) => !r.ok);
  assert.equal(busy.reason, 'lock_busy');
  assert.equal(existsSync(`${target}.lock`), false);
  assert.equal(readdirSync(dir).filter((f) => f.includes('.tmp-')).length, 0);
});
