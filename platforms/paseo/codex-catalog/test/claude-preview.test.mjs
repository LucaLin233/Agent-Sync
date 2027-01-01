// Offline read-only Claude model preview — synthetic snapshots only.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupRoots, tempRoot } from './helpers.mjs';
import {
  fallbackLabel, isClaudeId, mergeClaudeModels, previewProvider, stableModels, validateUpstream,
} from '../claude-models-preview.mjs';

const PREVIEW = join(dirname(fileURLToPath(import.meta.url)), '..', 'claude-models-preview.mjs');
after(() => cleanupRoots());

const runCli = (args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [PREVIEW, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: '/tmp' },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  child.on('exit', (code) => resolve({ code, stdout, stderr }));
});

test('Claude id validation is strict and fallback labels are readable', () => {
  for (const id of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']) assert.equal(isClaudeId(id), true, id);
  for (const id of ['gpt-6.3-astra', 'text-embedding-3-small', 'claude-', 'claude-A', 'claude-a b', 'claude-a/b', '', 'claude-' + 'a'.repeat(100)]) {
    assert.equal(isClaudeId(id), false, id);
  }
  assert.equal(fallbackLabel('claude-opus-5-6'), 'Opus 5.6');
  assert.equal(fallbackLabel('claude-new-model'), 'New Model');
});

test('complete upstream responses only: has_more must be explicitly false', () => {
  const row = { id: 'claude-opus-5-6', display_name: 'Opus 5.6' };
  const ok = validateUpstream({ data: [row, { id: 'gpt-6.3-astra' }, row, { id: 'claude-new-model' }], has_more: false });
  assert.deepEqual(ok, { ok: true, models: [
    { id: 'claude-opus-5-6', label: 'Opus 5.6' },
    { id: 'claude-new-model', label: 'New Model' },
  ] });
  for (const [label, payload, reason] of [
    ['missing has_more', { data: [row] }, 'partial_has_more'],
    ['true has_more', { data: [row], has_more: true }, 'partial_has_more'],
    ['empty', { data: [], has_more: false }, 'empty'],
    ['no claude rows', { data: [{ id: 'gpt-6.3-astra' }], has_more: false }, 'no_claude_models'],
    ['bad row null', { data: [row, null], has_more: false }, 'invalid_row'],
    ['bad id type', { data: [{ id: 42 }], has_more: false }, 'invalid_row'],
    ['bad display_name', { data: [{ id: 'claude-opus-5-6', display_name: 5 }], has_more: false }, 'invalid_row'],
    ['not an object', [], 'invalid_payload'],
  ]) {
    const result = validateUpstream(payload);
    assert.equal(result.ok, false, label);
    assert.equal(result.reason, reason, label);
  }
});

test('merge preserves retained rows, preferences and default; adds new in order; drops delisted', () => {
  const existing = [
    { id: 'claude-opus-5-6', label: 'Opus 5.6', description: 'desc', isDefault: true,
      thinkingOptions: [{ id: 'medium', label: 'Medium', isDefault: true }] },
    { id: 'claude-fable-5-2', label: 'Fable 5.2', description: 'old' },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', description: 's' },
  ];
  const incoming = [
    { id: 'claude-opus-5-6', label: 'Ignored' },
    { id: 'claude-new', label: 'New Label' },
    { id: 'claude-sonnet-5-6', label: 'Ignored too' },
  ];
  const merged = mergeClaudeModels(existing, incoming);
  assert.deepEqual(merged.map((m) => m.id), ['claude-opus-5-6', 'claude-new', 'claude-sonnet-5-6']);
  assert.deepEqual(merged[0], existing[0]);
  assert.equal(merged.find((m) => m.id === 'claude-new').label, 'New Label');
  assert.equal(merged.find((m) => m.id === 'claude-new').isDefault, undefined);
  assert.equal(merged.find((m) => m.id === 'claude-sonnet-5-6').description, 's');
  // Previous default gone -> first Opus family; no Opus -> first row.
  const noOldDefault = mergeClaudeModels([{ id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' }], [
    { id: 'claude-sonnet-5-6', label: 'x' }, { id: 'claude-opus-5-7', label: 'Opus 5.7' },
  ]);
  assert.equal(noOldDefault.find((m) => m.isDefault).id, 'claude-opus-5-7');
  const firstRow = mergeClaudeModels([], [{ id: 'claude-haiku-5-5', label: 'H' }, { id: 'claude-sonnet-5-6', label: 'S' }]);
  assert.equal(firstRow[0].isDefault, true);
});

test('stableModels does not mask a real default move as unchanged', () => {
  const a = [{ id: 'claude-opus-5-6', label: 'O', isDefault: true }, { id: 'claude-sonnet-5-6', label: 'S' }];
  const b = [{ id: 'claude-opus-5-6', label: 'O' }, { id: 'claude-sonnet-5-6', label: 'S', isDefault: true }];
  const c = [{ id: 'claude-opus-5-6', label: 'O' }, { id: 'claude-sonnet-5-6', label: 'S' }];
  assert.notEqual(stableModels(a), stableModels(b));
  assert.notEqual(stableModels(a), stableModels(c));
  assert.equal(stableModels(c), stableModels(c));
});

test('preview rejects incomplete or invalid snapshots and provider shapes', () => {
  const config = { config: { providers: { 'claude-cchp': { extends: 'claude', models: [] } } } };
  for (const [label, upstream, reason] of [
    ['partial', { data: [{ id: 'claude-opus-5-6' }] }, 'partial_has_more'],
    ['empty', { data: [], has_more: false }, 'empty'],
    ['invalid', { data: 'x', has_more: false }, 'invalid_payload'],
  ]) {
    const plan = previewProvider({ configSnapshot: config, upstreamSnapshot: upstream });
    assert.equal(plan.ok, false, label);
    assert.equal(plan.action, 'reject', label);
    assert.equal(plan.reason, reason, label);
    assert.equal(plan.autoWriteDeferred, undefined, label);
  }
  const badProvider = previewProvider({
    configSnapshot: { config: { providers: { 'claude-cchp': { extends: 'codex', models: [] } } } },
    upstreamSnapshot: { data: [{ id: 'claude-opus-5-6' }], has_more: false },
  });
  assert.equal(badProvider.ok, false);
  assert.equal(badProvider.reason, 'provider_invalid');
  const row = { id: 'claude-example', isDefault: true };
  for (const models of [null, {}, [null], [row, row], [row, { ...row, id: 'claude-other' }]]) {
    const plan = previewProvider({
      configSnapshot: { providers: { 'claude-cchp': { extends: 'claude', models } } },
      upstreamSnapshot: { data: [row], has_more: false },
    });
    assert.equal(plan.reason, 'existing_models_invalid');
    assert.equal(plan.action, 'reject');
  }
});

test('invalid stored fields never disappear into an unchanged plan', () => {
  const id = 'claude-example';
  for (const invalid of [
    { label: false }, { description: null }, { isDefault: 'true' },
    { thinkingOptions: 'invalid' }, { thinkingOptions: [null] },
    { thinkingOptions: [{ id: 'low', label: 1 }] },
    { thinkingOptions: [{ id: 'low', isDefault: 1 }] },
    { thinkingOptions: [{ id: 1 }] }, { thinkingOptions: [{ id: 'low', description: [] }] },
  ]) {
    const plan = previewProvider({
      configSnapshot: { providers: { 'claude-cchp': {
        extends: 'claude', models: [{ id, isDefault: true, ...invalid }],
      } } },
      upstreamSnapshot: { has_more: false, data: [{ id }] },
    });
    assert.equal(plan.action, 'reject');
    assert.equal(plan.reason, 'existing_models_invalid');
  }
});

test('preview plan reports changes and preserves preferences without writing anything', () => {
  const configSnapshot = { config: { providers: { 'claude-cchp': { extends: 'claude', models: [
    { id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: true, description: 'keep me',
      thinkingOptions: [{ id: 'high', label: 'High' }] },
    { id: 'claude-old', label: 'Old' },
  ] } } } };
  const upstreamSnapshot = { has_more: false, data: [
    { id: 'claude-opus-5-6', display_name: 'Renamed by upstream' },
    { id: 'claude-new', display_name: 'New Model' },
    { id: 'gpt-6.3-astra' },
  ] };
  const plan = previewProvider({ configSnapshot, upstreamSnapshot });
  assert.equal(plan.ok, true);
  assert.equal(plan.action, 'would_update');
  assert.equal(plan.autoWriteDeferred, true);
  assert.deepEqual(plan.removed, ['claude-old']);
  assert.deepEqual(plan.added, ['claude-new']);
  assert.deepEqual(plan.models.map((m) => m.id), ['claude-opus-5-6', 'claude-new']);
  assert.deepEqual(plan.models[0], configSnapshot.config.providers['claude-cchp'].models[0]);
  assert.equal(plan.models[1].isDefault, undefined);
  // Unchanged when upstream matches the retained set.
  const same = previewProvider({
    configSnapshot: { config: { providers: { 'claude-cchp': { extends: 'claude', models: plan.models } } } },
    upstreamSnapshot,
  });
  assert.equal(same.action, 'unchanged');
  assert.deepEqual(same.removed, []);
  assert.deepEqual(same.added, []);
});

test('CLI prints a JSON plan from two local snapshots and exits non-zero on rejection', async () => {
  const dir = tempRoot();
  const configPath = join(dir, 'config.json');
  const upstreamPath = join(dir, 'upstream.json');
  writeFileSync(configPath, JSON.stringify({ config: { providers: { 'claude-cchp': {
    extends: 'claude', models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: true }],
  } } } }));
  writeFileSync(upstreamPath, JSON.stringify({ has_more: false, data: [
    { id: 'claude-opus-5-6', display_name: 'Opus 5.6' },
    { id: 'claude-new', display_name: 'New' },
  ] }));
  const ok = await runCli(['--config', configPath, '--upstream', upstreamPath]);
  assert.equal(ok.code, 0, ok.stderr);
  const plan = JSON.parse(ok.stdout);
  assert.equal(plan.action, 'would_update');
  assert.deepEqual(plan.added, ['claude-new']);
  assert.equal(plan.autoWriteDeferred, true);

  writeFileSync(upstreamPath, JSON.stringify({ data: [{ id: 'claude-opus-5-6' }] }));
  const rejected = await runCli(['--config', configPath, '--upstream', upstreamPath]);
  assert.equal(rejected.code, 1);
  assert.equal(JSON.parse(rejected.stdout).reason, 'partial_has_more');

  const missingArgs = await runCli([]);
  assert.equal(missingArgs.code, 2);
});

test('preview accepts real Paseo agents.providers and wrapped snapshots', () => {
  const provider = { extends: 'claude', models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: true }] };
  for (const doc of [
    { agents: { providers: { 'claude-cchp': provider } } },
    { config: { agents: { providers: { 'claude-cchp': provider } } } },
  ]) {
    const plan = previewProvider({
      configSnapshot: doc,
      upstreamSnapshot: { has_more: false, data: [{ id: 'claude-opus-5-6' }, { id: 'claude-new' }] },
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.action, 'would_update');
    assert.deepEqual(plan.added, ['claude-new']);
    assert.equal(plan.removed.length, 0);
  }
});
