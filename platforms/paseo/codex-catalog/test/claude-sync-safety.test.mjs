// Claude model sync: size bounds, stale-lock contention and lossless numbers.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSync } from '../claude-models-sync.mjs';
import {
  cleanupTempDirs, completeUpstream, fetchStub, paseoConfig, runCli, tempDir,
  writeSyncEnv, writeTarget,
} from './claude-sync-helpers.mjs';

// Synthetic deployment trust source for remote-fetch paths in this test process.
process.env.CLAUDE_SYNC_TRUSTED_URL = 'https://models.example.invalid/v1/models';

after(() => cleanupTempDirs());

const MAX_BYTES = 4 * 1024 * 1024;
const syncConfigFor = (target) => ({
  target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models',
});

function sizedDocuments(padCount) {
  const doc = JSON.parse(JSON.stringify(paseoConfig()));
  doc.compactPad = new Array(padCount).fill(1);
  doc.tail = '';
  // Reconstruct the exact document the sync will produce: the same two new
  // upstream rows appended at the end of the model list.
  const next = JSON.parse(JSON.stringify(doc));
  next.agents.providers['claude-cchp'].models.push(
    { id: 'claude-new-model', label: 'New Model' },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
  );
  return { doc, next };
}

test('R1: final output bytes at 4 MiB are accepted and one byte over is rejected before backup', async () => {
  // A compact target whose pretty-printed output expands past 4 MiB. Use an
  // array so compact size stays well under the limit while 2-space indentation
  // makes the candidate output large enough to cross the read-back boundary.
  const { doc: doc0, next: next0 } = sizedDocuments(500000);
  const baseLen = Buffer.byteLength(JSON.stringify(next0, null, 2) + '\n', 'utf8');
  assert.ok(baseLen < MAX_BYTES);
  const tailLen = MAX_BYTES - baseLen;
  assert.ok(tailLen > 0);
  const exact = { ...doc0, tail: 'x'.repeat(tailLen) };
  const exactNext = { ...next0, tail: 'x'.repeat(tailLen) };
  assert.equal(Buffer.byteLength(JSON.stringify(exactNext, null, 2) + '\n', 'utf8'), MAX_BYTES);

  // Boundary: exactly 4 MiB output is written, read back and backed up.
  const dir1 = tempDir();
  const target1 = join(dir1, 'exact.json');
  writeFileSync(target1, JSON.stringify(exact));
  assert.ok(statSync(target1).size < MAX_BYTES);
  const original1 = readFileSync(target1);
  const stub1 = fetchStub({ payload: completeUpstream });
  const atLimit = await runSync({ syncConfig: syncConfigFor(target1), apply: true, fetchImpl: stub1.impl });
  assert.equal(atLimit.ok, true, JSON.stringify(atLimit));
  assert.equal(atLimit.applied, true);
  assert.equal(statSync(target1).size, MAX_BYTES);
  assert.equal(existsSync(`${target1}.bak`), true);
  assert.deepEqual(readFileSync(`${target1}.bak`), original1);

  // One byte over: rejected before backup, target and directory stay untouched.
  const dir2 = tempDir();
  const target2 = join(dir2, 'over.json');
  const over = { ...doc0, tail: 'x'.repeat(tailLen + 1) };
  writeFileSync(target2, JSON.stringify(over));
  assert.ok(statSync(target2).size < MAX_BYTES);
  const original2 = readFileSync(target2);
  const stub2 = fetchStub({ payload: completeUpstream });
  const overLimit = await runSync({ syncConfig: syncConfigFor(target2), apply: true, fetchImpl: stub2.impl });
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.reason, 'target_too_large');
  assert.equal(overLimit.backupWritten, undefined);
  assert.deepEqual(readFileSync(target2), original2);
  assert.equal(existsSync(`${target2}.bak`), false);
  assert.equal(existsSync(`${target2}.lock`), false);
});

test('R1: pretty-print expansion from a compact input is bounded; oversize backup restore rejected', async () => {
  const dir = tempDir();
  const target = join(dir, 'expanded.json');
  const { doc, next } = sizedDocuments(600000);
  writeFileSync(target, JSON.stringify(doc));
  const compactSize = statSync(target).size;
  assert.ok(compactSize < MAX_BYTES);
  const original = readFileSync(target);
  const prettySize = Buffer.byteLength(JSON.stringify(next, null, 2) + '\n', 'utf8');
  assert.ok(prettySize > MAX_BYTES);
  const stub = fetchStub({ payload: completeUpstream });
  const outcome = await runSync({ syncConfig: syncConfigFor(target), apply: true, fetchImpl: stub.impl });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'target_too_large');
  assert.deepEqual(readFileSync(target), original);
  assert.equal(existsSync(`${target}.bak`), false);

  // A backup that grew over 4 MiB must be refused by restore before any write.
  const bigBackup = Buffer.concat([Buffer.from(' '.repeat(MAX_BYTES)), Buffer.from('{}')]);
  writeFileSync(`${target}.bak`, bigBackup);
  const restored = await runSync({ syncConfig: syncConfigFor(target), restore: true });
  assert.equal(restored.ok, false);
  assert.equal(restored.reason, 'backup_too_large');
  assert.deepEqual(readFileSync(target), original);
  assert.equal(existsSync(`${target}.lock`), false);
});

test('R2: two independent processes racing on one stale lock both get busy and write nothing', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncPath = writeSyncEnv(dir, { target });
  const staleLock = JSON.stringify({
    tool: 'claude-models-sync', pid: 999997, target, startedAt: new Date().toISOString(),
  });
  writeFileSync(`${target}.lock`, staleLock);

  const [a, b] = await Promise.all([
    runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']),
    runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']),
  ]);
  for (const outcome of [a, b]) {
    assert.equal(outcome.code, 1, `${outcome.stdout}${outcome.stderr}`);
    assert.equal(JSON.parse(outcome.stdout).reason, 'lock_busy');
  }
  assert.equal(readFileSync(`${target}.lock`, 'utf8'), staleLock);
  assert.deepEqual(readFileSync(target), original);
  assert.equal(existsSync(`${target}.bak`), false);

  // Operator stops the scheduler, confirms exit and clears the stale lock.
  rmSync(`${target}.lock`);
  const single = await runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']);
  assert.equal(single.code, 0, single.stderr);
  assert.equal(JSON.parse(single.stdout).applied, true);
  assert.deepEqual(readFileSync(`${target}.bak`), original);
  assert.equal(existsSync(`${target}.lock`), false);
  const afterDoc = JSON.parse(readFileSync(target, 'utf8'));
  assert.equal(afterDoc.agents.providers['claude-cchp'].models.some((m) => m.id === 'claude-new-model'), true);
});

test('R6: target with non-round-tripping numbers is rejected before any write or echo', async () => {
  const numbers = [
    '9007199254740993',
    '1.234567890123456789012345',
    '1e400',
    '-9007199254740993',
    '1.0000000000000001',
  ];
  for (const literal of numbers) {
    const dir = tempDir();
    const target = join(dir, 'numbers.json');
    const base = JSON.stringify(paseoConfig());
    // Inject the literal into an unknown top-level field without JS rounding.
    const text = base.slice(0, -1) + `,"exactNumber":${literal}}\n`;
    writeFileSync(target, text);
    const original = readFileSync(target);
    const stub = fetchStub({ payload: completeUpstream });
    const outcome = await runSync({ syncConfig: syncConfigFor(target), apply: true, fetchImpl: stub.impl });
    assert.equal(outcome.ok, false, literal);
    assert.equal(outcome.reason, 'target_number_not_lossless', literal);
    assert.equal(stub.calls.length, 0, literal);
    assert.deepEqual(readFileSync(target), original, literal);
    assert.equal(existsSync(`${target}.bak`), false, literal);
    assert.equal(existsSync(`${target}.lock`), false, literal);
    assert.equal(JSON.stringify(outcome).includes(literal), false, literal);

    const syncPath = writeSyncEnv(dir, { target });
    const snapshot = join(dir, 'models.json');
    writeFileSync(snapshot, JSON.stringify(completeUpstream));
    const cli = await runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']);
    assert.equal(cli.code, 1, literal);
    assert.equal(JSON.parse(cli.stdout).reason, 'target_number_not_lossless', literal);
    assert.equal(cli.stdout.includes(literal), false, literal);
    assert.deepEqual(readFileSync(target), original, literal);
  }

  // Lossless numeric spellings are still accepted and written.
  const dir = tempDir();
  const target = join(dir, 'lossless.json');
  const doc = { ...paseoConfig(), int: 9007199254740991, zero: 0, frac: 0.5, exp: 1e3, negative: -42 };
  writeFileSync(target, JSON.stringify(doc, null, 2) + '\n');
  const stub = fetchStub({ payload: completeUpstream });
  const ok = await runSync({ syncConfig: syncConfigFor(target), apply: true, fetchImpl: stub.impl });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const written = JSON.stringify(JSON.parse(readFileSync(target, 'utf8')));
  for (const expected of ['"int":9007199254740991', '"zero":0', '"frac":0.5', '"exp":1000', '"negative":-42']) {
    assert.ok(written.includes(expected), expected);
  }
});
