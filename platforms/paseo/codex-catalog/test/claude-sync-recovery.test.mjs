// Claude model sync: lock, drift, recovery, interruption and CLI parsing — offline only.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawn } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWrite, runSync, summarizeOutcome } from '../claude-models-sync.mjs';
import {
  SCRIPT, cleanupTempDirs, completeUpstream, fetchStub, readStub, runCli, sha,
  tempDir, writeSyncEnv, writeTarget,
} from './claude-sync-helpers.mjs';

// Synthetic deployment trust source for remote-fetch paths in this test process.
process.env.CLAUDE_SYNC_TRUSTED_URL = 'https://models.example.invalid/v1/models';

after(() => cleanupTempDirs());

test('a replacement lock belongs to the new writer and prevents applying', async () => {
  const target = writeTarget(tempDir());
  const original = readFileSync(target);
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  const lock = target + '.lock';
  const result = await runSync({ syncConfig, apply: true, fetchImpl: async () => {
    rmSync(lock);
    writeFileSync(lock, 'other writer');
    return Response.json(completeUpstream);
  } });
  assert.equal(result.reason, 'lock_lost');
  assert.equal(readFileSync(lock, 'utf8'), 'other writer');
  assert.deepEqual(readFileSync(target), original);
});

test('a temporary name collision leaves the existing file intact', (t) => {
  const dir = tempDir();
  t.mock.method(Date, 'now', () => 123);
  t.mock.method(Math, 'random', () => 0.5);
  const collision = join(dir, '.config.tmp-' + process.pid + '-123-8');
  writeFileSync(collision, 'reserved');
  assert.throws(() => atomicWrite(join(dir, 'config'), 'new', 0o600), { code: 'EEXIST' });
  assert.equal(readFileSync(collision, 'utf8'), 'reserved');
});

test('lock handling: every existing lock (foreign, malformed, live, stale) is busy and never removed', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const { impl } = fetchStub({ payload: completeUpstream });
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  const normalized = target;
  // Unrelated file sharing the temp prefix must never be deleted.
  const unrelated = join(dir, '.paseo.json.tmp-other-tool');
  writeFileSync(unrelated, 'other');
  const lock = `${target}.lock`;

  for (const [label, content] of [
    ['foreign', JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })],
    ['malformed', 'not-json'],
    ['live', JSON.stringify({ tool: 'claude-models-sync', pid: process.pid, target: normalized })],
    ['stale dead pid', JSON.stringify({ tool: 'claude-models-sync', pid: 999999, target: normalized })],
  ]) {
    writeFileSync(lock, content);
    const outcome = await runSync({ syncConfig, apply: true, fetchImpl: impl });
    assert.equal(outcome.ok, false, label);
    assert.equal(outcome.reason, 'lock_busy', label);
    assert.equal(readFileSync(lock, 'utf8'), content, label);
    assert.deepEqual(readFileSync(target), original, label);
    assert.equal(existsSync(`${target}.bak`), false, label);
    rmSync(lock);
  }
  assert.equal(readFileSync(unrelated, 'utf8'), 'other');

  // After the operator confirms no process is running and removes the lock,
  // a single writer applies and writes the correct backup.
  const ok = await runSync({ syncConfig, apply: true, fetchImpl: impl });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.applied, true);
  assert.deepEqual(readFileSync(`${target}.bak`), original);
  assert.equal(existsSync(lock), false);
});

test('upstream timeout/error/oversize/snapshot errors degrade without writing or locking', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const before = readFileSync(target);
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  const cases = [
    ['timeout', () => fetchStub({ fail: Object.assign(new Error('timeout'), { name: 'TimeoutError' }) }), 'upstream_timeout'],
    ['unavailable', () => fetchStub({ fail: new Error('connect failed') }), 'upstream_unavailable'],
    ['http error', () => fetchStub({ payload: { error: 'x' }, status: 500 }), 'upstream_http_error'],
    ['oversize', () => fetchStub({ bytes: Buffer.alloc(2048, 0x20) }), 'upstream_too_large'],
    ['invalid json', () => fetchStub({ bytes: Buffer.from('not-json') }), 'upstream_invalid'],
    ['partial', () => fetchStub({ payload: { data: [{ id: 'claude-a' }] } }), 'partial_has_more'],
  ];
  for (const [label, make, reason] of cases) {
    const stub = make();
    const outcome = await runSync({ syncConfig: { ...syncConfig, maxBytes: 512 }, apply: true, fetchImpl: stub.impl });
    assert.equal(outcome.ok, false, label);
    assert.equal(outcome.reason, reason, label);
    assert.deepEqual(readFileSync(target), before, label);
    assert.equal(existsSync(`${target}.bak`), false, label);
    assert.equal(existsSync(`${target}.lock`), false, label);
  }
  // Snapshot read errors (in preview mode) are refused without writing.
  writeFileSync(join(dir, 'bad.json'), 'not-json');
  for (const [label, snapshotPath, reason] of [
    ['missing', join(dir, 'missing.json'), 'snapshot_unreadable'],
    ['invalid', join(dir, 'bad.json'), 'snapshot_invalid'],
  ]) {
    const outcome = await runSync({ syncConfig, snapshotPath });
    assert.equal(outcome.reason, reason, label);
    assert.deepEqual(readFileSync(target), before, label);
  }
});

test('interrupted run: stale lock stays busy until manually cleared, unrelated files kept, backup restores', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  const staleTemp = join(dir, '.paseo.json.tmp-dead-run');
  writeFileSync(staleTemp, 'partial');
  const staleLock = JSON.stringify({ tool: 'claude-models-sync', pid: 999998, target });
  writeFileSync(`${target}.lock`, staleLock);
  const stub = fetchStub({ payload: completeUpstream });
  const busy = await runSync({ syncConfig, apply: true, fetchImpl: stub.impl });
  assert.equal(busy.ok, false);
  assert.equal(busy.reason, 'lock_busy');
  assert.equal(stub.calls.length, 0);
  assert.equal(readFileSync(`${target}.lock`, 'utf8'), staleLock);
  assert.deepEqual(readFileSync(target), original);
  // Operator stops the scheduler, confirms exit and removes the stale lock.
  writeFileSync(`${target}.lock`, staleLock);
  rmSync(`${target}.lock`);
  const applied = await runSync({ syncConfig, apply: true, fetchImpl: stub.impl });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applied, true);
  assert.equal(existsSync(`${target}.lock`), false);
  assert.equal(existsSync(staleTemp), true);
  assert.deepEqual(readFileSync(`${target}.bak`), original);
  // Restore leaves the unrelated stale temp file untouched too.
  const restored = await runSync({ syncConfig, restore: true });
  assert.equal(restored.ok, true);
  assert.equal(restored.restored, true);
  assert.deepEqual(readFileSync(target), original);
  assert.equal(existsSync(staleTemp), true);
});

test('restore refuses unreadable target and reports verified success only after read-back', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  const stub = fetchStub({ payload: completeUpstream });
  await runSync({ syncConfig, apply: true, fetchImpl: stub.impl });
  assert.deepEqual(readFileSync(`${target}.bak`), original);
  // Target becomes unreadable (removed): restore refuses instead of recreating.
  rmSync(target);
  const missing = await runSync({ syncConfig, restore: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'target_unreadable');
  assert.equal(existsSync(target), false);
  // Restore target back, then a read-back mismatch after backup write fails.
  writeFileSync(target, original);
  const verify = await runSync({
    syncConfig, restore: true,
    read: () => ({ ok: true, bytes: Buffer.from('{}'), mode: 0o600, sha256: sha(Buffer.from('{}')) }),
  });
  assert.equal(verify.ok, false);
  assert.equal(verify.reason, 'restore_verify_failed');
  assert.equal(verify.restored, undefined);
  // Credential-bearing backup refuses restore.
  const backupDoc = JSON.parse(original.toString('utf8'));
  backupDoc.agents.providers['claude-cchp'].env.ANTHROPIC_API_KEY = 'x';
  writeFileSync(`${target}.bak`, JSON.stringify(backupDoc));
  const creds = await runSync({ syncConfig, restore: true, read: readStub() });
  assert.equal(creds.ok, false);
  assert.equal(creds.reason, 'target_credentials_not_allowed');
});

test('atomicWrite uses temp+rename and removes only its own temp on error', () => {
  const dir = tempDir();
  const target = join(dir, 'file.json');
  const other = join(dir, `.file.json.tmp-unrelated`);
  writeFileSync(other, 'keep');
  atomicWrite(target, '{"a":1}\n', 0o600);
  assert.equal(readFileSync(target, 'utf8'), '{"a":1}\n');
  atomicWrite(target, '{"a":2}\n', 0o600);
  assert.equal(readFileSync(target, 'utf8'), '{"a":2}\n');
  assert.deepEqual(readdirSync(dir).sort(), [other.slice(dirname(other).length + 1), 'file.json']);
  const dirTarget = join(dir, 'adir');
  mkdirSync(dirTarget);
  assert.throws(() => atomicWrite(dirTarget, 'x', 0o600));
  assert.deepEqual(readdirSync(dir).sort(), [other.slice(dirname(other).length + 1), 'adir', 'file.json']);
});

test('summarizeOutcome strips models and any unknown fields from CLI output', () => {
  const summary = summarizeOutcome({
    mode: 'preview', action: 'would_update', ok: true, provider: 'p', added: ['claude-x'],
    existingCount: 1, incomingCount: 2, proposedCount: 2, removed: [],
    models: [{ id: 'claude-x', unknownField: 'secret' }], extraField: 'nope',
  });
  assert.equal(summary.models, undefined);
  assert.equal(summary.extraField, undefined);
  assert.ok(JSON.stringify(summary).includes('claude-x'));
  assert.equal(JSON.stringify(summary).includes('unknownField'), false);
});

test('stale lock at the configured target.lock is rejected as busy, not deleted', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const lock = `${target}.lock`;
  writeFileSync(lock, JSON.stringify({ tool: 'claude-models-sync', pid: 999990, target }));
  const syncConfig = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  let called = 0;
  const outcome = await runSync({ syncConfig, apply: true, fetchImpl: async () => { called += 1; throw new Error('must not fetch'); } });
  assert.equal(outcome.reason, 'lock_busy');
  assert.equal(called, 0);
  assert.equal(existsSync(lock), true);
  assert.deepEqual(readFileSync(target), original);
});

test('CLI shebang resolves node in a minimal environment when node dir is on PATH', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncPath = writeSyncEnv(dir, { target });
  const nodeDir = dirname(process.execPath);
  const outcome = await new Promise((resolve) => {
    const child = spawn(SCRIPT, ['--config', syncPath, '--snapshot', snapshot], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: `${nodeDir}:/usr/bin:/bin`, HOME: '/nonexistent', TMPDIR: '/tmp' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(JSON.parse(outcome.stdout).mode, 'preview');
});


test('CLI option parsing: a following flag is never consumed as a filename; explicit snapshot applies', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const before = readFileSync(target);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncPath = writeSyncEnv(dir, { target });
  // `--snapshot --apply` must be rejected as a missing snapshot value (exit 2),
  // not treated as a snapshot file literally named `--apply`.
  const missingValue = await runCli(['--config', syncPath, '--snapshot', '--apply']);
  assert.equal(missingValue.code, 2);
  assert.match(missingValue.stderr, /usage/);
  assert.deepEqual(readFileSync(target), before);
  // Same at end of argument list.
  const trailing = await runCli(['--config', syncPath, '--apply', '--snapshot']);
  assert.equal(trailing.code, 2);
  assert.deepEqual(readFileSync(target), before);
  // Duplicate or unknown options are refused rather than guessed.
  const unknown = await runCli(['--config', syncPath, '--snapshot', snapshot, '--prune']);
  assert.equal(unknown.code, 2);
  for (const dup of [
    ['--config', syncPath, '--snapshot', snapshot, '--apply', '--apply'],
    ['--config', syncPath, '--config', syncPath],
    ['--config', syncPath, '--snapshot', snapshot, '--snapshot', snapshot],
    ['--config', syncPath, '--restore', '--restore'],
  ]) {
    const duplicate = await runCli(dup);
    assert.equal(duplicate.code, 2, dup.join(' '));
    assert.match(duplicate.stderr, /usage/);
    assert.deepEqual(readFileSync(target), before, dup.join(' '));
  }
  // Explicit valid snapshot + --apply writes through the complete flow.
  const ok = await runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']);
  assert.equal(ok.code, 0, ok.stderr);
  const plan = JSON.parse(ok.stdout);
  assert.equal(plan.mode, 'apply');
  assert.equal(plan.applied, true);
  assert.equal(plan.models, undefined);
  const doc = JSON.parse(readFileSync(target, 'utf8'));
  assert.equal(doc.agents.providers['claude-cchp'].models.some((m) => m.id === 'claude-new-model'), true);
  // --snapshot together with --restore is still refused.
  const conflict = await runCli(['--config', syncPath, '--snapshot', snapshot, '--restore']);
  assert.equal(conflict.code, 1);
  assert.equal(JSON.parse(conflict.stdout).reason, 'restore_conflicts_with_snapshot');
});
