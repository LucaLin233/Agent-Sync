// Claude model sync: pure merge/plan behavior — offline, synthetic only.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { locateProvider, mergeProviderModels, planSync } from '../claude-models-sync.mjs';
import {
  cleanupTempDirs, completeUpstream, paseoConfig, snapshotConfig,
} from './claude-sync-helpers.mjs';

after(() => cleanupTempDirs());

test('merge keeps existing rows byte-for-byte, appends new ids in order, never deletes', () => {
  const existing = paseoConfig().agents.providers['claude-cchp'].models;
  const incoming = [
    { id: 'claude-opus-5-6', label: 'ignored' },
    { id: 'claude-new-model', label: 'New Model' },
    { id: 'claude-other', label: 'Other' },
  ];
  const merged = mergeProviderModels(existing, incoming);
  assert.deepEqual(merged.rows.map((r) => r.id),
    ['claude-opus-5-6', 'claude-legacy', 'claude-new-model', 'claude-other']);
  assert.deepEqual(merged.rows[0], existing[0]);
  assert.deepEqual(merged.rows[1], existing[1]);
  assert.deepEqual(merged.added, ['claude-new-model', 'claude-other']);
  assert.equal(merged.rows.some((r) => r.id === 'claude-legacy'), true);
  assert.equal(merged.rows[0].isDefault, true);
  // Upstream missing an existing id never drops it.
  const smaller = mergeProviderModels(existing, [{ id: 'claude-opus-5-6' }]);
  assert.deepEqual(smaller.rows.map((r) => r.id), ['claude-opus-5-6', 'claude-legacy']);
  assert.deepEqual(smaller.added, []);
});

test('plan locates providers in agents.providers and legacy shapes; rejects bad inputs', () => {
  for (const doc of [paseoConfig(), snapshotConfig(), { providers: snapshotConfig().config.providers }]) {
    const located = locateProvider(doc, 'claude-cchp');
    assert.equal(located.ok, true);
  }
  for (const [label, upstream, reason] of [
    ['partial', { data: [{ id: 'claude-opus-5-6' }] }, 'partial_has_more'],
    ['empty', { data: [], has_more: false }, 'empty'],
    ['not claude', { data: [{ id: 'gpt-x' }], has_more: false }, 'no_claude_models'],
  ]) {
    const plan = planSync({ configDocument: paseoConfig(), providerId: 'claude-cchp', upstreamPayload: upstream });
    assert.equal(plan.ok, false, label);
    assert.equal(plan.reason, reason, label);
  }
  assert.equal(planSync({ configDocument: paseoConfig(), providerId: 'missing',
    upstreamPayload: completeUpstream }).reason, 'provider_invalid');
  assert.equal(planSync({ configDocument: paseoConfig(), providerId: 'codex-cchp',
    upstreamPayload: completeUpstream }).reason, 'provider_invalid');
  const dup = planSync({
    configDocument: { providers: { p: { extends: 'claude', models: [
      { id: 'claude-a', label: 'A' }, { id: 'claude-a', label: 'B' },
    ] } } }, providerId: 'p', upstreamPayload: completeUpstream,
  });
  assert.equal(dup.reason, 'existing_models_invalid');
});
