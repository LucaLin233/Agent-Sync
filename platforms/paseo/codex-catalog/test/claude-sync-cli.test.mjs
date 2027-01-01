// Claude model sync: CLI flow, config/path safety and restore behavior — offline only.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  existsSync, linkSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDirs, completeUpstream, fetchStub, loadSyncModule, paseoConfig,
  runCliWithPolicy, tempDir, writeSyncEnv, writeTarget,
} from './claude-sync-helpers.mjs';

// Synthetic static-policy trust entries: generated literals in an isolated
// installed copy (never production values, never environment variables).
const TRUSTED_URL = 'https://models.example.invalid/v1/models';
const TRUSTED_URL_2 = 'https://trusted-only.example.invalid/v1/models';
const install = await loadSyncModule({ urls: [TRUSTED_URL, TRUSTED_URL_2] });
const { findCredentialLike, runSync, validateSyncConfig } = install.mod;
const emptyInstall = await loadSyncModule({ urls: [] });
const communityUpstream = TRUSTED_URL;
const runCli = (args, env = undefined) => runCliWithPolicy(install, args, env);

after(() => cleanupTempDirs());

function rmSyncIfExists(path) {
  if (existsSync(path)) rmSync(path, { force: true });
}

test('sync config validation: strict schema, credential-free, HTTPS fixed endpoint', () => {
  const target = '/tmp/example-target.json';
  const base = { target, provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  assert.equal(validateSyncConfig(base).ok, true);
  // Configuration must exactly match the deployment trust source.
  assert.equal(validateSyncConfig({ ...base, upstream: 'https://other.example.invalid/v1/models' }).reason,
    'upstream_not_trusted');
  // The default empty policy disables remote trust entirely.
  assert.equal(emptyInstall.mod.validateSyncConfig(base).reason, 'upstream_trust_missing');
  for (const [label, patch, reason] of [
    ['missing target', { target: undefined }, 'target_invalid'],
    ['relative target', { target: 'paseo.json' }, 'target_invalid'],
    ['bad provider', { provider: '../x' }, 'provider_invalid_config'],
    ['http upstream', { upstream: 'http://models.example.invalid/v1/models' }, 'upstream_https_required'],
    ['userinfo upstream', { upstream: 'https://user:pass@models.example.invalid/v1/models' }, 'upstream_userinfo_forbidden'],
    ['fragment upstream', { upstream: 'https://models.example.invalid/v1/models#x' }, 'upstream_fragment_forbidden'],
    ['unknown top-level field', { extra: true }, 'sync_config_unknown_field'],
    ['apiKey', { apiKey: 'x' }, 'sync_config_credentials_not_allowed'],
    ['auth token nested', { headers: { authorization: 'Bearer x' } }, 'sync_config_credentials_not_allowed'],
    ['timeout invalid', { timeoutMs: 0 }, 'timeout_invalid'],
    ['backup equals target', { backup: target }, 'backup_invalid'],
    ['backup equals lock', { backup: `${target}.lock` }, 'path_alias_forbidden'],
  ]) {
    const result = validateSyncConfig({ ...base, ...patch });
    assert.equal(result.ok, false, label);
    assert.equal(result.reason, reason, label);
  }
  assert.equal(findCredentialLike({ providers: { x: { env: { ANTHROPIC_API_KEY: 'x' } } } }),
    '$.providers.x.env.ANTHROPIC_API_KEY');
  assert.equal(findCredentialLike({ api_key: 'x' }), '$.api_key');
  assert.equal(findCredentialLike({ providers: { x: { label: 'ok', env: { PATH: '/bin' } } } }), null);
});

test('symlink and hardlink aliases for target/backup/lock are rejected', () => {
  const dir = tempDir();
  const real = writeTarget(dir, paseoConfig(), 'real.json');
  const link = join(dir, 'paseo.json');
  symlinkSync(real, link);
  const base = { provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  assert.equal(validateSyncConfig({ ...base, target: link }).reason, 'path_symlink_forbidden');
  assert.equal(validateSyncConfig({ ...base, target: real, backup: link }).reason, 'path_symlink_forbidden');
  // A real <target>.lock symlink must be rejected, even when target/backup are normal.
  const lockLink = `${real}.lock`;
  symlinkSync(real, lockLink);
  assert.equal(validateSyncConfig({ ...base, target: real }).reason, 'path_symlink_forbidden');
  assert.equal(validateSyncConfig({ ...base, target: real }).ok, false);
  // A symlink at a custom backup path is rejected too.
  const backupLink = join(dir, 'custom.bak');
  symlinkSync(real, backupLink);
  assert.equal(validateSyncConfig({ ...base, target: real, backup: backupLink }).reason, 'path_symlink_forbidden');
  // Hard link: backup shares the target inode.
  const real2 = writeTarget(dir, paseoConfig(), 'real2.json');
  const hard = join(dir, 'hard.bak');
  linkSync(real2, hard);
  const hardResult = validateSyncConfig({ ...base, target: real2, backup: hard });
  assert.equal(hardResult.ok, false);
  assert.equal(hardResult.reason, 'path_alias_forbidden');
});

test('upstream URLs with any query are rejected before any request and never echoed', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const before = readFileSync(target);
  for (const upstream of [
    'https://models.example.invalid/v1/models?api-version=2025',
    'https://models.example.invalid/v1/models?',
    'https://models.example.invalid/v1/models??x',
  ]) {
    assert.equal(validateSyncConfig({ target, provider: 'claude-cchp', upstream }).reason,
      'upstream_query_forbidden', upstream);
    const stub = fetchStub({ payload: completeUpstream });
    const outcome = await runSync({ syncConfig: { target, provider: 'claude-cchp', upstream },
      apply: true, fetchImpl: stub.impl });
    assert.equal(outcome.reason, 'upstream_query_forbidden');
    assert.equal(stub.calls.length, 0);
    assert.equal(JSON.stringify(outcome).includes('models.example.invalid'), false);
  }
  const syncPath = writeSyncEnv(dir, { target, upstream: 'https://secret-host.example.invalid/v1/models?x=1' });
  const cli = await runCli(['--config', syncPath, '--apply']);
  assert.equal(cli.code, 1);
  assert.equal(JSON.parse(cli.stdout).reason, 'upstream_query_forbidden');
  assert.equal(cli.stdout.includes('secret-host'), false);
  assert.equal(cli.stderr.includes('secret-host'), false);
  assert.deepEqual(readFileSync(target), before);
  assert.equal(existsSync(`${target}.lock`), false);
});

test('CLI preview is default, writes nothing, and summary never echoes models or unknown fields', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const before = readFileSync(target);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncPath = writeSyncEnv(dir, { target });
  const outcome = await runCli(['--config', syncPath, '--snapshot', snapshot],
    { PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: '/tmp', ANTHROPIC_API_KEY: 'must-not-be-used' });
  assert.equal(outcome.code, 0, outcome.stderr);
  const plan = JSON.parse(outcome.stdout);
  assert.equal(plan.mode, 'preview');
  assert.equal(plan.action, 'would_update');
  assert.deepEqual(plan.added, ['claude-new-model', 'claude-sonnet-5-6']);
  assert.equal(plan.models, undefined);
  for (const forbidden of ['customUnknownField', 'extraProviderField', 'globalUnknown', 'must-not-be-used',
    'keep me', 'thinkingOptions', 'claude-legacy']) {
    assert.equal(outcome.stdout.includes(forbidden), false, forbidden);
  }
  assert.deepEqual(readFileSync(target), before);
  assert.equal(existsSync(`${target}.lock`), false);
  assert.equal(existsSync(`${target}.bak`), false);
});

test('CLI --apply updates agents.providers, preserves unknown fields and prefs, backup + --restore', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncPath = writeSyncEnv(dir, { target });

  const applied = await runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']);
  // An explicit offline snapshot file may be applied through the full flow.
  assert.equal(applied.code, 0, applied.stderr);
  const cliPlan = JSON.parse(applied.stdout);
  assert.equal(cliPlan.mode, 'apply');
  assert.equal(cliPlan.action, 'updated');
  assert.equal(cliPlan.applied, true);
  assert.equal(cliPlan.models, undefined);
  for (const forbidden of ['customUnknownField', 'extraProviderField', 'thinkingOptions', 'keep me']) {
    assert.equal(applied.stdout.includes(forbidden), false, forbidden);
  }

  // Restore the original, then exercise the network path via runSync with a
  // fetch stub and verify summary/output hygiene there too.
  writeFileSync(target, original);
  const stub = fetchStub({ payload: completeUpstream });
  const written = await runSync({ syncConfig: { target, provider: 'claude-cchp',
    upstream: 'https://models.example.invalid/v1/models' }, apply: true, fetchImpl: stub.impl });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.equal(written.action, 'updated');
  assert.equal(written.applied, true);
  assert.equal(JSON.stringify(written).includes('customUnknownField'), false);
  // Fetch uses GET, accept only, redirect:error, no credentials.
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].url, 'https://models.example.invalid/v1/models');
  assert.equal(stub.calls[0].options.method, 'GET');
  assert.equal(stub.calls[0].options.redirect, 'error');
  assert.deepEqual(Object.keys(stub.calls[0].options.headers), ['accept']);

  const afterDoc = JSON.parse(readFileSync(target, 'utf8'));
  const provider = afterDoc.agents.providers['claude-cchp'];
  assert.deepEqual(afterDoc, { ...paseoConfig(),
    agents: { providers: { ...paseoConfig().agents.providers,
      'claude-cchp': { ...paseoConfig().agents.providers['claude-cchp'], models: provider.models } } } });
  assert.equal(provider.extraProviderField, 'preserve');
  assert.deepEqual(provider.models.find((m) => m.id === 'claude-opus-5-6'),
    paseoConfig().agents.providers['claude-cchp'].models[0]);
  assert.equal(provider.models.some((m) => m.id === 'claude-legacy'), true);
  assert.equal(provider.models.some((m) => m.id === 'claude-new-model'), true);
  assert.deepEqual(readFileSync(`${target}.bak`), original);
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.lock') || f.includes('.tmp-')), []);

  // Second apply is unchanged and does not overwrite the backup.
  const again = await runSync({ syncConfig: { target, provider: 'claude-cchp',
    upstream: 'https://models.example.invalid/v1/models' }, apply: true, fetchImpl: stub.impl });
  assert.equal(again.action, 'unchanged');
  assert.deepEqual(readFileSync(`${target}.bak`), original);

  // --restore via CLI reads config only and restores after read-back match.
  const restored = await runCli(['--config', syncPath, '--restore']);
  assert.equal(restored.code, 0, restored.stderr);
  const summary = JSON.parse(restored.stdout);
  assert.equal(summary.action, 'restored');
  assert.equal(summary.restored, true);
  assert.deepEqual(readFileSync(target), original);
});

test('restore conflicts with apply and snapshot; snapshot+apply keeps normal backup semantics', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const original = readFileSync(target);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncPath = writeSyncEnv(dir, { target });
  const both = await runCli(['--config', syncPath, '--apply', '--restore']);
  assert.equal(both.code, 1);
  assert.equal(JSON.parse(both.stdout).reason, 'restore_conflicts_with_apply');
  const snapRestore = await runCli(['--config', syncPath, '--snapshot', snapshot, '--restore']);
  assert.equal(snapRestore.code, 1);
  assert.equal(JSON.parse(snapRestore.stdout).reason, 'restore_conflicts_with_snapshot');
  assert.deepEqual(readFileSync(target), original);
  // A second snapshot+apply sees unchanged and does not overwrite the backup.
  const first = await runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']);
  assert.equal(first.code, 0, first.stderr);
  const second = await runCli(['--config', syncPath, '--snapshot', snapshot, '--apply']);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).action, 'unchanged');
  assert.deepEqual(readFileSync(`${target}.bak`), original);
  assert.equal(existsSync(`${target}.lock`), false);
});

test('deletion flags are refused: no --prune, no default removal', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify({ has_more: false, data: [{ id: 'claude-opus-5-6' }] }));
  const syncPath = writeSyncEnv(dir, { target });
  const pruned = await runCli(['--config', syncPath, '--snapshot', snapshot, '--prune']);
  assert.equal(pruned.code, 2);
  assert.match(pruned.stderr, /usage/);
  // Even with only one upstream model, old models stay.
  const stub = fetchStub({ payload: { has_more: false, data: [{ id: 'claude-opus-5-6' }] } });
  const outcome = await runSync({ syncConfig: { target, provider: 'claude-cchp',
    upstream: 'https://models.example.invalid/v1/models' }, apply: true, fetchImpl: stub.impl });
  assert.equal(outcome.action, 'unchanged');
  const doc = JSON.parse(readFileSync(target, 'utf8'));
  assert.equal(doc.agents.providers['claude-cchp'].models.some((m) => m.id === 'claude-legacy'), true);
});

test('target configs containing credential-like fields are refused and never written', async () => {
  const dir = tempDir();
  const doc = paseoConfig();
  doc.agents.providers['claude-cchp'].env.ANTHROPIC_API_KEY = 'synthetic';
  const target = writeTarget(dir, doc);
  const before = readFileSync(target);
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const syncPath = writeSyncEnv(dir, { target });
  const outcome = await runCli(['--config', syncPath, '--snapshot', snapshot]);
  assert.equal(outcome.code, 1);
  assert.equal(JSON.parse(outcome.stdout).reason, 'target_credentials_not_allowed');
  assert.deepEqual(readFileSync(target), before);
  assert.equal(existsSync(`${target}.bak`), false);
});

test('remote fetch requires an exact deployment-policy.mjs entry and never falls back to config or env', async () => {
  const dir = tempDir();
  const target = writeTarget(dir);
  const before = readFileSync(target);
  const syncConfig = { target, provider: 'claude-cchp', upstream: communityUpstream };

  // Default empty policy: remote fetch is refused before any network call and
  // no configuration or environment value can make it trusted.
  const noTrustStub = fetchStub({ payload: completeUpstream });
  const noTrust = await emptyInstall.mod.runSync({ syncConfig, apply: true, fetchImpl: noTrustStub.impl });
  assert.equal(noTrust.ok, false);
  assert.equal(noTrust.reason, 'upstream_trust_missing');
  assert.equal(noTrustStub.calls.length, 0);
  assert.equal(JSON.stringify(noTrust).includes('example.invalid'), false);
  // Offline snapshot and apply stay independent of the policy module.
  const snapshot = join(dir, 'models.json');
  writeFileSync(snapshot, JSON.stringify(completeUpstream));
  const offline = await emptyInstall.mod.runSync({ syncConfig, snapshotPath: snapshot });
  assert.equal(offline.ok, true);
  assert.equal(offline.action, 'would_update');
  const offlineApply = await emptyInstall.mod.runSync({ syncConfig, snapshotPath: snapshot, apply: true });
  assert.equal(offlineApply.ok, true, JSON.stringify(offlineApply));
  assert.equal(offlineApply.applied, true);
  writeFileSync(target, before);
  rmSyncIfExists(`${target}.bak`);

  // A config URL absent from the policy is refused before fetch; no echo.
  const mismatchStub = fetchStub({ payload: completeUpstream });
  const mismatch = await runSync({
    syncConfig: { ...syncConfig, upstream: 'https://other.example.invalid/v1/models' },
    apply: true, fetchImpl: mismatchStub.impl,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, 'upstream_not_trusted');
  assert.equal(mismatchStub.calls.length, 0);
  assert.equal(JSON.stringify(mismatch).includes('example.invalid'), false);

  // Matching the second whitelist entry fetches that entry's own literal.
  const matchedStub = fetchStub({ payload: completeUpstream });
  const matched = await runSync({
    syncConfig: { ...syncConfig, upstream: TRUSTED_URL_2 },
    apply: true, fetchImpl: matchedStub.impl,
  });
  assert.equal(matched.ok, true, JSON.stringify(matched));
  assert.equal(matchedStub.calls.length, 1);
  assert.equal(matchedStub.calls[0].url, TRUSTED_URL_2);
  assert.equal(existsSync(`${target}.bak`), true);
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).agents.providers['claude-cchp']
    .models.some((m) => m.id === 'claude-new-model'), true);
  writeFileSync(target, before);
  rmSyncIfExists(`${target}.bak`);

  // Invalid policy literals never enable a request; format checks also reject
  // the same endpoints before fetch, and nothing is echoed.
  for (const [badPolicy, reason] of [
    ['http://trusted.example.invalid/v1/models', 'upstream_https_required'],
    ['https://user:pass@trusted.example.invalid/v1/models', 'upstream_userinfo_forbidden'],
    ['https://trusted.example.invalid/v1/models?x=1', 'upstream_query_forbidden'],
    ['https://trusted.example.invalid/v1/models#frag', 'upstream_fragment_forbidden'],
    ['not-a-url', 'upstream_invalid'],
  ]) {
    const badInstall = await loadSyncModule({ urls: [badPolicy] });
    // Exact-match attempt with the malformed endpoint is stopped by format checks.
    const stub = fetchStub({ payload: completeUpstream });
    const bad = await badInstall.mod.runSync({
      syncConfig: { ...syncConfig, upstream: badPolicy },
      apply: true, fetchImpl: stub.impl,
    });
    assert.equal(bad.ok, false, badPolicy);
    assert.equal(bad.reason, reason, badPolicy);
    assert.equal(stub.calls.length, 0, badPolicy);
    assert.equal(JSON.stringify(bad).includes('trusted.example.invalid'), false, badPolicy);
    // A valid but different configured endpoint is not trusted by a bad entry.
    const otherStub = fetchStub({ payload: completeUpstream });
    const other = await badInstall.mod.runSync({
      syncConfig, apply: true, fetchImpl: otherStub.impl,
    });
    assert.equal(other.ok, false, badPolicy);
    assert.equal(other.reason, 'upstream_not_trusted', badPolicy);
    assert.equal(otherStub.calls.length, 0, badPolicy);
  }

  // CLI: offline snapshot works with the empty policy; remote apply is refused
  // even when a trust env variable is present (env is not a trust source).
  const snapshot2 = join(dir, 'models2.json');
  writeFileSync(snapshot2, JSON.stringify(completeUpstream));
  const untrustedSync = writeSyncEnv(dir, { target, upstream: 'https://untrusted.example.invalid/v1/models' });
  const emptySnapshot = await runCliWithPolicy(emptyInstall,
    ['--config', untrustedSync, '--snapshot', snapshot2]);
  assert.equal(emptySnapshot.code, 0, emptySnapshot.stderr);
  assert.equal(JSON.parse(emptySnapshot.stdout).mode, 'preview');

  const emptyRemote = await runCliWithPolicy(emptyInstall,
    ['--config', untrustedSync, '--apply']);
  assert.equal(emptyRemote.code, 1);
  assert.equal(JSON.parse(emptyRemote.stdout).reason, 'upstream_trust_missing');
  assert.equal(emptyRemote.stdout.includes('untrusted.example.invalid'), false);
  assert.equal(emptyRemote.stderr.includes('untrusted.example.invalid'), false);

  const mismatchedRemote = await runCli(['--config', untrustedSync, '--apply']);
  assert.equal(mismatchedRemote.code, 1);
  assert.equal(JSON.parse(mismatchedRemote.stdout).reason, 'upstream_not_trusted');
  assert.equal(mismatchedRemote.stdout.includes('untrusted.example.invalid'), false);
  assert.deepEqual(readFileSync(target), before);
  assert.equal(existsSync(`${target}.bak`), false);
  assert.equal(existsSync(`${target}.lock`), false);
});

test('timeout and maxBytes only accept explicit bounded constants', () => {
  const base = { target: '/tmp/example-target.json', provider: 'claude-cchp', upstream: 'https://models.example.invalid/v1/models' };
  for (const timeoutMs of [3000, 5000, 8000, 15000, 30000]) {
    assert.equal(validateSyncConfig({ ...base, timeoutMs }).ok, true, String(timeoutMs));
  }
  for (const timeoutMs of [1, 150, 2999, 3001, 999999, 0, -1, 1.5]) {
    assert.equal(validateSyncConfig({ ...base, timeoutMs }).reason, 'timeout_invalid', String(timeoutMs));
  }
  for (const maxBytes of [256, 1024, 524288, 4 * 1024 * 1024]) {
    assert.equal(validateSyncConfig({ ...base, maxBytes }).ok, true, String(maxBytes));
  }
  for (const maxBytes of [1, 255, 4 * 1024 * 1024 + 1, 0, -1, 1.5]) {
    assert.equal(validateSyncConfig({ ...base, maxBytes }).reason, 'max_bytes_invalid', String(maxBytes));
  }
});
